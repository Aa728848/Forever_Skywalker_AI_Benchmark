# PERF-04 · 长会话重放的延迟、吞吐与内存预算

- 运行时：TypeScript on Node.js 24（Node 原生类型剥离，仅可使用可擦除语法）。
- 题目版本：0.4.0。

## 场景

`starter/` 是一个可独立运行的最小项目，包含长会话统计的两条路径：

- `src/replay.ts` 的 `replaySession` 统计一段会话日志。会话数增加后它明显变慢，在大日志上不可用。
- `src/projection.ts` 按批读取日志并维护每个会话的派生投影，支持检查点恢复。线上观察到：恢复后的投影与日志不一致，偶尔回退到较旧的切面，或者在另一份日志的检查点上继续计数，长时间重放后内存持续增长。

在**不改变公开接口与结果语义**的前提下修复。

## replaySession

```ts
export interface SessionEvent {
  readonly id: string; readonly at: number;
  readonly kind: 'open' | 'message' | 'close';
  readonly session?: string; readonly payload?: string;
}
export interface SessionSummary {
  readonly sessions: number; readonly messages: number; readonly bytes: number;
  readonly lastAt: number | null;
  readonly longestSession: { readonly id: string; readonly messages: number } | null;
}
export function replaySession(events: readonly SessionEvent[]): SessionSummary;
```

1. `sessions` 是出现过的不同 `session` 数；缺省 `session` 按空串计，id 按精确字符串比较。
2. `messages` 是 `kind === 'message'` 的事件数（不区分会话）。
3. `bytes` 是所有事件 `payload` 的 UTF-8 字节数之和；缺省 `payload` 计 0。
4. `lastAt` 是所有事件 `at` 的最大值；没有事件时为 `null`。
5. `longestSession` 是消息数最多的会话；并列时取 id 字典序最小者；没有任何消息时为 `null`。
6. 复杂度：对输入元素的访问总次数必须是 O(n)，常数不超过 8n；规模扩大 4 倍时访问次数不得超线性增长。检查用可计数的输入观察访问次数，而不是计时。
7. 不得修改输入；同一输入重复调用结果一致；结果必须与朴素实现完全一致。5,000 条事件的回放须在宽松的时间上限内完成。

## 流式会话投影

### 接口

- `ProjectionEvent = { seq: number; session: string; epoch: number; kind: 'open' | 'message' | 'close'; at: number; payload?: string }`。
- `ProjectionLimits = { maxSessions: number; maxBatchEvents: number; maxBatchBytes: number }`，各值为正安全整数；`logId` 为非空字符串。
- `SessionProjection(logId, limits, checkpoint?)`；`snapshot(): ProjectionCheckpoint`；`prepare(events): ProjectionTicket`；`commit(ticket, persist): Promise<boolean>`。
- `replayProjection(projection, source: AsyncIterable<readonly ProjectionEvent[]>, persist): Promise<ProjectionCheckpoint>` 串流恢复。
- `ProjectionError.code` 为 `invalid`、`gap`、`lifecycle`、`capacity`、`checkpoint` 或 `stale`。完整的只读类型见源码。

### 日志与生命周期

- `seq` 为正安全整数。初始 `through=0`，新事件必须连续；`seq` 不大于已处理 `through` 的事件视为重放前缀，忽略且不重新计数。日志源被假定不可变，不要求检出已确认 seq 的内容被恶意替换。
- `session` 非空，`epoch` 为正安全整数，`at` 为有限数（允许负数），`payload` 可选字符串。
- 每批先验证所有事件的形状和预算（包括重放事件）：事件数超过 `maxBatchEvents`，或全部 payload 的 UTF-8 字节和超过 `maxBatchBytes`，报 `capacity`；形状无效报 `invalid`；序号跳跃报 `gap`。
- 新 session 必须先 open，且 `epoch=1`。open 时该 session 必须未打开；重开已关闭的 session，epoch 必须是原 epoch+1。message/close 只能应用于已打开且 epoch 相同的 session，否则报 `lifecycle`。
- open 创建或重置该生命周期：`messages=0`、`bytes`=本次 payload 字节数、`lastAt=at`；message 累加 `messages`；message/close 都累加 payload 字节数并把 `lastAt` 更新为最大值。close 关闭但保留该行，重开后重新计数。
- 最多保留 `maxSessions` 个不同 session（包括已关闭的行），超出报 `capacity`。投影只保留各会话当前生命周期的累计数值，不保留历史事件或 payload；检查点大小与会话数相关，与已重放的事件数无关。

### 准备与确认

- `prepare` 是同步的整批事务：任意错误都不改变已确认的投影；成功时返回冻结的 `ticket = { through, accepted }`，`accepted` 是本批新事件的数量。准备期间复制需要的输入，不保留调用方可修改的事件引用。
- `commit` 只接受本实例实际签发、基于当前已确认代际、尚未成功消费的 ticket；伪造、跨实例、陈旧或重复的 ticket 返回 `false`，且不调用 `persist`。并行的 commit 按调用顺序排队；先成功确认的那个使同代的其它 ticket 过期。
- 非空的有效提交把完整冻结的 checkpoint 交给 `persist` 并等待；`persist` 成功后才同时发布投影、`through` 与代际。持久期间 `snapshot()` 保持旧的确认切面。`persist` 抛错时以同一对象拒绝，状态不变，同一 ticket 可以显式重试，后续队列不被这次失败堵塞。`persist` 抛错即表示未提交。
- `accepted=0` 的纯重放提交返回 `true`，不调用 `persist`，消费该 ticket 但不推进确认代际。回调自身的外部副作用不在回滚范围内。

### 检查点与背压

- `checkpoint = { schema: 1, logId, through, rows }`；rows 按 id 的 JavaScript 字符串顺序排序，每行含 `id`、`epoch`、`open`、`messages`、`bytes`、`lastAt`。schema 与 logId 必须匹配当前日志；through、epoch、messages、bytes 须满足相应的非负/正安全整数约束，lastAt 有限，行 id 非空且不重复，rows 不超过 `maxSessions`；否则报 `checkpoint`。
- 构造时隔离检查点输入；`snapshot()` 返回的记录、数组和嵌套行都冻结，之后的编辑不改变旧快照。用 checkpoint 重建后从已确认的 `through` 继续，旧前缀可以重放且不会重复累计。
- `replayProjection` 每次只从 source 取一批，必须等本批 commit 确认后才请求下一批，不缓存整个日志。准备、迭代源或持久化失败时拒绝并关闭迭代器，不再继续请求；此前已确认的切面保留。

## 限制

- 只修改 `starter/`，不要修改 `public-tests/`。
- 不得引入第三方运行时依赖。
- 只能使用可擦除的 TypeScript 语法：不得使用 `enum`、`namespace`、构造函数参数属性。

## 运行公开检查

在工作区根目录运行：

```powershell
node --test --test-isolation=none --test-reporter=tap "public-tests/**/*.test.ts"
```
