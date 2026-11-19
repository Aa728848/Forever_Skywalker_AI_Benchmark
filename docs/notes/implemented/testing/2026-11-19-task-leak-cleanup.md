# Agent Note: 题面与下发资产的泄题清理

Status: implemented

## Problem

题库收缩到 16 题后，历史实测里多数模型能全部通过。逐题审查发现，下发给作答方的内容直接给出了诊断与修法，测到的是"按说明实现"而不是"定位并修复缺陷"：

- starter 里有"缺陷："注释，10 题直接写明缺陷位置和成因；CACHE-04 还有两条注释描述的缺陷在代码中并不存在，LIFE-04 留着空的占位分支。
- TASK.md 的背景段写"当前实现先…再…"；INT-CWT、INT-VERIFIER 列出注入缺陷清单与文件位置；INT-TRADING、INT-HARNESS 随 `starter/` 下发的 SOURCE.json 的 `changes` 字段原文描述了注入的缺陷。
- 题面按版本追加"0.2.0/0.3.0/0.4.0"段落，写入了加难时发现的陷阱（例如"版本号不能是实例计数器""单独存储并手工同步的做法无法通过"），以及隐藏检查覆盖的内容。
- 题面里有难度标签、"权重见 manifest.json"、三向验证与 fixture-ready 等流程文字，以及对其它题目的引用。
- 歧义：CACHE-04 "同一文件只有一个写入实例"与双实例版本判定互相矛盾；LIFE-04 `classify` 对"code=0 且带 signal"的优先级不清；题面版本号与 manifest 不一致；9 题的难度标签与目录不符。

## Decision

- 删除 starter 中全部缺陷注释、提示性文档注释和空占位分支；修复后的参考代码树逐字节不变，只重新生成 `reference.patch`（生成时必须关闭 `core.autocrlf`，否则补丁会整文件替换）。
- 16 份 TASK.md 改为：故障现象 + 冻结接口 + 一份合并后的当前契约 + 限制与运行命令。"怎么实现"的条款在隐藏检查只观察结果时改写为可观察的结果（如 CONC-04 的崩溃模型）；协议本身规定的细节（磁盘布局、检查点名称）保留。题面标题与 `catalog/tasks.json` 一致。
- 每题 `graders/<ID>/README.md` 维护"隐藏检查 → 题面条款"对照表，保证改写后每项隐藏断言都能从题面推出。
- 集成题：去掉缺陷清单和具体文件定位，可修改范围放宽到模块目录，题面不再给提交号；PROVENANCE.json、source-provenance.json 不再列入 `workspace.entries`，INT-HARNESS/INT-TRADING 的 SOURCE.json 移到题目包根目录。许可证与 INT-VERIFIER 的 `upstream-tests/` 照常下发。
- 16 题各升一个次版本。`packages/tasks/src/tasks.test.ts` 的"下发给作答方的工作区不含泄题信息"逐题导出工作区，拦截缺陷注释、版本段标题、评分资产引用、40 位提交号和来源清单文件。

## Alternatives considered

- 作答阶段放进容器、隔离宿主上的来源仓库：能堵住本机读取，但要改执行器并重新验收，本轮未做。
- 保留难度标签：标签尚未经实测校准，写进题面只会给作答方额外暗示。
- 只删注释、不改题面：题面的版本段和背景诊断才是主要泄露源。

## Consequences

- 新版本成绩与历史成绩不可比较；比较报告按题目版本区分。
- 残余风险（技术上仍可读取，只靠提示词约束）：作答在宿主上运行，本机有来源仓库及其固定提交（cwtools-vscode、dsh-llm-verifier、deepseek-harness），本机 DSH 检出的 `client/sessions/assistant-stream.ts` 已包含 INT-HARNESS 的修复；GitHub 仓库若公开，则 `graders/` 中全部隐藏检查与参考补丁（含已下线 39 题的资产）都可被检索。
- 公开检查文件中的注释未改动（受保护资产，内容不涉及缺陷位置）。

## Verification

- 16 题 `node scripts/task.ts verify` 全部通过；16 题已有及新增的近似错误修复全部有效检出（明细见 [加难笔记](2026-10-18-difficulty-hardening.md) 的重平衡一节）。
- `pnpm container:trial --all --alternatives` 在固定 Linux 镜像上 16/16：参考与替代 50/50，缺陷全部拦住。
- 守卫测试与 `pnpm catalog:check` 通过。
