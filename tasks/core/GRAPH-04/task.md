# GRAPH-04 · 依赖图批次更新与诊断快照原子发布

TypeScript on Node.js 24；题目版本：0.4.0。

## 现场

语言服务接收一批文件变化，更新依赖关系，在后台重算诊断，最后把一致的图与诊断交给查询方。编辑器出现了以下故障：改走另一条依赖后仍重算旧消费者；连续两批改动漏算了第一批；后台旧任务完成后，查询又看到较旧的状态；删除文件时其消费者仍然存在，删除和随后的重建没有反映在诊断里；订阅了发布结果的界面偶尔停在过期视图，或者在回调里读到的还是上一版。

修复 starter 的行为，保留既有 Invalidator 接口及兼容行为。`graph.ts` 与 `workspace.ts` 是实现入口，内部组织可以调整。不要依赖任务到达次序，也不要假设同一时刻只有一个 prepare。

## 冻结接口

workspace.ts 导出：

```ts
interface Document { readonly id: string; readonly deps: readonly string[]; readonly value: string }
type Change = { readonly kind: 'put'; readonly document: Document } | { readonly kind: 'delete'; readonly id: string };
interface Diagnostic { readonly id: string; readonly value: string }
interface Snapshot { readonly generation: number; readonly documents: readonly Document[]; readonly diagnostics: readonly Diagnostic[] }
interface Prepared { readonly generation: number; readonly affected: readonly string[] }
type Evaluate = (document: Document, get: (id: string) => Document | undefined) => string | Promise<string>;
class DependencyWorkspace {
  constructor(documents: readonly Document[]);
  get generation(): number;
  apply(changes: readonly Change[]): number;
  snapshot(): Snapshot | null;
  prepare(evaluate: Evaluate): Promise<Prepared>;
  commit(ticket: Prepared): boolean;
  subscribe(listener: (snapshot: Snapshot) => void): () => void;
}
```

invalidation.ts 的 `Node` / `UnknownNodeError` / `Invalidator` 仍是公开接口。

## 接受编辑与依赖关系

- 文档 id 按原字符串区分；deps 是集合，重复依赖等价于一条边。构造参数含重复 id 抛 `TypeError`。
- `generation` 从 0 开始。非空的有效批次整批接受，并且只增加 1；空批次不变。
- put 可新增或替换文档；delete 删除当前已接受图中的文档，目标不存在抛 `UnknownNodeError`。同一批次重复操作同一个 id 抛 `TypeError`。失败批次不改变图、代际、待算集合与发布状态；操作顺序不改变有效批次的结果。
- 依赖允许指向暂不存在的文档，此时 `get` 返回 `undefined`。删除目标不会自动删除消费者的 deps；之后重新新增这个目标，必须重新影响这些消费者。旧 `Invalidator` 接口仍拒绝未知节点。
- 单批受影响集合 = 变化的 id 本身 + 变化前后依赖图中所有直接或间接消费者的并集。环、钻石、孤立节点都适用；结果去重并按 JavaScript 字符串字典序排序。
- 尚未成功发布的多批受影响集合必须累计，包括已删除的 id。构造时全部文档待算。每次接受的 Document 都与调用方的可变对象隔离。

## 计算与发布

- 初始 `snapshot()` 为 `null`。`apply` 和 `prepare` 不改变已发布的快照。
- `prepare` 在调用时捕获图、代际和完整的待算集合，对其中仍存在的文档调用 `evaluate` **恰好一次**；不调用无关文档，也不调用已删除文档；调用顺序与是否并行不作要求。`get` 与 `document` 始终来自这同一份捕获状态，即使 await 期间或回调重入时 apply 了新批次。
- 准备结果包含准确的 `affected`（包括删除项）。候选诊断保留未受影响项、替换重算项、移除已删除项。evaluate 返回的字符串可能来自外部存储或异步计算，本题不规定诊断内容。
- 任一 evaluate 抛错或拒绝时 prepare 拒绝；已经接受的编辑保留，已发布快照不变，全部工作仍可重试。
- `commit` 只有在 ticket 是本实例实际签发、对应当前代际、并且从该次 prepare 开始尚无其它成功发布时才成功。伪造、跨实例、陈旧、重复、同代晚完成的其它 ticket 返回 `false`，不改变任何状态。成功时图与完整诊断一起发布，并清空本代待算集合；旧代的完成不能确认新代的工作。
- 已返回的输入视图、ticket、snapshot（含嵌套数组和记录）不可被调用方篡改，也不会随后续编辑变化。并发语义指单个 Node 进程内的异步并发与回调重入，不涉及共享内存多线程。

## 订阅

- `subscribe(listener)` 注册监听器并返回取消函数；取消可以重复调用，取消后不再收到通知。
- 只有 `commit` 成功发布时才通知，每次成功发布对每个仍在订阅的监听器恰好通知一次；`apply`、`prepare` 与被拒绝的 `commit` 都不通知。
- 监听器被调用时，本次发布已经生效：监听器内调用 `snapshot()` 得到的就是本次发布的快照。
- 单个监听器抛错不得让 `commit` 失败、不回滚发布，也不得阻止其余监听器收到通知。不同实例的监听器互不影响。

## 规模与兼容

- 受影响计算不得无限递归或栈溢出。旧 `Invalidator` 必须能处理 20,000 节点的深链或环，返回自身及全部传递消费者；未知的 changed/deps 抛 `UnknownNodeError`；各次调用互不污染。
- 工作空间包含至少 12,000 个无关文档时，连续 80 次孤立的单点编辑总共只允许 80 次诊断调用；环内的更改只重算环及其消费者一次。调用次数在回调之外计数。
- 内存与总时间遵守执行限制；允许为事务快照复制索引，不限定实现算法。
- 只修改 `starter/`，不引入第三方依赖，使用 Node 原生 TypeScript 支持的语法。

## 运行公开检查

```powershell
node --test --test-isolation=process --test-reporter=tap "public-tests/**/*.test.ts"
```
