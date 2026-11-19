# LSP-04 受信资产

来源：cwtools-vscode/src/LSP/JsonRpcProtocol.Tests.fsx、cwtools-vscode/src/LSP/DocumentStore.Tests.fsx、cwtools-vscode/src/Main/RefreshLockIntegration.Tests.fsx。

公开检查覆盖主要契约，隐藏检查改变输入规模、边界与交错；不引入题面之外的要求。参考与替代实现使用不同的数据组织或控制流程。

使用 node scripts/task.ts verify LSP-04 运行缺陷、参考补丁与替代实现的公开/隐藏六阶段检查。受信资产不向候选导出。

## 题面条款对照（0.3.0）

每项隐藏检查都能从下发的 TASK.md 推出；题面不描述隐藏检查本身。

| TASK.md 条款 | 隐藏检查 |
| --- | --- |
| 代际与提交 | state-abort-preserves-snapshot、resource-parallel-staging、boundary-undeclared-and-stale |
| 文档版本 | document-version-and-duplicate-result、readers-observe-atomic-versioned-view |
| 生命周期与通知 | close-callback-reopen-and-foreign-ticket |
