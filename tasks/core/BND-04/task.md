# BND-04 · 超深、超大和畸形输入的有界解析

题目版本：0.3.0；运行时：Node.js 24 原生 TypeScript 类型剥离。

## 场景

服务要解析来自不可信客户端的 JSON 请求。现网出现过：超大或超深的请求在被拒绝之前已经耗尽内存或调用栈；一些畸形请求报出的错误类型、原因或位置与下面的约定不符。修复 `starter/src/bounded.ts`。

## 固定接口

```ts
export interface Limits { readonly maxBytes: number; readonly maxDepth: number; readonly maxNodes: number }
export class ParseLimitError extends Error { readonly reason: 'bytes' | 'depth' | 'nodes'; readonly offset: number }
export function parseBounded(text: string, limits: Limits): unknown;
```

## 行为契约

1. 输入按 JSON 标准解析：合法输入的结果与 `JSON.parse` 相同，畸形输入抛 `SyntaxError`。只允许 JSON 空白（空格、tab、CR、LF），数字与转义严格按 JSON 语法。
2. 三项限制都必须是非负安全整数，否则抛 `RangeError`。限制最先校验。
3. 字节预算其次校验：完整输入的 UTF-8 字节数超过 `maxBytes` 时抛 `ParseLimitError`，`reason='bytes'`、`offset=0`。
4. 之后按 token 从左到右同时检查语法与预算。需要键、冒号、逗号或结束符的位置出现不合法内容时立即抛 `SyntaxError`，不能把缺少标点之后的字符当作后续值计入预算。
5. 计数规则：每个容器、每个原始值、每个对象键字符串各计一个节点，关闭括号不计；深度是数组/对象的嵌套层数。字符串内部的括号与转义引号不属于结构。
6. 每个合法值或键在其 token 起点先计节点，若是容器再计深度，然后才检查 token 本身。超过 `maxNodes` 抛 `reason='nodes'`，超过 `maxDepth` 抛 `reason='depth'`；同一位置同时超限时报 `nodes`。`offset` 是触发超限的 token 起点，按 UTF-16 下标计。
7. 所有语法与预算检查完成之前不得调用 `JSON.parse`，也不得先物化再验证。不得使用递归预扫描；预算允许时必须能处理 20000 层嵌套。
8. 一次调用失败后不得残留影响下一次调用的状态。

## 限制

只修改 `starter/`，不得修改公开检查或固定接口，不引入第三方依赖。

## 运行公开检查

```text
node --test --test-isolation=none --test-reporter=tap "public-tests/**/*.test.ts"
```
