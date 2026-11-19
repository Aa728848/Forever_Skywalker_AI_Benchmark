# ARCH-05 受信侧资产与独立验证计划

来源机制：dsh-chatgpt-subscription 的 `host/dispatch-ledger`（折叠账本、守卫与预约表），按题目需要提炼并独立重写，不复制上游源码。

| 路径 | 用途 |
| --- | --- |
| `checks/oracle.ts` | 独立全量折叠（每次从完整事件表重新推导）与固定种子事件生成器，只用于差分 |
| `checks/ledger.hidden.test.ts` | 未公开检查 |
| `reference.patch` | 参考：按运行/工作项计数增量维护，快照时一次性物化冻结 |
| `alternative/starter/src/` | 替代：结局计数数组 + 按工作项的占用/完成集合，待结算表用插入队列与懒删除；预约表按签发方分桶 |

## 题面条款对照（0.1.0）

| TASK.md 条款 | 隐藏检查 |
| --- | --- |
| 运行状态（聚合优先级） | aggregation-priority-table |
| 运行与尝试（被拒重试认领、重复计数） | denied-retry-reclaims-namespace |
| 运行状态（报告、释放历史、孤儿报告） | report-transitions-and-history |
| 展示上限 | display-caps-keep-complete-totals |
| 运行与尝试（未结算表上限与淘汰） | pending-table-evicts-oldest-and-stays-unknown |
| 顺序与重放、折叠规则全体 | seeded-stream-matches-independent-fold |
| 输入校验 | invalid-batch-is-atomic |
| 快照 | snapshot-is-frozen-and-isolated |
| 守卫：容量 | guard-capacity-excludes-own-call |
| 守卫：预约冲突、过期、淘汰 | guard-reservations-per-issuer-ttl-and-idempotent |
| 守卫：重复、工作项占用、被拒重试 | guard-brief-busy-and-denied-retry-allowed |
| 工作项 | brief-states-and-latest-run |
| 规模 | fold-scales-linearly |

验证：`pnpm task:verify ARCH-05`、`pnpm task:mutants ARCH-05`。
