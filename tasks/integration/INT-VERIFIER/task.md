# INT-VERIFIER · 自动验收证据时效与重入控制

原仓库集成题，题目版本 0.2.0，成绩单独报告。来源：dsh-llm-verifier 固定版本，MIT，许可证见 `LICENSE`。

## 来源与边界

本题保留真实的 `engine → core/cache`、`auto → router/session/core` 与 `replay → auto/core` 跨模块链。只有原 `caller.ts` 的外部模型/宿主传输边界由 `public-tests/transport.mjs` 替换：它提供确定性的响应、失败、屏障和用量。本题不验证真实模型 API 或订阅，不读取账户、密钥或原仓库配置，也不访问网络；原 caller/top-logprobs 源码留存只用于协议参考。

原仓库的回归测试源码完整保留在 `upstream-tests/`（`.txt` 文件），公开检查移植了本链路所需的原断言。这里的通过不代表原仓库的全部 Vitest/宿主套件都通过。

## 故障现象

- 自动验收门禁放行了不该放行的任务：验收之后又发生了编辑，或者部分验收条目缺失。
- 切换裁判模型或验收规则后，引擎仍然复用了旧的判决缓存。
- 多个引擎同时冷启动时，同一请求被重复发送给模型，费用也被重复记账。

## 可修改范围

可以修改 `starter/upstream/src/` 下的源文件。保留原仓库的公共导出、缓存文档格式与调用成本语义；不得删减调用链，也不得用另一个简化的评分器替代原模块。公开检查与 `upstream-tests/` 不得修改。

## 必须满足的跨模块行为

1. `analyzeAutoTask` 只接受这样的验收：属于当前 session，覆盖当前任务起点及全部已完成的重要工作，并且 criteria 完整且达标。验收之后的新编辑，以及**失败但已经写入的工作**，都使旧验收失效。
2. 已完成的 `verifier_current_session` 本身不算业务工具，也不构成需要递归验收的工作。完整的当前验收关闭门禁；缺项、解析失败、低分或来自其它 session 的结果都不能关闭门禁。
3. 真实 `VerifierEngine.compare` 构造的缓存身份必须覆盖模型、当前完整 prompt（包括候选快照、验收准则和规则上下文）、评分通道以及原有的版本信息。同一 key 可以复用；模型、规则或快照变化后必须重新调用传输。
4. 同一 topic 的多个 engine、不同的冷缓存实例共享 `SingleFlight` 时，同一请求只进行一次实际传输。重复加入者不重复记成本；失败的 flight 可以重试，不缓存被拒绝的 Promise。
5. 裁判响应不可解析时必须失败，已经返回的用量仍写入 `partialStats`，不得回落为默认通过，也不得伪造零调用。
6. `replay.sweepThresholds` 与实时门禁使用同一个每项验收阈值；缓存格式保持 `version:1`，真实磁盘文件的条目数不得超过配置的 `maxEntries`。

## 运行公开检查

Node 24.14.1，固定命令：

```text
node --experimental-transform-types --test --test-reporter=tap "public-tests/**/*.test.mjs"
```

原模块包含 TypeScript 参数属性，必须使用这里声明的原生 transform 模式；不得为了运行而把原模块改写成测试专用算法。不需要 npm 安装。
