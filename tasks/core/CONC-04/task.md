# CONC-04 · 持久分片归并、崩溃恢复与代际发布

- 运行时：TypeScript on Node.js 24（Node 原生类型剥离，仅可使用可擦除语法）。
- 题目版本：0.3.1。

## 场景

`starter/` 是一个可独立运行的最小项目，包含两个模块：

- `src/job-runner.ts` 把一批作业事件应用到持久检查点，并为每个生效事件执行一次外部副作用。线上观察到：进程崩溃后恢复，部分副作用被执行了两次；网络重传带来的重复或迟到事件覆盖了较新的状态。
- `src/shard-merge.ts` 把多个 worker 写出的分片归并成一份可见快照。线上观察到：崩溃恢复后可见快照不完整或混入了旧一代的内容，重复提交与旧任务的重试会改写已经发布的结果。

在**不改变公开接口**的前提下修复这两个模块。

## JobRunner 公开接口（冻结）

```ts
export interface JobEvent { readonly id: string; readonly seq: number; readonly kind: 'add' | 'commit' | 'cancel'; readonly payload?: string }
export interface JobStore { read(key: string): string | null; write(key: string, value: string): void }
export interface EffectLedger { has(effectId: string): boolean; apply(effectId: string): void }
export interface ApplyOutcome { readonly applied: string[]; readonly skipped: string[] }
export const checkpointKey = 'job-runner/checkpoint';
export class JobRunner {
  constructor(store: JobStore, effects: EffectLedger);
  apply(events: readonly JobEvent[]): ApplyOutcome;
  resume(events: readonly JobEvent[]): ApplyOutcome;
  state(): { readonly committed: string[]; readonly pending: string[]; readonly lastSeq: number };
}
```

## JobRunner 行为契约

1. 事件按 `(seq, id)` 升序处理；每个生效的事件产生一个副作用，副作用 id 等于事件 id。
2. 同一事件 id 只生效一次，重复出现记入 `skipped`。
3. `seq` 小于等于已处理最大 `seq` 的事件是迟到事件，忽略并记入 `skipped`，不得覆盖更新的状态。
4. 状态语义：`add payload` 加入 `pending`；`commit payload` 从 `pending` 移到 `committed`；`cancel payload` 从 `pending` 移除；缺省 `payload` 时状态不变，但事件仍然生效。
5. 副作用恰好一次：`effects.has(id)` 为 true 时不得再 `apply`；重复事件、重放与恢复都不得重复执行。
6. 崩溃模型：`store.write` 抛错代表进程在该点崩溃，之后不再使用这个实例。用新实例对同一批事件调用 `resume()`：崩溃前已经执行过的副作用不得再次执行；已持久化为生效、但副作用尚未执行的事件必须补做且只做一次；其余事件按正常规则处理。
7. `state()` 只反映存储中已持久化的状态（`committed` / `pending` / `lastSeq`）。构造 `JobRunner` 不得读写副作用账本。
8. `applied` 是本次真正生效的事件 id，`skipped` 是被跳过的事件 id，都按处理顺序排列。

## ShardMerge 公开接口与契约

`ShardMerge(root, hook?)` 提供 `prepare(generation, runId, shards)`、`completeShard(runId, shardId)`、`pending(runId)`、`publish(runId): boolean`、`resume(runId): boolean`、`snapshot(): { generation: number | null; runId: string | null; lines: readonly string[] }`。`Shard = { id: string; lines: readonly string[] }`。

- 前置校验：`generation` 为非负安全整数，`runId`/`shardId` 非空，同一计划内分片 ID 不重复；不满足时抛 `RangeError`。
- `prepare` 冻结分片顺序与内容。同 runId、同内容重复调用是幂等的；同 runId、不同内容抛出消息含 `conflict` 的错误。新 runId 的代际必须严格递增，否则抛 `RangeError`。旧 run 的重试不能改写最新代际。
- `completeShard` 按冻结计划持久化指定分片，可以由不同进程并行、重复调用，不能依赖进程内的全局账本。`pending` 按声明顺序返回尚未持久化的分片 ID。
- `publish` 只允许针对当前最新准备的代际，且所有分片都已存在、SHA-256 与计划一致时，一次原子替换可见快照。尚未齐备或已过期返回 `false`；分片损坏时抛出消息含 `corrupt` 的错误，可见快照不变。归并顺序按分片声明顺序及分片内部行顺序，重复文本必须保留。
- `resume` 补齐缺失分片后发布，可在新进程中反复调用。返回的快照和传入的数组都与内部状态隔离。
- 固定磁盘协议：`root/runs/<sha256(runId)>/plan.json` 持久化计划；分片位于同目录 `shards/<sha256(shardId)>.json`，内容为 JSON 字符串数组；`root/head.json` 保存最新准备的 `{generation, runId}`；`root/visible.json` 保存完整可见快照。可以写唯一临时文件后原子 rename，崩溃遗留的 `.tmp` 不能被当作完整分片。
- `hook(FailurePoint)` 在 `plan-written`（计划已写、head 尚未更新）、`shard-written`（分片已写）、`snapshot-written`（可见快照已写）三处调用；在这些点抛异常或进程退出后，持久状态必须可以恢复。
- `prepare`/`publish` 由单一协调者串行调用，只有 `completeShard` 允许多进程并行；不要求跨进程多协调者的比较交换，也不承诺外部副作用恰好一次。

## 限制

- 只修改 `starter/`，不要修改 `public-tests/`。
- 不得引入第三方运行时依赖；不得依赖进程内全局状态或定时器。
- 只能使用可擦除的 TypeScript 语法：不得使用 `enum`、`namespace`、构造函数参数属性。

## 运行公开检查

在工作区根目录运行：

```powershell
node --test --test-isolation=none --test-reporter=tap "public-tests/**/*.test.ts"
```
