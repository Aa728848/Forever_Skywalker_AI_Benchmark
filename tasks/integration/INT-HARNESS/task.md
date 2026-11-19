# INT-HARNESS · 长会话续跑与重连一致性

题目版本：0.3.0；赛道：原仓库模块集成。

## 来源与边界

`starter/packages` 是 deepseek-harness 固定版本源码的模块子集，保留原始路径、接口、注释和许可证，不代表完整的原应用。依赖全部来自同一版本的真实 llm/assembler/message/brand/values/crypto 模块，无需 npm 安装。检查使用合成输入，不启动完整的 Web 服务。原始工作区只读。

## 故障现象

长会话的助手回复在客户端断线重连后出现重复或错位的文本；长历史会话重连时明显卡顿；偶尔有其它尝试（attempt）的帧混入当前回复，或在结束帧到达之前就提前结算。

## 可修改范围

可以修改 `starter/packages/api/session-controller/src/client/` 下的源文件，保留其公开接口。原 `AssistantStreamAccumulator`、`expandAssistantStream`、`BlockAssembler` 等其它模块及公开检查不得修改或替换。

## 行为契约

- 客户端流与原 `AssistantStreamAccumulator`、`expandAssistantStream`、`BlockAssembler` 联合运行。
- 重连时 `replace` 接收的 baseline 已经在持久边界通过校验，`nextIndex` 是其中有效前缀的长度。恢复只重建这 `nextIndex` 个成员（为 0 时不重建）；之后的稠密 chunk 从 `nextIndex` 接续。
- 恢复工作量取决于前缀而不是历史长度：只能读取/展开前缀内的成员，不能先展开整个历史再截取；零前缀不得读取任何记录载荷；前缀之外的 `texts`、`args`、`dt` 成员不得被访问。读取记录类型、数组长度和必要元数据是允许的。检查直接观察数组访问，而不是采信实现自报的计数。
- 前缀可以跨越 text、reasoning、tool-call 压缩块和原始 chunk，必须保留原时间戳、delta 边界、工具 ID 与可选的 name。恢复出的帧与原完整展开结果的同一前缀逐项相等。
- 后续 chunk 的索引出现缺口（包括重复索引或向前跳跃）时返回 rebaseline，不把错位内容作为正常帧发布，也不推进游标；之后正确的索引仍可接收。
- 结算只在匹配的 end 到达后一次性释放；未知 attempt 的帧与结束帧不得改变当前尝试。保留原有的 compact stream 校验、未知帧回退、放弃与重新 baseline 生命周期。
- `expandAssistantStream` 仍负责持久边界的完整合法性校验，不能删除或替换；不要求客户端再次扫描已经校验过、但不属于所选前缀的尾部。
- 规模：100000 个压缩增量下只重建前缀，组装出的文本与完整压缩回放一致。

## 运行公开检查

```text
node --test --test-isolation=process --test-reporter=tap "public-tests/**/*.test.mjs"
```

Node.js 24.14.1，仅用标准库。
