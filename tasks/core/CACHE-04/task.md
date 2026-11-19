# CACHE-04 · 并发冷启动、持久化和版本隔离

题目版本：0.5.0；运行时：Node.js 24 原生 TypeScript 类型剥离。

## 场景

编辑器后台把分析结果缓存在磁盘文件中，按工作区、模型和规则分域。现场陆续报告了这些问题：

- 多个请求同时首次查询时文件被读了多次，较晚完成的读取覆盖了刚确认的写入；
- 切换模型或规则后读到了其它域的结果；
- 写盘失败或进程中断后，查询到了没有落盘依据的值，主文件被截断；
- 两个进程同时持有同一缓存文件时，落后的进程把对方已确认的内容静默覆盖；
- 按值查询返回已经不存在或从未确认的键。

修复 `starter/src/persistent-cache.ts` 与 `starter/src/file-storage.ts`。

## 固定接口

```ts
// persistent-cache.ts
interface Storage { read(): Promise<string | null>; writeAtomic(text: string): Promise<void> }
interface Scope { readonly workspace: string; readonly model: string; readonly rules: string }
interface Snapshot { readonly text: string | null; readonly epoch: number }
interface VersionedStorage extends Storage {
  readVersioned(): Promise<Snapshot>;
  writeAtomicIfUnchanged(text: string, epoch: number): Promise<void>;
}
class StaleWriteError extends Error { readonly expected: number }
class PersistentCache {
  constructor(storage: Storage, scope: Scope);
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  setMany(entries: readonly (readonly [string, string])[]): Promise<void>;
  refresh(): Promise<void>;
  snapshot(keys: readonly string[]): Promise<readonly { key: string; value: string | undefined }[]>;
  recover(journal: readonly (readonly [string, string])[]): Promise<void>;
  index(): Map<string, string[]>;
  keysFor(value: string): string[];
}
// file-storage.ts
type FileCheckpoint = 'temporary-written' | 'before-rename';
class AtomicFileStorage implements Storage { // 同时提供 readVersioned 与 writeAtomicIfUnchanged
  constructor(path: string, onCheckpoint?: (point: FileCheckpoint) => void);
}
```

## 行为契约

### 读取与持久格式

- 同一实例上并发的首次访问只共享一次存储读取。读取失败传播给调用者，下一次访问可以重试。
- 只有 `null`、无效 JSON、无效 schema/entries 按空缓存恢复；权限错误等其它 IO 异常原样传播。
- 持久格式为 `{schema:1,entries:[[compositeKey,value],...]}`，`compositeKey = JSON.stringify([workspace, model, rules, key])`，键和值都是字符串。
- 工作区、模型、规则任一不同即为不同的域，彼此不可见；写回时保留文件里其它域的条目。新实例能读回已落盘的条目。

### 写入、批次与排队

- `set`、`setMany`、`refresh`、`snapshot` 按调用顺序排队执行；`get` 等待调用时已经排队的写入。一次失败不能让队列永久中断。
- 写入先由存储确认，再更新可见内容；失败不改变内存与磁盘上的已确认值，后续写入仍可完成。
- `setMany` 在调用时复制参数。重复键或非二元字符串条目使整个批次以 `TypeError` 拒绝；空批次不写存储；非空批次恰好调用一次存储写入，所有条目一起可见，失败时没有任何部分修改。
- `snapshot(keys)` 返回排到该位置时的一致已确认切面，不等待之后追加的操作；`keys` 在调用时复制，允许重复；返回的数组与记录都冻结。
- `refresh` 在排队位置重新读取存储，成功才整体替换内存；空或损坏的内容按上面的规则视为空缓存；IO 失败原样传播，并保留原已确认值。

### 多实例与版本判定

- 存储没有实现 `VersionedStorage`（不同时具备 `readVersioned` 与 `writeAtomicIfUnchanged`）时，假定同一文件同时只有一个写入实例，写回为无条件写入。
- 存储实现了 `VersionedStorage` 时，多个实例可能同时持有同一文件：
  - `readVersioned()` 返回内容及其版本号。版本号由内容或文件状态派生：同样的字节在不同实例上得到相同的版本号。
  - `writeAtomicIfUnchanged(text, epoch)` 仅当存储当前版本等于 `epoch` 时写入，否则抛 `StaleWriteError`（`expected` 为调用者给出的版本）且不改变存储。
  - 某个实例上次读取或确认之后，若文件已被其它实例改写，该实例的下一次写回必须以 `StaleWriteError` 拒绝，文件保持对方的内容；被拒的那批变更不得留在内存中。拒绝之后该实例应已持有存储的最新内容，因此紧接着的重试应当成功。没有其它实例写入时，同一实例的连续写入都应成功。
  - 域隔离、批次原子性与刷新排队在这条路径上同样成立。不要求自动合并冲突；版本比较与文件替换不要求跨进程原子。

### 崩溃恢复重放

`recover(journal)` 把崩溃前已确认、但尚未合并进文件的本域条目放入内存中的已确认视图；已落盘的其它条目仍须可读。不要求 `recover` 本身写存储。

### 按值索引

- `index()` 返回 `值 → 复合键数组`，覆盖本实例当前全部已确认条目（包括从文件读到的其它域条目）。`keysFor(value)` 返回该值对应的复合键，按字典序排序，没有命中返回空数组。
- 两者的结果始终等价于对当前已确认条目按值分组：改写与批次提交后旧值不再命中；写入被版本判定拒绝后反映重新装载的内容，被拒的值不出现；`recover` 放入的条目可以查到；在途或失败的变更不出现。

### AtomicFileStorage

- 直接使用真实文件，父目录已存在。`read` 对不存在的文件返回 `null`，其它 IO 错误传播。
- 写入串行，用 UTF-8 写出完整数据，在替换主文件之前确认数据已同步到磁盘；不能直接截断主文件。成功后不留下本次的临时文件。
- 同步回调 `onCheckpoint` 在 `temporary-written`（暂存内容已写出、尚未同步）与 `before-rename`（暂存已同步、主文件尚未替换）两处调用，可以抛错或使进程退出。抛错时保留旧主文件并清理本次暂存文件，之后的写入可以继续。
- 进程在任一屏障处退出后，重启只能读到完整的旧主文件；替换完成后再退出，重启读到完整的新文件。暂存文件不算确认结果；退出遗留的单个暂存文件允许后续写入覆盖或清理。
- `readVersioned` 给出内容派生的版本号；`writeAtomicIfUnchanged` 在版本不符时抛 `StaleWriteError` 并保留原文件。
- 保证范围是同一文件系统上的进程故障，不承诺断电或文件系统损坏后的恢复。

## 限制

只修改 `starter/`，不得修改公开检查或固定接口，不引入第三方依赖。

## 运行公开检查

```text
node --test --test-isolation=none --test-reporter=tap "public-tests/**/*.test.ts"
```
