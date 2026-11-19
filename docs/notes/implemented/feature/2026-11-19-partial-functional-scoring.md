# Agent Note: 可用验证按组比例计分，关键项失败的组记 0（评分规则 0.2.0）

Status: implemented

## Problem

[09-27 的决定](../bug-fix/2026-09-27-failure-isolation-and-zero-scores.md)让 `check-failed` 的可用验证一律记 0。结果是任何一项检查失败都与"什么都没做"同分：题库多数题目又被大多数模型全部通过，分数只剩"50 或 0"两档，区分度主要来自裁判的质量分，无法看出作答在功能上做到了哪一步。

## Decision

- `scoreExecution`（`packages/core/src/index.ts`）：组分 = 通过项权重 / 组总权重；组内任一关键项失败，或分类不是 passed 时关键项未取得结论，该组整组记 0。超时/OOM 时未运行的项仍记 0。分类为 `check-failed` 但全部检查都显示通过（进程异常）时可用验证记 0。基础设施故障与取消仍为 `null`。
- 合格判定不变：总分 ≥70、可用验证 ≥40、关键项全部通过。关键缺陷仍然一定不合格。
- 评分规则版本 `rubricVersion` 升为 0.2.0，是 `@fsa/contracts` 中唯一的来源：裁判判决模板与校验（`@fsa/judge`、`dsh-judge.ts`）、执行清单 `ruleVersion`（`@fsa/runs`）都引用它；`ExecutionScore`、预览成绩和执行清单的 schema 同时接受 0.1.0，历史存档可以读取。
- 混用：成绩汇总的执行环境指纹（`packages/evaluation/src/suite.ts`）已包含规则版本，同一实验里出现两种规则会被 `comparisonGroups` 记为"执行环境不一致"而拒绝合并。

## Alternatives considered

- 完全按通过项比例计分（09-27 之前的口径）：梯度最细，但关键缺陷的作答也可能拿到接近满分的可用分，09-27 时 ARCH-04 就因此得到 79.58 总分。
- 有关键项失败时可用分减半：所有带关键缺陷的作答上限 25，区间内仍有梯度，但"减半"与题目结构无关，解释成本高。
- 维持"失败记 0"：用户明确要求改为部分计分。

## Consequences

- 题目的分组与关键标记直接决定分数，修改 manifest 的 `group`/`critical` 就是修改评分；本次同时把 STATE-04 等题明显错配的分组改正（见 [泄题清理](../testing/2026-11-19-task-leak-cleanup.md)）。
- 未修改的 starter 也有可用分（Linux 容器全量试跑：INT-TRADING 40，BND/LSP/PERF-04 各 25，LIFE-04 22.14，API-04 与 INT-VERIFIER 各 20，STATE-04 15，ARCH-04 7.5，INT-CWT/INT-HARNESS 各 5，其余 0），它们仍判不合格；比较均分时这是“什么都没修”的基线。
- 0.1.0 与 0.2.0 的成绩不可合并比较；旧运行若要用新裁判复评，会因规则版本与执行清单不一致被拒绝，需要重新冻结作答。

## Verification

- `packages/core/src/scoring.test.ts`：非关键失败按比例扣分（40/50）；关键项失败只清零所在组（25/50）；判为失败但检查全通过记 0；超时未取得结论的关键项清零所在组；0.1.0 存档仍能通过 `executionScoreValidator`。
- `packages/executor/src/executor.test.ts` 的评审判决夹具改为 0.2.0 后，质量证据接入用例通过。
