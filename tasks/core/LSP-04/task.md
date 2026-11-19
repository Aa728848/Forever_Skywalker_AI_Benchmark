# LSP-04 · 并行工作区增量索引与安全发布

题目版本：0.3.0；运行时：F# / .NET 10。

## 场景

语言服务按工作区分代构建符号索引，构建可以被新一代取消。用户报告：构建失败或被取消后，查询看到了一半新一半旧的符号；关闭工作区时出现死锁或状态残留；同一文档的重复或过期结果覆盖了新结果。修复 `starter/src/WorkspaceIndex.fsx`。

## 固定接口

```fsharp
type Build = { Id: int; Workspace: string; Generation: int; Token: CancellationToken }
type View = { Symbols: Map<string, string list>; Versions: Map<string, int> }
type Index =
    member Begin: workspace: string * generation: int * expected: string list -> Build
    member Stage: build: Build * path: string * symbols: string list option -> bool
    member Publish: build: Build -> bool
    member Abort: build: Build -> unit
    member Snapshot: workspace: string -> Map<string, string list>
    member BeginWithVersions: workspace: string * generation: int * expected: Map<string, int> -> Build
    member StageVersioned: build: Build * path: string * version: int * symbols: string list option -> bool
    member View: workspace: string -> View
    member Close: workspace: string -> unit
```

## 行为契约

### 代际与提交

- `Begin` 声明本代要更新的文档路径。同一工作区的 generation 必须严格递增（首次 >= 0）。新一代会取消同工作区旧一代的 Token。
- `Stage(Some symbols)` 更新文档符号，`None` 删除文档。未声明的路径抛 `ArgumentException`；旧 Build 返回 `false`。
- 所有声明路径都有 Stage 结果后 `Publish` 才可能成功，并一次原子生效，保留未变化的文档。未齐全、已发布、已中止或旧代的 Publish 返回 `false`。
- 任何 Stage、Abort 或失败都不得暴露半成品。不同工作区相互隔离。所有方法都可能被真实 .NET 线程并发调用，`Snapshot` 必须返回稳定的不可变快照。

### 文档版本

- `BeginWithVersions` 为每条待更新文档冻结一个非负版本；`StageVersioned` 的版本不符，或者该路径在本代已经有结果时返回 `false`，不得覆盖，也不计入完成（同一路径以首次结果为准）。
- 原 `Begin` 把每条文档的版本设为 generation，原 `Stage` 使用该路径预先声明的版本。
- 未声明的路径仍抛 `ArgumentException`；旧 Build 或其它 Index 签发的 Build 先返回 `false`。不同 Index 实例即使 Build 的 Id 相同也不能互用。
- `View` 同时返回符号与对应的文档版本；删除同时移除两者；不暴露半成品，返回值不可变且稳定。原 `Snapshot` 接口保留。

### 生命周期与通知

- `Close(workspace)` 原子地清空该工作区已发布、在途与代际状态，然后在锁外取消旧 Token；取消回调可以访问快照，也可以以 generation=0 重新开始。
- `Begin`、`Abort` 同样先变更状态，再在锁外发出取消通知。取消回调抛出的异常按 .NET `AggregateException` 传播，但不回滚已经提交的状态。

## 限制

只修改 `starter/`，不得修改公开检查或固定接口，不引入第三方依赖。

## 运行公开检查

```text
dotnet fsi public-tests/checks.fsx
```
