# PERF-05 · 增量工作区索引：批量刷新、懒构建与持久缓存

题目版本：0.1.0；运行时：Node.js 24 原生 TypeScript 类型剥离。

## 场景

编辑器扩展为工作区维护一份“符号 → 定义文件”的索引。解析很贵，所以索引在第一次需要时才构建，并把结果存进持久缓存，下次打开工作区时只处理变化的文件。线上观察到：

- 打开工作区时几个面板同时查询，索引被完整构建了好几遍；
- 构建期间保存的文件，索引一直停留在旧内容；
- 保存后很快关闭再打开，偶尔读到旧符号（文件大小和修改时间都没变）；
- 批量保存时同一个文件被反复解析，没改内容的文件也被重新解析；
- 查询偶尔得到一半新、一半旧的结果；
- 一次读取失败后，那批改动再也没有进入索引；
- 第一次构建失败之后，索引再也构建不起来。

修复 `starter/src/workspace-index.ts`。`starter/src/ports.ts` 是冻结的端口定义与 `hashText`，不得修改。

## 接口

```ts
class WorkspaceIndex {
  constructor(options: IndexOptions);   // fs、cache、parse、now，可选 mtimeResolutionMs（默认 1000）
  ensureReady(): Promise<void>;
  notify(path: string): void;
  flush(): Promise<void>;
  query(name: string): readonly string[];
  stats(): IndexStats;                  // { ready, files, pending, parses }
}
```

`mtimeResolutionMs` 必须是非负安全整数，否则构造函数抛 `RangeError`。

## 行为契约

### 首次构建

- `ensureReady()` 第一次调用时开始构建；构建进行中再次调用共享同一次构建（文件只列举一次、每个文件最多解析一次）；构建成功后的调用立即完成。
- 构建失败时，所有等待这次构建的调用都以同一个错误拒绝；之后再调用 `ensureReady()` 会重新构建。
- 构建步骤：`cache.load()` 取得上次保存的缓存（可能为 `null`），`fs.list()` 列出文件，对每个文件 `fs.stat()`。`stat` 或 `read` 返回 `null` 的文件不进入索引。
- 缓存条目**可信**的条件：缓存中有该路径，`size` 与 `mtimeMs` 都与当前 `stat` 相同，并且 `savedAt - mtimeMs >= mtimeResolutionMs`。可信条目直接复用其符号，不读取内容、不解析。
- 不可信时读取内容并用 `hashText` 计算哈希：与缓存条目的哈希相同则复用其符号（不解析），否则调用 `parse`。之所以需要时间窗口：文件在缓存保存前后的同一时间粒度内被改写时，大小和修改时间可能都不变。

### 变更通知与刷新

- `notify(path)` 记录一个可能已变化（或已删除）的路径；`path` 必须是非空字符串，否则抛 `TypeError`。同一路径的多次通知合并为一条待处理项；`stats().pending` 是待处理的不同路径数。通知可以在任何时候到达，包括首次构建进行期间；待处理项保留到某次刷新处理它们为止，构建不会清除它们。
- `flush()` 先等待 `ensureReady()`，再处理**开始处理时**已有的全部待处理路径；处理期间新到达的通知留给下一次刷新。多次 `flush()` 按调用顺序依次执行。
- 刷新时对每个路径重新 `stat` 与 `read`：不存在则从索引移除；存在则计算哈希，与当前索引中该文件的哈希相同时不重新解析，否则解析一次。
- 刷新中任一端口操作抛错时，`flush()` 以该错误拒绝，这一批的路径全部回到待处理队列，已发布的索引不变；之后的刷新照常工作。

### 发布与缓存

- 构建和每次刷新都在全部处理完之后**一次性**发布：查询要么看到上一次发布的完整结果，要么看到这一次的完整结果。首次构建完成前查询结果为空。
- 每次发布之后调用 `cache.save({ savedAt: now(), files })`，`files` 包含每个已索引文件的 `path`、`size`、`mtimeMs`、`hash` 与 `symbols`。保存失败不影响已发布的索引，也不让 `ensureReady` / `flush` 失败。

### 查询与统计

- `query(name)` 返回定义该符号的文件路径，按字典序排序，没有时返回空数组；调用方修改返回值不能影响索引。
- `stats().files` 是已发布索引中的文件数，`parses` 是自构造以来调用 `parse` 的总次数，`ready` 表示首次构建已成功。

### 性能要求

可信的未变文件既不读取也不解析；内容未变的文件不重新解析；同一次构建或刷新中每个变化的文件恰好解析一次。

## 限制

只修改 `starter/src/workspace-index.ts`；不得修改公开检查与 `ports.ts`，不引入第三方依赖，不使用真实计时器；只能使用可擦除的 TypeScript 语法。

## 运行公开检查

```text
node --test --test-isolation=process --test-reporter=tap "public-tests/**/*.test.ts"
```
