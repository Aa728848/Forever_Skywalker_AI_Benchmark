# FE-04 · 多工作区实时视图一致性与资源预算

题目版本：0.3.0；运行时：Node.js 24 原生 TypeScript 类型剥离。

## 场景

实时日志面板可以在多个工作区之间切换，每个工作区一条流式连接。用户报告：切换工作区后偶尔出现上一个工作区的行；断线重连后漏行或重复；长时间运行后页面越来越卡、内存持续上涨；连接回调里再次切换或关闭面板后，旧连接没有被释放。修复 `starter/` 中的实现。

## 固定接口

```ts
export interface Row { readonly id: string; readonly text: string }
export type StreamEvent =
  | { kind: 'snapshot'; sequence: number; rows: readonly Row[] }
  | { kind: 'append'; sequence: number; id: string; text: string }
  | { kind: 'error'; message: string };
export type Connect = (workspace: string, after: number, onEvent: (event: StreamEvent) => void) => () => void;
export interface Limits { readonly maxRows: number; readonly maxWorkspaces: number }
export interface Viewer {
  switchWorkspace(workspace: string): void;
  dispose(): void;
  stats(): { workspace: string | null; sequence: number; retainedRows: number; cachedWorkspaces: number };
}
export function mount(root: HTMLElement, connect: Connect, limits: Limits): Viewer;
```

## 行为契约

### 连接与序号

- 每次切换工作区或同工作区重连，都先释放旧连接，再按该工作区最后确认的序号接续；任何时刻只保留一个订阅。旧连接的迟到事件始终忽略。
- `snapshot` 的序号不得回退；行 ID 重复时抛 `RangeError` 且不改变状态。
- `append` 携带该行完整的新文本，只接受下一个序号；旧事件忽略；跳号时显示 `role=alert` 的 gap 提示，且不推进序号。
- `error` 事件可见，但保留已确认的内容。

### 渲染与资源

- 每行用 `article[data-row-id]` 安全地显示文本（不解释为 HTML）。每个工作区只保留最近 `maxRows` 行，同 ID 更新不移动位置。DOM 中只挂载当前工作区。
- 工作区缓存按最近访问淘汰，最多 `maxWorkspaces` 个；回到已被淘汰的工作区时从序号 0 开始。两个限制必须是正整数，否则 `mount` 抛 `RangeError` 且不产生 DOM 副作用。
- `dispose` 释放连接、DOM 与缓存，之后到达的事件无效；重复 `dispose` 不能再次释放。
- 规模：发送 100000 个增量后重连，必须从 100001 接续；DOM 行数不超过上限；在精确内存计数并强制 GC 的条件下，保留堆增长不超过 32 MiB。只保留窗口需要的行，不能用隐藏 DOM 或无限增长的历史数组绕过预算。

### 同步回调与重入

- `connect` 与它返回的取消函数都可能同步调用 `switchWorkspace` 或 `dispose`。最新一次调用代表最新意图，较早的调用在之后不得覆盖新的工作区、事件或取消句柄。
- 在调用旧取消函数之前，旧连接的事件就必须已经失效；取消函数执行期间同步发出的旧事件同样无效。
- `connect` 尚未返回时发生了切换或关闭，等它返回后仍须恰好一次释放这个已过期的连接。每次外层 `switchWorkspace` 返回后只保留最新的连接（`connect` 内部尚未返回期间的短暂交叠由上一条规则约束）。
- `connect` 同步抛错时，向调用者传播同一个错误，显示 `role=alert`，并保留该工作区已确认的行与序号；之后可以再次 `switchWorkspace` 重试。过期调用抛出的错误不得覆盖新工作区的错误提示。取消函数按约定不抛错。

## 限制

只修改 `starter/`，不得修改公开检查或固定接口，不引入第三方依赖。

## 运行公开检查

```text
node --test --test-isolation=none --test-reporter=tap "public-tests/**/*.test.ts"
```
