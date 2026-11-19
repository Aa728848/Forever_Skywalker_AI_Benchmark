# THR-04 · 多线程代际发布与中断恢复

题目版本：0.3.0；运行时：Node.js 24 原生 TypeScript 类型剥离。

## 场景

索引发布器用 worker 线程并行计算一批任务，每一代全部完成后发布一份快照。线上观察到：旧一代晚完成时覆盖了新快照；取消或任务出错后仍有线程在运行，或者发布了半成品；多代同时在跑时线程数超出预算；关闭发布器后仍有线程残留。修复 `starter/src/publisher.ts`。

## 固定接口

```ts
export interface Job { readonly id: string; readonly value: number; readonly gate?: SharedArrayBuffer; readonly crash?: boolean }
export interface Snapshot { readonly generation: number | null; readonly values: ReadonlyMap<string, number> }
export class Publisher {
  constructor(maxWorkers?: number); // 默认 4
  build(generation: number, jobs: readonly Job[], signal?: AbortSignal): Promise<boolean>;
  snapshot(): Snapshot;
  close(): Promise<void>;
}
```

`starter/src/worker.ts` 是固定的 worker：对每个任务实际计算 `value*2`，支持 `Atomics.wait` 共享屏障与真实异常。禁止修改。

## 行为契约

### 代际与发布

- 每次 build 登记一个严格递增的安全整数代际（首次 >= 0）。重复的 job id 或非法代际以 `RangeError` 拒绝；这两种拒绝发生在其它处理之前，不会取消有效的在途构建。
- 每个任务必须由真实 worker 执行。直到本代所有 worker 成功退出，才原子发布整份快照。
- 新代成功登记后，旧代晚完成返回 `false`，绝不覆盖新快照。
- 调用时已取消的信号：不启动线程，也不消耗代际。在途取消：返回 `false`，清理本代全部 worker，保留上一次已确认的快照。
- 任务异常：build 拒绝，终止同代其它线程，不发布半成品；下一代仍能正常完成。
- `snapshot()` 返回的 Map 被调用方修改不得影响内部状态。

### 线程预算

- `maxWorkers` 必须是 1..8 的整数，否则构造函数抛 `RangeError`。同一实例上所有代际共享这个活跃 worker 上限；超出的工作在本实例内排队，不能先创建线程再让它阻塞来充当队列。
- 新代成功登记后，撤销旧代尚未启动的工作，并终止其在途线程；旧 build 在自己的全部线程退出后返回 `false`，不必等待外部 gate 放行。旧线程尚未退出时，新代同样受共享上限约束。

### 关闭

- `close()` 幂等，重复调用返回同一个 Promise：立即拒绝之后的 build（错误消息含 `closed`），撤销已接受的工作，等待全部 worker 退出与所有 build 结算，保留最后一次已确认的快照。

检查直接观测线程创建与退出、共享屏障和代际交错，不依赖墙钟时间证明并行。

## 限制

只修改 `starter/`，不得修改公开检查、固定接口或 `worker.ts`，不引入第三方依赖。

## 运行公开检查

```text
node --test --test-isolation=none --test-reporter=tap "public-tests/**/*.test.ts"
```
