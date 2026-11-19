# STATE-05 · 运行账本：防抖落盘、内存上限与崩溃恢复

题目版本：0.1.0；运行时：Node.js 24 原生 TypeScript 类型剥离。

## 场景

AI 代理的每次运行都会持续产生事件（模型增量、工具输出、状态变化）。运行账本把事件写到磁盘，崩溃后可以恢复，长会话里还要控制磁盘写入次数和内存占用。线上观察到：

- 进程重启后，新事件的序号和之前的事件撞车；
- 断电后事件文件末尾只写了半行，之后这个运行要么打不开，要么新事件读出来是乱的；
- 崩溃后，状态文件说已经写到第 N 条，事件文件里却没有这么多；
- 流式输出时每个增量都单独写一次盘；
- 打开过很多运行之后内存持续增长；
- 回看刚结束的运行时，最后几条事件缺失。

修复 `starter/src/run-ledger.ts`。`starter/src/types.ts` 是冻结的公开类型与常量，不得修改。

## 磁盘布局

根目录下每个运行一个子目录，目录名是 `runDirectoryName(runId)`。目录中：

- `EVENTS_FILE`（`events.jsonl`）：追加写入，每个事件一行 JSON，每行以 `\n` 结尾；
- `STATE_FILE`（`run_state.json`）：整体原子替换的 `RunState`（`runId`、`status`、`stableSequence`）。

## 接口

```ts
class RunLedger {
  constructor(root: string, options?: LedgerOptions);   // retainTerminal 默认 20；onCheckpoint 可选
  createRun(runId: string): void;
  append(runId: string, type: string, payload: unknown, options?: AppendOptions): Promise<number>;
  flush(runId?: string): Promise<void>;
  events(runId: string): Promise<readonly RunEvent[]>;
  state(runId: string): RunState;
  stats(): LedgerStats;                                  // { writes, memoryRuns }
  close(): Promise<void>;
}
```

## 行为契约

### 创建与追加

- `createRun`：`runId` 必须是非空字符串，否则抛 `TypeError`；已存在时抛出消息含 `already exists` 的错误。
- `append` 对未知运行以消息含 `unknown run` 的错误拒绝；对已结束的运行以消息含 `terminal` 的错误拒绝；`type` 不是非空字符串、或 `status` 不是 `done` / `failed` / `cancelled` 时以 `TypeError` 拒绝。被拒绝的追加不消耗序号。
- 每个运行的序号从 1 开始严格递增，`append` 返回本事件的序号；不同运行互不影响。事件保存 `payload` 的副本。
- `debounced: true` 且不带 `status` 的追加只进入该运行的缓冲区，不写盘，立即返回序号。
- 其它追加（非防抖，或带 `status`）把该运行缓冲区里的事件连同本事件作为**一个批次**写盘，等写入完成后再返回。
- 带 `status` 的追加使运行进入该终态，之后不能再追加。
- `flush(runId?)` 把指定运行（省略时为所有运行）的缓冲区作为一个批次写盘并等待完成；`close()` 等价于 `flush()`。

### 批次写入顺序

同一运行的批次按序号顺序依次写入。每个批次：

1. 把批次中的事件追加到事件文件并同步到磁盘，然后调用 `onCheckpoint('events-written', runId)`；
2. 再用临时文件加重命名原子替换状态文件，`stableSequence` 为该批次最后一个事件的序号，`status` 为写入时的运行状态，然后调用 `onCheckpoint('state-written', runId)`。

`onCheckpoint` 是同步回调，可能抛错或直接结束进程。因此任何时刻状态文件中的 `stableSequence` 都不超过事件文件中已有事件的最大序号。`stats().writes` 是已写入的批次数。

### 恢复

- 构造时同步读取根目录下已有的运行目录。
- 事件文件末尾没有以换行结尾的残缺内容不是事件：恢复时忽略它，并把它从文件中去掉，使之后追加的事件从新的一行开始。
- 运行状态取最后一个带 `status` 的事件，没有则为 `running`。状态文件可能落后于事件文件（崩溃在两步之间），也可能缺失。
- 恢复后 `state(runId).stableSequence` 等于磁盘上事件的最大序号；下一个序号接在“事件文件最大序号”与“状态文件 stableSequence”两者中较大者之后，绝不复用已出现过的序号。

### 查询与内存上限

- `state(runId)` 返回运行状态与已确认落盘的最大序号。
- `events(runId)` 按序号返回该运行的完整事件历史，包括仍在缓冲区或正在写入的事件。
- `retainTerminal` 必须是非负安全整数，否则构造函数抛 `RangeError`。内存中最多保留最近 `retainTerminal` 个**结束**的运行的事件（按结束先后，越晚结束越优先保留）；进行中的运行总是保留。被移出内存的运行，`events()` 先等待它尚未完成的写入，再从磁盘完整读回。重启时已经结束的运行不在内存中保留事件。
- `stats().memoryRuns` 是当前在内存中保留事件的运行数。

## 限制

只修改 `starter/src/run-ledger.ts`；不得修改公开检查与 `types.ts`，不引入第三方依赖，不使用真实计时器；只能使用可擦除的 TypeScript 语法。验证使用真实文件与真实子进程退出，不要求模拟断电或文件系统损坏。

## 运行公开检查

```text
node --test --test-isolation=process --test-reporter=tap "public-tests/**/*.test.ts"
```
