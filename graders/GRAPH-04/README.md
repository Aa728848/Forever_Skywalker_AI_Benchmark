# GRAPH-04 受信侧资产与独立验证计划

隐藏检查注入 `__checks__/`，只导入工作区的 `starter/src/invalidation.ts`；检查内置朴素全量可达性作为独立对拍基准。

| 路径 | 用途 |
| --- | --- |
| `checks/invalidation.hidden.test.ts` | 未公开检查：直接依赖、传递依赖对拍、环收敛、排序确定性、未知节点 |
| `reference.patch` | 参考修复：广度优先传播 + 已访问集合 |
| `alternative/starter/src/invalidation.ts` | 替代实现：递归深度优先 + 已访问集合 |

验证：`pnpm task:verify GRAPH-04`。

## 题面条款对照（0.4.0）

每项隐藏检查都能从下发的 TASK.md 推出；题面不描述隐藏检查本身。

| TASK.md 条款 | 隐藏检查 |
| --- | --- |
| 接受编辑与依赖关系 | replaced-edges-have-no-ghost-consumers、unpublished-batches-coalesce-with-tombstones、invalid-batch-is-atomic-and-empty-batch-preserves-ticket |
| 计算与发布 | old-generation-cannot-publish-or-acknowledge、preparation-failure-rolls-back-only-derived-work、ticket-identity-and-late-sibling-are-enforced、frozen-input-and-reader-snapshot-survive-reentrant-edit、seeded-churn-matches-independent-full-rebuild |
| 订阅 | subscribers-see-only-published-snapshots、subscriber-reads-the-just-published-state、listener-failure-cannot-roll-back-publication |
| 规模与兼容 | sparse-edits-do-not-reevaluate-unrelated-documents、resource-deep-cycle-terminates |
