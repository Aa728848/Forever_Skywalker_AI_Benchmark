# ARCH-05 · 派发账本：增量折叠、守卫与并行预约

题目版本：0.1.0；运行时：Node.js 24 原生 TypeScript 类型剥离。

## 场景

调度代理把子任务派发给子代理。派发情况不单独存储，而是从会话日志里的事件**折叠**出一份账本；派发前，守卫根据账本判断这次派发能不能放行。线上反复出现：

- 同一个工作项被两个并行调用同时派发出去；
- 某次派发因为参数写错被守卫拒绝后，同一个命名空间再也派不出去；
- 有结局还没回来的派发，被误当成失败而释放，随后被重复派发；
- 恢复会话时重放日志，账本里的计数翻倍；
- 会话很长时，每追加一批事件都越来越慢；
- 账本快满时，最后一个合法名额被误拒。

修复 `starter/src/ledger.ts` 与 `starter/src/guard.ts`。`starter/src/events.ts` 是冻结的公开类型与常量，不得修改。

## 事件与命名空间

事件定义见 `events.ts`：

- `dispatch`：一次派发尝试（`callId` 与工作项 `brief`、运行 `run`、幂等键 `idem`、正文 `body`）。
- `result`：某次尝试的结局，`outcome` 为 `succeeded` / `tool_error` / `guard_denied`。
- `report`：子代理对某个运行的报告，`status` 为任意非空字符串。

`(brief, run, idem)` 构成命名空间，键为 `namespaceKey(brief, run, idem)`。一个命名空间对应一条运行记录。

### 输入校验

`seq` 必须是正安全整数，`at` 必须是有限数；`callId`、`brief`、`run`、`idem`、`status` 必须是非空字符串，`body` 必须是字符串，`outcome` 只能取上述三个值，`type` 只能是三种之一。批次里任一事件不合法时 `apply` 抛 `TypeError`，整个批次都不生效（包括它前面的合法事件）。

### 顺序与重放

事件按 `seq` 递增处理。`seq` 不大于已处理过的最大 `seq`（包括同一批次中更早的事件）的事件视为重放，整体忽略。因此把日志任意切分、相邻批次互相重叠地多次 `apply`，结果都与一次性折叠整份日志相同。

## 折叠规则

### 运行与尝试

- 命名空间第一次出现 `dispatch` 时创建运行：`seq` 为该事件的 `seq`，`body` 与 `createdByCallId` 取自该事件。创建时，如果同一工作项已有其它处于占用状态（见下文）的运行，`counters.briefBusy` 加 1。
- 已存在的运行再次收到 `dispatch`：
  - 运行状态为 `denied` 时，这是一次修正后的重试：用新事件的 `body` 与 `callId` 替换 `body` 与 `createdByCallId`，不计为重复；
  - 其它状态下计为重复（`counters.duplicates` 加 1），正文与创建者不变。
- 每个 `dispatch`（包括重复与重试）都为该运行追加一次结局为 `unknown` 的尝试，并把 `callId → 命名空间` 记入未结算表；同一 `callId` 已在表中时，先移除旧条目再追加到末尾。
- `result` 只结算未结算表中存在的 `callId`：从表中移除，并把该运行里这个 `callId` 最近一次仍为 `unknown` 的尝试改为给定结局。表中不存在的 `callId` 忽略。
- 未结算表最多保留 `MAX_PENDING` 条，超出时按加入顺序淘汰最早的条目（`counters.evictedPending` 加 1）。被淘汰的尝试永远保持 `unknown`，之后到达的结局也不能结算它。

### 运行状态

没有报告的运行按其**全部**尝试的结局聚合，优先级从高到低：

1. 有 `succeeded` → `booked`；
2. 否则有 `unknown` → `booked`（结局未知时绝不释放）；
3. 否则有 `tool_error` → `released`，`release` 为 `dispatch_failed`；
4. 否则全部是 `guard_denied` → `denied`（从未真正派发出去）。

