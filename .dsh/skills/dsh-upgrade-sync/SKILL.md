---
name: dsh-upgrade-sync
description: Use when DSH (DeepSeek Harness) or one of its plugins, especially the subscription-channel plugin, has been upgraded, reinstalled, or otherwise changed, and this benchmark project's coupling to it may have drifted. Covers running the read-only doctor, interpreting each finding, and repairing the known coupling points.
---

# DSH 与插件升级后的同步

本项目把 DSH 当外部依赖：它在 `packages/` 下的资产路径、包名、导出形状和 profile 组成都被直接读取或装载。DSH 升级过三处，每次症状都是**探测静默变空**或**真实作答直接失败**，而不是清晰报错。

## 第一步：先跑体检，不要先读代码

```powershell
pnpm dsh:doctor
```

只读本地文件与已安装包，不联网、不调用模型、不写配置；**始终以 0 退出**（它是报告，不是判据）。对其它 profile 体检：

```powershell
$env:BENCH_DSH_PROFILE='web'; pnpm dsh:doctor
```

**为什么要先跑它**：这个项目的历史教训是「用读代码代替跑代码」会得出似是而非的结论。doctor 把九条资产路径与包解析逐个探活，比人眼快且不会漏。

## 第二步：按 FAIL 行定位

| 输出行 | 含义 | 处理 |
| --- | --- | --- |
| `FAIL 资产 <名称>` | 本项目运行期直接读取的路径不存在：DSH 改名或移动了它 | 在 `packages/evaluation/src/dsh.ts`（`preparePreset` 读预设与迁移平面）或 `packages/evaluation/src/dsh-catalog.ts`（模块表 `modules`）里改到新路径；两处都有越界校验，别绕过 |
| `FAIL 解析 <包名>` | 该包不能从当前 profile 解析 | 多半是包被改名或拆分。查 DSH 的 `packages/` 下新名字，并确认它是否已改成**具名导出**（`apply`/`inject`）而非默认导出插件 |
| `FAIL 本 profile 可注册预设` | 该 profile 的 bundles 不含 `web-app`，插件声明的预设会静默降级 | **多数情况不用管**：自动作答（sdk）不需要插件预设。只有确实要用时才改 profile（注意 web profile 会绑 3080 端口并与 DSH 网页冲突） |
| `FAIL 固定镜像记录` | `data/container/runtime.json` 丢失（该目录被 git 忽略） | 镜像通常还在：`docker images` 找到它，按 `docs/container-setup.md` 记的 image ID 恢复记录，**不必** `pnpm container:build` |
| `FAIL DSH 安装` | `BENCH_DSH_ROOT` 指错 | 检查项目 `.env` 的 `BENCH_DSH_ROOT` |

## 第三步：修完必须实测，不能只看代码

改完跑这两条，它们覆盖本轮踩过的全部坑：

```powershell
pnpm check                                                    # 类型 + 目录 + 测试 + 构建
pnpm dsh:compare --check --provider <供应商> --model <模型> --preset standard --reasoning high --tasks FE-04
```

`--check` 现在会校验预设挂载前置条件（曾经会在资产缺失时报「预检通过」的假通过），但仍**不启动会话、不调用模型**。要确认预设真能挂载，用真实 `runDsh` 跑一次并看 `observedPresets` 是否等于请求值——**必须是实测，不能推断**。

探针的供应商名必须是本机**真实存在**的：写成不存在的供应商会在 `session/query` 阶段就被 `no adapter registered for provider` 挡掉，`observedPresets` 根本拿不到，探针等于没测挂载。有效写法是真实供应商 + 一个**不存在的模型名** + `reasoningEffort: default`，并以 `observedPresets` 等于请求值作为挂载判据。但这**不保证**失败停在首个模型请求之前：0.2.3-alpha.4 的 WorkBuddy 路由对不存在的模型仍向供应商发出了请求并返回 401，因此不得据此宣称「模型调用 0」，也不得据此判断路线或模型可用。执行这类探针前要确认允许出网，报告里把「请求已到达供应商但被拒」与「模型成功回复」分开；不要为了避开出网而改用不存在的供应商名，那样拿不到 `observedPresets`。

## 已知的八个耦合点（历史踩坑，改这里最可能出错）

