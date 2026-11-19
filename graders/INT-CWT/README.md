# INT-CWT 受信资产

固定来源、许可与原文件 SHA-256 见题目包 PROVENANCE.json。baseline 中的 DocumentStore.fs 保留固定提交原字节，Pipeline.fs 为正确的组合适配；它们不导出给候选。

参考补丁恢复上游缓存版本判断并核对发布代际、文档版本及 admission。替代实现使用模式匹配完成发布准入。隐藏检查直接运行原协议、文档、锁与失效跟踪模块，没有调用来源工作区服务或修改来源仓库。

`node scripts/task.ts verify INT-CWT` 验证起始缺陷、参考与替代的公开/隐藏阶段。原 DocumentStore 回归断言包含在公开检查中，加载指令和报告包装是唯一适配。整个 VSCode 扩展构建和完整游戏分析器不在本题验收范围。
# 检验可信度补强（0.1.1）

在既有集成场景上补充旧文档版本晚发布、同版本通知后的诊断准入变化检查。`mutants.json` 的四个近似错误修复分别遗漏配置/生命周期、文档版本、诊断准入，或把通知移入根写锁。运行 `pnpm task:mutants INT-CWT`，必须全部声明检查正常结束，附加交叉失败原样保留。

## 题面条款对照（0.2.0）

每项隐藏检查都能从下发的 TASK.md 推出；题面不描述隐藏检查本身。

| TASK.md 条款 | 隐藏检查 |
| --- | --- |
| Publish 准入 | configuration-generation-rejects-old-plan、changed-document-version-rejects-late-plan、same-version-notification-requires-current-admission |
| 关闭与重开 | reopen-same-version-rejects-prior-lifecycle、closed-workspace-releases-retained-state |
| 增量编辑一致性 | incremental-text-matches-full-document |
| 通知与锁 | notification-runs-after-root-release |
