# STATE-05 受信侧资产与独立验证计划

来源机制：cwtools-vscode 的 `client/extension/ai/runner/runLedger.ts`（按运行防抖落盘、稳定序号、终态运行事件的内存上限与按需回读）与 `durableStorage.ts`（原子写），按题目需要提炼并独立重写。

| 路径 | 用途 |
| --- | --- |
| `checks/ledger.hidden.test.ts` | 未公开检查：真实文件、真实子进程在两个检查点退出后恢复 |
| `reference.patch` | 参考：每个运行一条写入队列与待写批次，截断残缺末行 |
| `alternative/starter/src/` | 替代：全部运行共用一条串行写队列，按“已落盘条数”推导待写批次，残缺末行用临时文件重写修复 |

## 题面条款对照（0.1.0）

| TASK.md 条款 | 隐藏检查 |
| --- | --- |
| 批次写入顺序、恢复 | recovery-after-exit-at-each-checkpoint |
| 恢复（序号续接） | sequences-never-reused-after-restart |
| 恢复（残缺末行） | torn-trailing-line-is-repaired |
| 创建与追加（参数校验） | invalid-arguments-rejected |
| 批次写入顺序 | state-never-ahead-of-events |
| 查询与内存上限（淘汰后回读） | evicted-run-reads-back-complete-history |
| 创建与追加、磁盘布局 | multiple-runs-are-isolated |
| 创建与追加（防抖批次）、批次写入顺序 | debounced-burst-is-one-write |
| 查询与内存上限 | memory-keeps-bounded-terminal-runs |

验证：`pnpm task:verify STATE-05`、`pnpm task:mutants STATE-05`。
