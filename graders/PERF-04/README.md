# PERF-04 受信侧资产与独立验证计划

本目录只对受信验证方可见，不进入候选工作区（导出只复制 manifest 的 `workspace.entries`）。

| 路径 | 用途 |
| --- | --- |
| `checks/replay.hidden.test.ts` | 未公开检查：4 倍规模访问次数比值、每个事件独立会话、缺省会话、输入不可变、原始耗时样本 |
| `reference.patch` | 参考修复：保留单次摘要回归，增加流式投影的持久确认、日志身份与代际隔离 |
| `alternative/starter/src/replay.ts` | 替代实现：索引循环累加后再一次性排序会话统计 |
| `checks/projection.hidden.test.ts` / `mutants.json` | 生命周期、事务准备/确认、检查点恢复、背压及四种近似错误修复 |
| `benchmark.ts` / `benchmark-policy.json` | 51,828 条事件、160 个会话、828 次确认的流式投影主路径与未校准计时策略 |

复杂度断言使用 **可计数的输入**（Proxy 统计元素访问次数），不使用计时，因此与机器负载无关；
题目 0.2.0 的资源检查记录 2 次预热后的 7 次原始耗时/RSS/堆样本，并仅用一个宽松上限判断能否在基本预算内完成；它不直接换算性能质量分。

性能采样命令：`node graders/PERF-04/benchmark.ts <冻结工作区>`。平台只运行这份固定受信脚本，参考和候选分别从冻结快照物化，在同环境交替预热 2 轮、采样 7 对。所有重放都核对完整摘要语义，不能跳过工作换分。质量证据使用外部进程计时与资源采样；脚本 JSON 内部的耗时、吞吐和 RSS 仅供诊断。策略仍为 `calibrated=false`，本机测量不得冒充 Linux 隔离正式成绩。

## 独立验证计划

1. 导出候选工作区，断言其中没有 `__checks__`、`graders/` 或 `reference.patch`。
2. 未修复的起始版本只应在 `grader.defectDetectors` 声明的复杂度及流式投影检出项上失败。
3. 应用参考补丁后，公开与隐藏检查必须全部通过。
4. 覆盖替代实现后，公开与隐藏检查必须全部通过。
5. 任一阶段缺失检查 ID 都视为未取得结论。

运行：`pnpm task:verify PERF-04`、`pnpm task:mutants PERF-04`。0.3.0 新增资产的来源机制见 `source-evidence.json`；公开/隐藏三向通过不代表真实模型难度已经校准。

## 题面条款对照（0.4.0）

每项隐藏检查都能从下发的 TASK.md 推出；题面不描述隐藏检查本身。

| TASK.md 条款 | 隐藏检查 |
| --- | --- |
| replaySession 1–5、7 | unique-sessions-per-event、default-session-is-empty-string、does-not-mutate-input、timing-samples-are-bounded |
| replaySession 6 | scaling-ratio-is-subquadratic |
| 日志与生命周期 | projection-lifecycle-and-failed-batch-atomicity、projection-bounds-payload-count-and-session-state |
| 准备与确认 | projection-isolation-until-persist-ack、projection-rejects-stale-and-forged-tickets |
| 检查点与背压 | projection-checkpoint-log-identity-and-aliases、projection-backpressure-and-iterator-close、projection-seeded-partitions-match-independent-fold |
