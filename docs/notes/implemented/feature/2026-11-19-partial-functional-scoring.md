# Agent Note: 可用验证按组比例计分，关键项失败的组记 0

Status: implemented

## Problem

[09-27 的决定](../bug-fix/2026-09-27-failure-isolation-and-zero-scores.md)让 `check-failed` 的可用验证一律记 0。结果是任何一项检查失败都与"什么都没做"同分：题库多数题目又被大多数模型全部通过，分数只剩"50 或 0"两档，区分度主要来自裁判的质量分，无法看出作答在功能上做到了哪一步。

## Decision

> 规则版本沿革：0.2.0 引入本节的部分计分（当时可用验证满分 50，另有代码质量 50）；0.3.0 移除代码质量分与裁判，五组权重改为 40/20/20/10/10、满分 100，合格只看关键项与执行异常（见 [移除代码质量分与裁判](../architecture/2026-11-19-remove-quality-and-judge.md)）。部分计分规则本身不变。


- `scoreExecution`（`packages/core/src/index.ts`）：组分 = 通过项权重 / 组总权重；组内任一关键项失败，或分类不是 passed 时关键项未取得结论，该组整组记 0。超时/OOM 时未运行的项仍记 0。分类为 `check-failed` 但全部检查都显示通过（进程异常）时可用验证记 0。基础设施故障与取消仍为 `null`。
- 关键缺陷一定不合格（0.3.0 起合格 = 关键项全部通过且执行无异常）。
- 评分规则版本 `rubricVersion` 是 `@fsa/contracts` 中唯一的来源，执行清单 `ruleVersion`（`@fsa/runs`）引用它；旧版本存档的读取方式见移除质量分的笔记。
- 混用：成绩汇总的执行环境指纹（`packages/evaluation/src/suite.ts`）已包含规则版本，同一实验里出现两种规则会被 `comparisonGroups` 记为"执行环境不一致"而拒绝合并。

## Alternatives considered

- 完全按通过项比例计分（09-27 之前的口径）：梯度最细，但关键缺陷的作答也可能拿到接近满分的可用分，09-27 时 ARCH-04 就因此得到 79.58 总分。
- 有关键项失败时可用分减半：所有带关键缺陷的作答上限 25，区间内仍有梯度，但"减半"与题目结构无关，解释成本高。
- 维持"失败记 0"：用户明确要求改为部分计分。

## Consequences

- 题目的分组与关键标记直接决定分数，修改 manifest 的 `group`/`critical` 就是修改评分；本次同时把 STATE-04 等题明显错配的分组改正（见 [泄题清理](../testing/2026-11-19-task-leak-cleanup.md)）。
- 未修改的 starter 也可能在没有失败关键项的组里得分；各题基线以最近一次 `pnpm container:trial --all --alternatives` 记录为准，比较均分时这是“什么都没修”的基线。
- 不同规则版本的成绩不可合并比较。

## Verification

- `packages/core/src/scoring.test.ts`：非关键失败按比例扣分；关键项失败只清零所在组；判为失败但检查全通过记 0；超时未取得结论的关键项清零所在组；旧规则存档只由旧规则 schema 识别。
