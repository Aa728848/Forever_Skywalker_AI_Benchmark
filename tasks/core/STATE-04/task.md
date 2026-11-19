# STATE-04 · UI、服务、缓存的故障后一致性

- 运行时：TypeScript on Node.js 24。题目版本：0.3.0。

## 场景

一次提交要依次落到服务层、缓存层与界面层。线上反复出现三层长期不一致：界面显示了新值、缓存还是旧值、服务已经写入；服务进程在提交途中重启后，缓存与界面停在旧版本；重复或迟到的通知让界面回退；高并发提交时偶尔丢了事务。

`starter/src/consistency.ts`（同步三层协调）与 `starter/src/durable-coordinator.ts`（持久化服务与可重建投影）都需要修复，公开接口不变。

## 同步三层协调：公开接口（冻结）

```ts
export interface Layer { readonly name: string; apply(value: string): void; revert(value: string): void; has(value: string): boolean }
export interface Layers { readonly service: Layer; readonly cache: Layer; readonly ui: Layer }
export class CommitError extends Error { readonly layer: string }
export class Coordinator {
  constructor(layers: Layers);
  get applied(): readonly string[];
  commit(value: string): Promise<string>;
}
```

1. 提交按固定顺序 `service → cache → ui` 应用；成功时三层都包含该值，并记入 `applied`。
2. 任一层 `apply` 抛错时，以 `CommitError`（`layer` 为出错层名）拒绝；之后三层都不包含该值，`applied` 不变。撤销按与应用相反的顺序进行，只撤销本次提交已经应用成功的层，不得撤销未应用过的层。
3. 重复提交同一个值是幂等的：不重复 `apply`，也不影响其它值。失败之后可以再次提交。

## 持久化协调：公开接口（冻结）

```ts
export type CrashPoint = 'before-commit' | 'after-commit' | 'after-cache' | 'after-ui';
export interface View { readonly revision: number; readonly values: readonly string[] }
export interface Views { readonly service: View; readonly cache: View; readonly ui: View }
export class DurableConflictError extends Error {}
export class DurableCoordinator {
  constructor(directory: string, checkpoint?: (point: CrashPoint) => void);
  snapshot(): Views;
  recover(): Views;
  notify(revision: number): Views;
  commit(key: string, value: string): Promise<View>;
}
```

- 服务事务是持久事实，缓存和界面是可以重建的投影。每次成功提交使 revision 增加 1；相同键、相同值的重试不能新增事务，相同键、不同值抛 `DurableConflictError`。
- 键和值是任意字符串（可以包含换行、制表符、引号、反斜杠与非 ASCII 字符），按原字符串精确比较；跨进程重启后身份不变。
- 同一实例上并发调用 `commit`（不等待上一次完成就发起下一次）时，按调用顺序依次生效，不得丢失事务，冲突规则同样成立。
- `checkpoint` 在所示边界调用，可以抛异常或使真实子进程退出。`before-commit` 失败不能留下事务；`after-commit` 及之后的中断不能丢失已提交的事务。
- 新实例打开同一目录时，必须恢复最新的服务事实，并重建落后或丢失的缓存与界面投影，使三者的 revision 与 values 一致。
- `notify` 只接收 0 到当前服务 revision 之间的安全整数，非法版本抛 `RangeError`。重复或迟到的通知必须与最新服务状态收敛，不得重新执行事务或使界面回退。
- 幂等重试与重复通知不能让目录中的存储持续增长。
- 目录由调用方提供；存储格式由实现选择，同一时刻只有一个进程写入。验收包括真实文件与进程退出，不要求模拟断电或多主数据库。

## 限制

- 只修改 `starter/`；不得引入第三方依赖；不得使用真实计时器；不得使用 `enum`、`namespace`、构造函数参数属性。

## 运行公开检查

```powershell
node --test --test-isolation=none --test-reporter=tap "public-tests/**/*.test.ts"
```
