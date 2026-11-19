# LIFE-04 · 子进程故障、回收和验收重入隔离

- 运行时：TypeScript on Node.js 24。题目版本：0.4.0。

## 场景

开发环境用子进程执行一次验收，并把最近一次通过结论用作提交依据。线上观察到：两次验收同时运行、互相踩踏，结果串台；超时后子进程的后代仍然存活；切换到新快照后，旧快照的通过结论仍被当作依据；裁判执行时又触发了自身的验收；验收结束后宿主进程迟迟不能退出。

修复 `starter/src/acceptance.ts`（注入式子进程端口）与 `starter/src/process-acceptance.ts`（真实子进程），公开接口不变。

## AcceptanceRunner：公开接口（冻结）

```ts
export interface ChildHandle { readonly pid: number; kill(): void; onExit(listener: (code: number | null, signal: string | null) => void): void }
export interface ChildPort { spawn(): ChildHandle }
export type Fault = 'exited' | 'crashed' | 'killed';
export interface AcceptanceResult { readonly fault: Fault; readonly signal: string | null }
export class BusyError extends Error {}
export function classify(code: number | null, signal: string | null): Fault;
export class AcceptanceRunner {
  constructor(port: ChildPort);
  get busy(): boolean;
  get reaped(): readonly number[];
  accept(): Promise<AcceptanceResult>;
}
```

1. `accept()` 启动一个子进程，退出时按 `classify` 分类：带 signal 为 `killed`；否则 `code === 0` 为 `exited`，非零或 null 为 `crashed`。
2. 无论哪类结束，子进程都必须被回收并记入 `reaped`（pid 顺序与启动顺序一致）；故障与信号终止还要调用 `kill()`，正常退出不调用。`reaped` 返回副本。
3. 已有验收在途（`busy` 为 true）时再次调用 `accept()` 必须以 `BusyError` 拒绝，不得启动第二个子进程。
4. 验收完成后 `busy` 为 false，可以再次 `accept()`。信号信息原样保留在结果里。

## ProcessAcceptance：公开接口（冻结）

```ts
export interface ProcessCommand { readonly command: string; readonly args: readonly string[]; readonly cwd: string; readonly timeoutMs: number }
export interface ProcessResult { readonly snapshot: string; readonly fault: 'exited' | 'crashed' | 'killed' | 'timeout'; readonly exitCode: number | null; readonly signal: string | null; readonly pid: number }
export class ProcessAcceptance {
  constructor(command: ProcessCommand);
  get busy(): boolean;
  get latest(): ProcessResult | null;
  invalidate(snapshot: string): void;
  run(snapshot: string, context?: 'development' | 'judge'): Promise<ProcessResult | null>;
}
```

- `run` 启动真实命令，按退出码、信号与超时返回分类；超时预算必须是正安全整数。启动错误原样拒绝并解除 busy；任何结算都解除 busy。
- `judge` 上下文直接返回 `null`，不启动子进程，也不改变 busy、快照代际或 `latest`，即使此时有开发验收在途；这样裁判执行不会再次触发自身验收。已有在途进程时，`development` 调用以 `BusyError` 拒绝。
- 每次开始开发验收以及每次 `invalidate`，都切换快照代际并使 `latest` 失效（即使快照字符串相同）。只有对应当前快照与当前代际的结果才能写入 `latest`；旧结果仍返回给原调用者，但不能成为新快照的通过依据。
- 超时必须清理仍在运行的父进程及其后代。Linux 使用独立进程组，父进程异常退出后也要清理同组后代；Windows 本机验证活跃进程树的回收。
- 验收结算后不得留下仍在运行的子进程或计时器：一系列正常退出、崩溃、超时与启动失败结束之后，宿主进程能够自然退出。
- 检查真实启动 Node 父子进程，以进程存在性和退出码验收，不能只调用假的 `kill()` 记账。

## 限制

- 只修改 `starter/`；不得引入第三方依赖；`AcceptanceRunner` 继续通过注入的 `ChildPort` 工作，`ProcessAcceptance` 使用真实子进程；不得使用 `enum`、`namespace`、构造函数参数属性。

## 运行公开检查

```powershell
node --test --test-isolation=none --test-reporter=tap "public-tests/**/*.test.ts"
```
