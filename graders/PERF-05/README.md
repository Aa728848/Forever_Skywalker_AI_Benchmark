# PERF-05 受信侧资产与独立验证计划

来源机制：cwtools-vscode 的 `client/extension/indexing/indexService.ts`（懒构建、批量更新）与 `workspaceSymbolCache.ts`（按 size/mtime 的持久缓存），按题目需要提炼并独立重写。“同一时间粒度内改写”的复核规则对应 git 的 racy-clean 处理。

| 路径 | 用途 |
| --- | --- |
| `checks/harness.ts` | 可计数、可挂起的内存文件系统与缓存 |
| `checks/index.hidden.test.ts` | 未公开检查，含与全新全量构建的差分 |
| `reference.patch` | 参考：单飞构建，私有副本上处理后整体发布，失败批次放回队列 |
| `alternative/starter/src/` | 替代：阶段状态机，已发布视图不可变并按符号差量更新，待处理项按路径记代际 |

## 题面条款对照（0.1.0）

| TASK.md 条款 | 隐藏检查 |
| --- | --- |
| 首次构建（单飞） | concurrent-ensure-ready-builds-once |
| 首次构建（失败与重试） | build-failure-propagates-and-retries |
| 变更通知与刷新（构建期间的通知） | notifications-during-build-are-not-lost |
| 发布与缓存（一次性发布） | query-sees-only-published-index |
| 首次构建（可信条目）、性能要求 | warm-start-skips-unchanged-files |
| 首次构建（时间窗口复核） | racily-clean-entries-are-verified |
| 变更通知与刷新（合并、哈希比较）、性能要求 | coalesced-notifications-parse-each-path-once |
| 变更通知与刷新（删除） | deletes-and-recreations |
| 全部条款 | seeded-churn-matches-full-rebuild |
| 发布与缓存（保存内容） | cache-saved-after-publish-and-reloadable |
| 变更通知与刷新（顺序、失败批次） | flush-serializes-and-keeps-late-notifications |
| 查询与统计、接口校验 | query-results-sorted-and-isolated |

验证：`pnpm task:verify PERF-05`、`pnpm task:mutants PERF-05`。
