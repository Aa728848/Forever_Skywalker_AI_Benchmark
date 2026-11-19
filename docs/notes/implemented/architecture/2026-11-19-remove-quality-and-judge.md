# Agent Note: 移除代码质量分、裁判与静态客观分

Status: implemented

## Problem

成绩原来由两半组成：受控执行的可用验证（50）与代码质量（50）。代码质量来自静态客观分（`@fsa/static`）与两轮模型裁判（`@fsa/judge` 及 DSH 评分会话）。这一半给评测带来了大量不确定性与运维负担：裁判协议中断、轮次不可比、模型版本漂移、待定成绩，以及每题两次额外的模型调用；而题库的区分度问题来自题目本身，质量分无法弥补。用户决定移除质量分与裁判，静态分析一起移除。

## Decision

- 成绩只来自受控执行（评分规则 0.3.0）：五组权重 40/20/20/10/10，满分 100，总分即可用验证；组内按通过权重比例计分，含失败关键项（或被测失败时未出结论的关键项）的组记 0；合格 = 关键项全部通过且执行无异常。部分计分规则见 [部分计分](../feature/2026-11-19-partial-functional-scoring.md)。
- 删除 `packages/judge`、`packages/static`、`packages/evaluation/src/dsh-judge.ts`、DSH 只评审会话、CLI 的 review / review-export / judge-config / judge-setup、API 的 review 与 human-review 接口、网页的裁判配置与质量分展示、配置检查里的“裁判配置”分组。
- 执行器的附加证据端口改名为 `EvidenceProvider`（`@fsa/executor`），只做性能配对采样：留档为环境事实，补充成绩性质（formal 需要 ready 题目、校准环境与容器隔离），不改变分数。
- 历史兼容：`@fsa/contracts` 保留 `LegacyExecutionScoreSchema`，`readExecutionScore` 识别 0.1.0/0.2.0 的旧成绩后标为旧规则、总分置空；汇总的执行环境指纹包含规则版本，新旧成绩不会被合并。旧运行事件里的 `static.analyzed` / `review.finished` 仍可读取；旧预览记录在列表中跳过。
- 用户 `.env` 中的 `BENCH_JUDGE_*` 不再被读取，也不会让配置判为未完成；网页不再提供这些键的写入。

## Alternatives considered

- 保留静态分析作为诊断信息、不计分：用户选择一起移除，避免维护一条不进入任何结论的链路。
- 保持 50 分制：报告里的“/50”会让人误以为缺了一半成绩。
- 合格另设总分门槛（≥80）：关键项已表达“不可接受的缺陷”，再设门槛会让题目分组权重变成额外的合格条件。

## Consequences

- 每次评分不再调用任何模型；作答之外的模型消耗为 0。
- 旧报告与旧运行记录仍可打开，但旧成绩不与新成绩合并；新一轮实测需要新的 `--experiment-id`。
- 被归档的笔记移到 `docs/notes/archived/`：2026-09-14-scoring-judge-and-language-evidence、2026-09-15-dsh-judge-protocol-diagnostics、2026-09-15-dsh-review-startup-and-evidence、2026-09-27-pending-elimination-and-per-round-merge、2026-09-14-bench-submit-static、2026-09-14-judge-adapter、2026-09-14-judge-provider-reasoning-controls、2026-09-14-judge-setup、2026-09-14-quality-composition、2026-09-14-quality-evidence-in-run-archive、2026-09-14-runtime-aware-static-objective、2026-09-14-static-objective-metrics、2026-09-15-dsh-judge-adapter、2026-09-15-dsh-judge-model-setup、2026-09-14-task-quality-and-judge-profile-integration。

## Verification

- 类型检查与生产构建通过；评分、执行器、评估、API、CLI、配置相关单元测试按新口径改写并通过；`pnpm test:e2e` 14/14。
- `pnpm score:rehearse` 给出 100/100、规则 0.3.0；`pnpm trial` 8/8；`pnpm container:verify` 五项边界全部通过。
