# INT-CWT · LSP、缓存与编辑器全链路

原仓库集成题，题目版本 0.2.0。运行时 .NET 10，离线携带原依赖 FSharp.Data 3.3.1。集成题成绩单独报告。

## 来源与边界

`starter/upstream` 保存 cwtools-vscode 固定版本中的 Tokenizer、Parser、Ser、Types、DocumentStore、PathIdentity、Locking、DiagnosticInvalidation、RefreshLockPhases 等原始模块及其 MIT 许可；`starter/lib` 保存固定依赖、包元数据与 Apache 2.0 许可。运行时不联网拉取包。

这是原模块的跨层集成：合成编辑器通过真实的 Content-Length JSON-RPC 字节流发送 open/change/close，下游使用原协议解析、增量文档缓存、真实 F# 锁与诊断失效跟踪。索引和诊断采用公开的轻量确定性分析：按空白分词，索引为去重排序的词列表，诊断数为精确单词 `error` 的次数。不启动 VSCode GUI、CWTools 游戏分析器或全仓构建。

## 故障现象

- 编辑器发送增量修改后，查询到的文本、索引和诊断仍是修改前的内容。
- 文档关闭、以相同版本号重新打开，或者配置切换之后，之前准备好的旧结果仍然被发布到界面。

## 可修改范围

可以修改 `starter/Pipeline.fs` 与 `starter/upstream/src/LSP/` 下的源文件。必须保留全部原模块的公开签名、既有注释与上游许可，不能把 DocumentStore、锁或解析器替换成自写的简化实现。不得修改检查、依赖二进制和 `starter/upstream` 中 LSP 目录以外的源文件。

## 公开集成接口

`#load "starter/bootstrap.fsx"` 后使用 `BenchmarkPipeline`：

```fsharp
type Plan = { Path: string; Version: int; Generation: int64; Admission: Admission option; Symbols: string list; Errors: int }
type Pipeline =
    new: (string -> unit) -> Pipeline
    member Feed: byte[] -> unit
    member Configure: unit -> unit
    member Prepare: string -> Plan
    member Publish: Plan -> bool
    member Text: string -> string option
    member Symbols: string -> string list option
    member Errors: string -> int option
    member Retained: int
    member WriteHeld: bool
    interface System.IDisposable
```

## 行为契约

- `Feed` 接受完整的一个或多个原 LSP 帧；UTF-8 的 Content-Length 按字节计算。didChange 保留上游的完整替换语义，以及同一版本消息内多条增量编辑的语义。
- `Prepare` 只准备快照，不发布。`Publish` 只接受文档仍然打开、版本相同、配置与生命周期代际相同、并且诊断准入仍然精确有效的 Plan。被拒绝的 Plan 返回 `false`，不改变索引、诊断或当前失效状态，也不通知界面。
- 关闭文档会清除其文本、索引、诊断及单文件失效状态；相同 URI、相同版本重新打开后，也不得接受旧生命周期的结果。
- `Configure` 切换代际，使旧计划失效并清除已发布的投影；之后新的 Prepare/Publish 可以恢复当前的索引和诊断。
- 发布通知只在根写锁释放之后执行；原 Locking 的异常路径必须释放真实锁，后续请求仍能取得锁。
- 多条增量编辑之后的文本、索引、诊断必须与完整文本的分析结果一致。关闭后保留的条目归零，不能无限累积。

## 运行公开检查

在工作区根目录执行 `dotnet fsi public-tests/checks.fsx`。公开检查保留了上游 DocumentStore.Tests.fsx 的实际断言，只适配了加载路径和 TAP 输出。
