# ARCH-04 受信侧资产与独立验证计划

隐藏检查注入 `__checks__/`，只导入工作区的 `starter/src/plugins.ts`；插件用可观察假实现（记录 setup/teardown 序列）。

| 路径 | 用途 |
| --- | --- |
| `checks/plugins.hidden.test.ts` | 未公开检查：成功切换、失败保留旧插件、失败释放新插件、teardown 只一次、同 id 空操作 |
| `reference.patch` | 参考修复：先 setup 新插件，失败则释放新插件并保留旧插件 |
| `alternative/starter/src/plugins.ts` | 替代实现：prepare/commit/rollback 阶段机 |

验证：`pnpm task:verify ARCH-04`。

## 题面条款对照（0.4.0）

每项隐藏检查都能从下发的 TASK.md 推出；题面不描述隐藏检查本身。

| TASK.md 条款 | 隐藏检查 |
| --- | --- |
| 同步宿主 1–4 | success-order-is-setup-then-commit-then-teardown、released-is-snapshot-and-rollback-then-retry-succeeds |
| 选择与发布 | reentrant-new-selection-is-visible-before-publication、same-active-selection-cancels-pending-intent、seeded-completion-order-has-one-owner |
| 资源作用域与清理 | committed-plugin-survives-previous-cleanup-error、cleanup-may-start-a-new-replace-without-waiting |
| 关闭 | reentrant-dispose-joins-unpublished-setup、dispose-waits-for-replaced-plugin-cleanup |