1. **预设资产**：`packages/preset/agent-presets/**` 已删除。现为 `packages/bundle/web-app/presets/<id>.patch.yml`，整份 YAML 作为**第二个 launch patch 层**交付（含 `!!js` 标签，JSON 层载不动）。
2. **预设注册表**：入口是 `packages/preset/agent-preset-registry/lib/index.js`；其 Config **只剩 `default`/`selectedDefault`**。声明行与 bridge **并发激活**，直接 `mount` 会随机拿到空列表——必须轮询 `list()` 并先查 broken。0.3.0 起 SDK server 在创建会话时自己按注册表默认预设挂载并把 `agentPreset` 写进 session header，不再写 `agent-preset/selected` 事件；项目桥接仍必须在 `agent/created` 核对 header 后**总是**追加该事件，`runDsh` 只凭它确认预设——少写就是 `preset-not-confirmed`。
3. **settings**：`settings-file` 已改名 `packages/settings/settings`，且**不再导出 `FileSettingsProvider`**。目录查询**不装载它**（适配器不需要它即可注册路由）。订阅渠道插件声明注入 `settings`，必须提供同形状接缝但**刻意不带 `register`**——带 `register` 会让插件改用空的进程内作用域，读不到已勾选模型。
4. **适配器**：改为**具名导出**模块（按模块命名空间交给 cordis），DeepSeek 入口移到 `llm-deepseek-api-key`。模型清单来自 `$DSH_HOME/storages/<provider>-models.json`，查询要把这些文件复制进临时 home（**凭据一律不复制**）。
5. **迁移平面的边界按结构取，不按注释**：`preparePreset` 从 `packages/bundle/web-app/cordis.patch.yml` 取「被 web 面禁用的宿主行」，好让预设接管工具平面。0.2.2-rc.1 把原本用来截断的终点注释 `# The preset roster.` 改名成 `# The preset selection registry …`，基于注释的 `split()` 于是**静默**把平面延伸到文件末尾。现在用 `agentPlaneDisabledRows()` 按「顶层 `- id: X` 的下一行是不是 `disabled: true`」取行，起点注释仍必须存在（缺失即报错重同步）。`pnpm dsh:doctor` 的「迁移平面解析」行会打印行数，数量突变就是这里漂了。
6. **pi-ai 供应商用 provider 行，不用第二个适配器**：0.2.3-alpha.3 新增 `@deepseek-ai/dsh-llm-pi-ai/provider` 子路径与 `ctx.piAiProviders` 服务。适配器注册该服务，cordis 对同名服务的第二次 `provide` 直接抛 `service "piAiProviders" has been registered at …`——再挂一条 `llm-pi-ai` 行会让整条项目路由静默消失（表现是 `session/query` 报 `no adapter registered for provider`）。项目档案按每条路由一行 provider 行注入（`providerPatchRows`，id `fsa-pi-ai-provider-<路由>`）。
7. **提示词不能以 `/` 开头**：0.2.2 起 SDK 的 `run` 走 `session/query` 原生路由，文本按命令名解析，命中 `compact`/`permission`/`plan`/`goal` 就执行命令而不是送模型。`runDsh` 在启动运行时之前拒绝这种提示词；改题库提示词时不要用 `/` 开头，也不要用「改写提示词」的方式绕开（那会改变实验条件）。
8. **DSH 新增的预设不属于基准**：0.3.0 起 web-app bundle 多声明了 `chat`（order 2）。`discoverDshPresets` 照实枚举它，但 `/api/config/models` 只返回 `dshPresetLabels` 的 standard/ptc/minimal/cordis，并在 warning 列出隐藏项，避免页面提供 `validateComparison` 会拒绝的选项。DSH 再增减预设时同步检查这里与 `validateComparison`；把新预设变成可发起的基准条件属于实验设计变更，不要顺手做。

## 关于插件预设（订阅插件的 `dispatch`）

它通过**运行期注册**进入活动注册表，**不写任何 DSH 读取的文件**，所以预设枚举看不到它，也不应假装看到。要判断它在某 profile 是否生效，看该 profile 的 bundles 是否含 `@deepseek-ai/dsh-web-app`。

**重装插件改变不了结果**：包在 sdk 下可以解析（由 `profiles/node_modules` 指向 DSH checkout 的 junction 提供）；缺的是**注册表服务**。`~/.dsh/.agent-presets/` 里的残留是更早降级留下的，DSH 0.1.7 起已不读该目录（可用其自带 `editing-cordis-compositions` 技能核对）。

## 排查纪律

- **探针必须镜像真实布局**：临时 home 若不含 `profiles/node_modules` 的 junction，包解析会因生产环境不存在的理由失败，对比结论就是假的。
- **探针必须能退出**：插件会持有句柄，脚本末尾要 `process.exit(0)`，否则前台等待超时、输出永远看不到。
- 失败原因**只回传结构性事实**（缺失路径、无法解析的模块、装载失败的插件），不转发异常原文——插件异常可能带凭据或本机路径。
- 未确认的执行一律报「未知」，不谎报成功或失败。