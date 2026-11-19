# STATE-04 受信侧资产与独立验证计划

隐藏检查注入 `__checks__/`，只导入工作区的 `starter/src/consistency.ts`；三层用可观察内存实现（记录 apply/revert 事件序列）。

| 路径 | 用途 |
| --- | --- |
| `checks/consistency.hidden.test.ts` | 未公开检查：顺序、完整回滚、失败后一致、错误层名、幂等 |
| `reference.patch` | 参考修复：记录已应用层并在失败时反向回滚 |
| `alternative/starter/src/consistency.ts` | 替代实现：先收集撤销闭包再统一执行 |

验证：`pnpm task:verify STATE-04`。

0.1.1 增加 starter/src/durable-coordinator.ts 的真实文件、进程提交后退出、重启投影重建与旧通知隔离；参考原子 JSON 与替代 JSONL 均通过。

## 题面条款对照（0.3.0）

每项隐藏检查都能从下发的 TASK.md 推出；题面不描述隐藏检查本身。

| TASK.md 条款 | 隐藏检查 |
| --- | --- |
| 同步三层协调 1–3 | rollback-order-is-exact-reverse、never-reverts-a-layer-that-was-not-applied、failure-at-first-layer-reports-that-layer、applied-records-every-successful-value-in-order、retry-after-failure-can-succeed、idempotent-check-does-not-disturb-other-values |
| 持久化：事务、重启与投影 | process-exit-after-durable-commit-recovers、cache-ui-interruption-and-duplicate-notifications-converge |
| 持久化：并发提交 | concurrent-commits-keep-every-transaction |
| 持久化：任意字符串键值 | arbitrary-keys-and-values-survive-restart |
| 持久化：存储不增长 | retries-and-notifications-do-not-grow-storage |
