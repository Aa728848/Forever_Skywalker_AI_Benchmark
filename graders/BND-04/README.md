# BND-04 受信资产

来源：dsh-chatgpt-subscription/test/responses-client.test.ts、dsh-llm-verifier/src/core.test.ts、llm-as-a-verifier/llm_verifier/fine_grained_reward.py。

公开检查覆盖主要契约，隐藏检查改变输入规模、边界与交错；不引入题面之外的要求。参考与替代实现使用不同的数据组织或控制流程。

使用 node scripts/task.ts verify BND-04 运行缺陷、参考补丁与替代实现的公开/隐藏六阶段检查。受信资产不向候选导出。

## 题面条款对照（0.3.0）

每项隐藏检查都能从下发的 TASK.md 推出；题面不描述隐藏检查本身。

| TASK.md 条款 | 隐藏检查 |
| --- | --- |
| 契约 1、4 | boundary-invalid-input、grammar-before-later-budget、json-grammar-differential-and-state |
| 契约 2、3、5、6 | differential-budget-boundary、utf16-token-offset-and-priority |
| 契约 7 | nodes-before-materialization、resource-deep-stack-safe |
| 契约 8 | state-rejection-does-not-leak |
