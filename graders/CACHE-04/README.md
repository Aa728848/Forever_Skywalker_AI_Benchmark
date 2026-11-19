# CACHE-04 受信资产

来源：dsh-trading/packages/client-ui-trading/test/ttl-cache.test.ts、dsh-llm-verifier/src/cache.test.ts。

公开检查覆盖主要契约，隐藏检查改变输入规模、边界与交错；不引入题面之外的要求。参考与替代实现使用不同的数据组织或控制流程。

使用 node scripts/task.ts verify CACHE-04 运行缺陷、参考补丁与替代实现的公开/隐藏六阶段检查。受信资产不向候选导出。

0.2.0 增加同一队列中的多键事务、refresh 与 snapshot，以及 AtomicFileStorage 的真实文件同步/替换和进程中断检查。新增来源机制见 source-evidence.json。运行 `pnpm task:mutants CACHE-04` 验证三个近似错误修复；未预声明的交叉检出仍保留，不能把超时或缺测算检出。

## 题面条款对照（0.5.0）

每项隐藏检查都能从下发的 TASK.md 推出；题面不描述隐藏检查本身。

| TASK.md 条款 | 隐藏检查 |
| --- | --- |
| 读取与持久格式 | boundary-corruption-vs-permission、resource-real-file-restart |
| 写入、批次与排队 | state-serial-writes、failed-batch-does-not-publish-partial-state、batch-validation-and-call-time-copy、refresh-and-snapshot-keep-queue-cut、refresh-error-preserves-memory-and-queue |
| 多实例与版本判定 | stale-instance-write-is-rejected、rejected-instance-resyncs-then-wins、versioned-path-keeps-domain-isolation |
| 崩溃恢复重放 | recovery-journal-replays-confirmed-entries |
| 按值索引 | index-stays-consistent-with-entries、index-reflects-removal-and-overwrite、index-never-diverges-after-rejected-write、index-survives-crash-recovery-replay |
| AtomicFileStorage | file-failure-preserves-confirmed-and-cleans、file-process-crash-boundaries |