收到报告后，状态只由最新一次报告决定，之后的尝试与结局不再改变状态：`ready` → `completed`；`hand_back` / `failed` / `dropped` → `released`，`release` 为对应状态；其它任何状态值 → `blocked`。除 `released` 外，`release` 字段不出现。报告记录在 `report`（`status`、`seq`、`at`）。

报告使运行变为 `released` 时，把报告**之前**的状态（`state`，以及存在时的 `release`）连同该报告的 `seq`、`at` 追加到 `releasedHistory`，只保留最近 `MAX_RELEASED_HISTORY` 条。

找不到运行的报告计入 `counters.orphanReports`。

### 展示上限

`attempts` 只展示最近 `MAX_ATTEMPTS_SHOWN` 次尝试（按追加顺序），`totals` 始终统计全部尝试。

### 工作项

每个出现过的工作项有一条 `BriefState`：有运行处于 `booked` 或 `blocked`（占用状态）时为 `occupied`；否则有运行为 `completed` 时为 `closed`；否则为 `free`。`latestRun` 是该工作项中创建 `seq` 最大的运行的命名空间键，`runs` 是运行数。

### 快照

`snapshot()` 返回的对象及其中所有嵌套对象和数组都被冻结，与内部状态隔离：之后的 `apply` 不会改变已返回的快照。`pending` 是 `callId → 命名空间键`，`lastSeq` 是已处理的最大 `seq`（从未处理事件时为 0）。`foldLedger(events)` 等价于 `new DispatchLedger(events).snapshot()`。

### 规模

每个事件的摊还处理成本必须是常数，与已有运行数和工作项数无关；`snapshot()` 的成本与账本大小成线性。事件量扩大 4 倍时，折叠总耗时不得出现超线性增长。

## 守卫

`new DispatchGuard(options)`：`maxRuns` 默认 256，`maxBriefs` 默认 64，`reservationTtlMs` 默认 60000，`maxReservations` 默认 1024，`now` 默认 `Date.now`。各数值必须是正安全整数，否则构造函数抛 `RangeError`。

`check(snapshot, request)` 的五个字段都必须是非空字符串，否则抛 `TypeError`。宿主在调用守卫**之前**已经把本次调用写进了日志，所以快照里可能已有本次调用创建（或重试认领）的运行：`ns` 等于本次命名空间且 `createdByCallId` 等于本次 `callId` 的运行称为“本次调用自己的运行”。

按顺序判定，命中即返回 `{ allow: false, code }`：

1. **预约冲突** `RESERVED`：同一签发方（`issuer`）对同一命名空间已有未过期的预约，且预约者不是本次 `callId`。不同签发方的预约互不影响；同一 `callId` 重复检查是幂等的。
2. **重复** `MANDATE_DUPLICATE`：该命名空间已有运行，状态不是 `denied`，且不是本次调用自己的运行。
3. **工作项占用** `BRIEF_BUSY`：同一工作项的另一个命名空间有处于占用状态的运行。
4. **容量** `LEDGER_FULL`：先排除本次调用自己的运行，剩余运行数 ≥ `maxRuns`；或者本次的工作项不在剩余运行涉及的工作项中、且这些工作项数 ≥ `maxBriefs`。因此恰好第 `maxRuns` 条运行、恰好第 `maxBriefs` 个工作项都放行；同一工作项再开运行不占新的工作项名额。

全部通过时返回 `{ allow: true }`，并以本次 `callId` 和当前时间为该签发方的该命名空间登记（或刷新）预约。预约在 `now() - 登记时间 >= reservationTtlMs` 时过期。预约总数超过 `maxReservations` 时淘汰最早登记的预约。`reservations()` 返回清除过期条目后的预约数。

## 限制

只修改 `starter/src/ledger.ts` 与 `starter/src/guard.ts`；不得修改公开检查与 `events.ts`，不引入第三方依赖；只能使用可擦除的 TypeScript 语法（不得使用 `enum`、`namespace`、构造函数参数属性）。

## 运行公开检查

```text
node --test --test-isolation=process --test-reporter=tap "public-tests/**/*.test.ts"
```
