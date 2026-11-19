# FE-04 受信资产

来源：dsh-web/packages/dsh-plugin-manager/tests/gateway-jobs.spec.ts、deepseek-harness/benchmarks/long-session-browser/long-session.bench.ts。

公开检查覆盖主要契约，隐藏检查改变输入规模、边界与交错；不引入题面之外的要求。参考与替代实现使用不同的数据组织或控制流程。

使用 node scripts/task.ts verify FE-04 运行缺陷、参考补丁与替代实现的公开/隐藏六阶段检查。受信资产不向候选导出。

## 题面条款对照（0.3.0）

每项隐藏检查都能从下发的 TASK.md 推出；题面不描述隐藏检查本身。

| TASK.md 条款 | 隐藏检查 |
| --- | --- |
| 连接与序号 | state-snapshot-gap-and-dispose（序号、gap、dispose） |
| 渲染与资源 | state-workspace-eviction、resource-100000-events-retained-heap |
| 同步回调与重入 | reentrant-connect-retains-newest-handle、unsubscribe-reentry-supersedes-outer-switch、connect-error-keeps-confirmed-window-and-can-retry |
