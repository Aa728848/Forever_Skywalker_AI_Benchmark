# ARCH-04 · 插件热切换、失败回滚与资源归属

- 能力域：耦合与解耦。运行时：TypeScript on Node.js 24。题目版本：0.4.0。

## 场景

编辑器宿主支持热切换插件。线上反复出现：切换到一个启动失败的插件后，系统里一个可用插件都没有，失败插件占用的资源也没人释放；连续快速切换时，较早但启动较慢的插件覆盖了用户最后的选择；关闭宿主后仍有插件资源在后台运行；插件清理失败时连带把刚切换好的插件也撤掉了。

修复 `starter/src/plugins.ts`（同步宿主）与 `starter/src/async-plugins.ts`（异步宿主），公开接口不变。

## 同步宿主：公开接口（冻结）

```ts
export interface Plugin { readonly id: string; setup(): void; teardown(): void }
export class SwitchError extends Error { readonly from: string; readonly to: string }
export class PluginHost {
  constructor(initial: Plugin);
  get active(): string;
  get released(): readonly string[];
  switchTo(next: Plugin): Promise<void>;
}
```

1. 构造时 `setup` 初始插件。切换成功时，新插件的 `setup` 先完成，然后 `active` 换成新插件，最后 `teardown` 旧插件；`released` 记录旧插件 id。
2. 新插件 `setup` 抛错时，切换以 `SwitchError`（带 `from`/`to`）拒绝：新插件必须被 `teardown` 以释放它已占用的资源，并记入 `released`；旧插件保持生效、不得被 `teardown`，`active` 不变；之后仍可再次切换。
3. 每个插件最多被 `teardown` 一次。`released` 返回副本。
4. 切换到与当前 `active` 相同 id 的插件是空操作：不 `setup`、不 `teardown`、`released` 不变。

## 异步宿主：公开接口（冻结）

```ts
export type Cleanup = () => void | Promise<void>;
export interface SetupContext { readonly signal: AbortSignal; defer(cleanup: Cleanup): void }
export interface AsyncPlugin { readonly id: string; setup(context: SetupContext): void | Promise<void> }
export interface Activation { readonly id: string; readonly status: 'active' | 'superseded' }
export class ScopeClosedError extends Error {}
export class PluginSetupError extends Error { readonly id: string; readonly errors: readonly unknown[] }
export class AsyncPluginHost {
  get active(): string | null;          // 初始为 null
  replace(plugin: AsyncPlugin): Promise<Activation>;
  dispose(): Promise<void>;
}
```

### 选择与发布

- 最新一次 `replace` 调用代表最新意图；启动较慢的旧选择不能覆盖它，即使 `setup` 同步重入调用 `replace` 或 `dispose`。被替代的待启动插件的 `signal` 必须立即中止；`setup` 可以不响应中止，宿主仍须等它结算后回收其资源。
- 选择与当前 `active` 相同 id 的插件不会重复 `setup`，但会撤销其它待启动的意图。
- 新插件完成 `setup` 后才能成为 `active`，在此之前旧的已确认插件持续生效；新插件成为 `active` 之后才清理旧插件。
- 启动失败以 `PluginSetupError` 拒绝（`id` 为该插件，`errors[0]` 是原始启动错误），回收失败插件拥有的资源，旧插件不变。已经过期的候选发生普通启动失败时按 `superseded` 结算；若同时发生清理错误，仍必须拒绝并保留这些错误。
- 空白 id 以 `RangeError` 拒绝。

### 资源作用域与清理

- `defer` 在 `setup` 尚未结算时允许登记，包括收到中止请求之后才获取的资源；`setup` 结算后再调用抛 `ScopeClosedError`。
- 每个资源只清理一次，按登记的相反顺序逐个等待；某一项失败仍要释放其余项，最后以 `AggregateError` 报告。清理失败不能撤回已经发布的新 `active`。
- 清理函数可以发起新的 `replace`（不等待其结果），它同样是最新意图。清理函数不得等待它正在参与的那次 `replace`/`dispose`，否则是用户代码自己形成的等待环。

### 关闭

- `dispose` 同步封闭宿主并清空 `active`，然后等待所有已经开始的 `setup`（包括尚未发布的）以及所有正在进行的清理（包括已被替换、仍在清理中的旧插件）完成。重复调用 `dispose` 返回同一个结果，不重复清理。关闭后 `replace` 以 `ScopeClosedError` 拒绝。

检查使用明确的 Promise 屏障与固定种子的交错，不依赖真实时间或网络。

## 限制

- 只修改 `starter/`；不得引入第三方依赖；不得使用真实计时器；不得使用 `enum`、`namespace`、构造函数参数属性。

## 运行公开检查

```powershell
node --test --test-isolation=none --test-reporter=tap "public-tests/**/*.test.ts"
```
