# THR-04 受信资产

来源：cwtools-vscode/src/LSP/Locking.Tests.fsx、cwtools-vscode/src/Main/RefreshLockIntegration.Tests.fsx、llm-as-a-verifier/llm_verifier/fine_grained_reward.py。

公开检查覆盖主要契约，隐藏检查改变输入规模、边界与交错；不引入题面之外的要求。参考与替代实现使用不同的数据组织或控制流程。

使用 node scripts/task.ts verify THR-04 运行缺陷、参考补丁与替代实现的公开/隐藏六阶段检查。受信资产不向候选导出。

## 题面条款对照（0.3.0）

每项隐藏检查都能从下发的 TASK.md 推出；题面不描述隐藏检查本身。

| TASK.md 条款 | 隐藏检查 |
| --- | --- |
| 代际与发布 | resource-failure-cleans-peers、state-three-generations-and-copy、preaborted-admission-and-size |
| 线程预算 | global-budget-and-superseded-queue、preaborted-admission-and-size（maxWorkers 校验） |
| 关闭 | close-cancels-queued-and-drains |
