# Agent Note: DSH 原始预设选择与报告后清理

Status: implemented

## Problem

用户要求裁判思考等级通过 .env 配置；自动作答命令支持标准、PTC、极简、创造，并独立调整模型与思考等级；报告输出到指定位置后清理其它本次运行产物。

## Decision

裁判现有 BENCH_JUDGE_REASONING_EFFORT/THINKING 映射已满足，补充 dotenv 到两轮请求的回归和配置示例；本机 .env 只追加缺失字段，保留既有值和凭据。

DSH SDK 没有原生 agentPreset initialize 字段，使用公开 launch patches、Agent preset mount/composeFrom 以及首条消息前的 agent/created 接入原始预设。标准、PTC、极简、创造实际 ID 分别为 standard、ptc、minimal、cordis。保存请求预设、实际选择事件和源预设指纹；选择未证实不能当作完成，同一预设发生变更则停止比较。

DSH 0.1.7-rc.2 重构了预设机制，本项目按新布局适配：预设资产由 `packages/preset/agent-presets/presets/<id>/agent.cordis.yml` 改为 `packages/bundle/web-app/presets/<id>.patch.yml`，整份 YAML 作为**第二个 launch patch 层**交付（它含 `!!js` 标签，JSON 层无法承载），与 DSH 自己经 `dsh.bundle.patch` 装载的方式一致；注册表入口改为 `packages/preset/agent-preset-registry/lib/index.js`，其 Config 只剩 `default`（旧的 includeShippedRoot/includeUserRoot/roots 已删除）。两个新事实必须显式处理：预设声明行与 bridge 在同一批 insert 里**并发**激活，直接 mount 会随机拿到空列表，因此 bridge 轮询 `list()` 并先查声明是否 broken；「创造」预设依赖两个宿主行（`@deepseek-ai/dsh-tool-cordis/host` 与 subagent 模型选择设置），缺任一个启动即失败。评分会话（reviewOnly）同样改为声明一个只含评分 persona 的预设层，不再写 scratch 目录。`--check` 现在也校验预设挂载前置条件——此前它会在预设资产缺失时报「预检通过」，属假通过。预设资产**随 DSH 版本变化**（0.2.1-rc.2 改了 persona 的 `suffix`、ptc 增删的插件行与 plan-mode 提示词），本项目原样交付 DSH 自带文本，因此同一预设名跨 DSH 版本不是同一实验条件；源预设指纹会随之改变，`comparisonGroups` 报漂移、续跑拒绝混用，跨版本比较必须换新的 `--experiment-id`。

0.2.2-rc.1 的同步只改了两处代码，都是把「静默」换成「可诊断」：

- **迁移平面按结构解析**（`agentPlaneDisabledRows`）。旧写法用起点注释 `# ── the agent plane moves behind agent presets` 与终点注释 `# The preset roster.` 夹出平面；0.2.2-rc.1 把终点那句改名成 `# The preset selection registry …`，截断于是**静默失效**、平面一路延伸到文件末尾（当日恰好没有多收行，但任何在平面之后新增的 disabled 行都会被混进启动补丁）。现在按「顶层 `- id: X` 的下一行是不是 `disabled: true`」取行，起点注释仍要求存在：整段机制被移除时报错重同步，而不是启动一个工具全留在宿主平面的会话。指纹相应改为按行 id 计入而不是按注释原文——注释改写不影响会话内容，不该改变指纹。
- **提示词不得以 `/` 开头**。0.2.2 起 SDK 的 `run` 走 `session/query` 原生路由：文本先按命令名在当前 Agent 的命令表里解析，命中 `compact`/`permission`/`plan`/`goal` 就作为原生命令执行，提示词根本送不到模型。题库提示词一律是普通文本，命中即说明提示词被改坏；静默当命令执行等于静默误判，因此在创建运行时之前直接拒绝，不改写提示词原文。

同版本内保持不变的耦合点：注册表 Config 仍只有 `default`/`selectedDefault`，`list()/mount()/composeFrom/composedPreset` 与 `broken` 诊断形状不变；`sdk-jsonrpc-server` 行的 `maxTokensAsSuccess`、`session-persistence-jsonl`/`storage-json` 的 `root`、`attachment-local` 的 `dshHome` 覆盖都仍然有效；`SUPPORTED_THINKING_FORMATS`（11 项）、`THINKING_LEVELS`（7 项）、`MODALITIES`（text/image）与镜像枚举一致。SDK 新增的 `approvalRequests`/`onUserQuestion` 默认关闭（运行时侧默认 `approvalRequests = false`，仍走原生 in-process 应答器），本项目不采用即无行为变化。

0.2.3-alpha.2 复核同样无需代码改动：`agentPlaneDisabledRows` 对 rc.3/alpha.2 两版平面文本实测解析出**逐 id 相同**的 22 行（平面新增的 `tool-session-control` 等行落在平面范围之外）；注册表 Config 仍只有 `default`/`selectedDefault`（`display.ts`/`types.ts` 内部调整），`list()/mount()/composeFrom/composedPreset` 与 `broken` 形状不变；`settings` 包路径与具名导出不变；`llm`/`llm-pi-ai` 内部把 `api-key.ts` 与部分 content 逻辑移入 `request-images.ts`/`message.ts`，适配器仍是具名导出、入口路径不变；`@deepseek-ai/dsh-tool-subagent/model-selection-settings` 与 `@deepseek-ai/dsh-tool-cordis/host` 两个子路径仍在各自 `exports` 中；`cordis-host-runner` 未改名；CLI `bin.js` 入口不变。四份预设 YAML 内容又变了（standard 增 `tool-cordis`、ptc 把 `tool-plugin-manager` 的 `disabled: true` 换成 `!!js "!ctx.get('profileContext')"` 并给 `skill-filesystem` 加 `customSkillDirs`、cordis 的 `tool-skill` 加 `excludedSkills: [official-plugins, personalized-pages]`），指纹随之变化，跨版本比较仍必须换新的 `--experiment-id`。

0.2.3-alpha.3 同步改了三处代码，都是版本演进删改本项目直接依赖的入口：

- **`@deepseek-ai/dsh-tool-cordis/host` 子路径被删除**：五个 Host inspect provider 移进 `cordis-host-runner`，后者挂载时自行注册进检查注册表（web-app 与 sdk-app 的 bundle 都删掉了 `cordis-inspect-providers` 行）。启动补丁里那一行与 `pnpm dsh:doctor` 的对应探针一并移除，`cordis-host-runner` 行保留。
- **pi-ai 供应商改为按路由的 provider 行**：新增 `@deepseek-ai/dsh-llm-pi-ai/provider` 子路径与 `ctx.piAiProviders` 服务（`src/registry.ts`，按「声明在适配器行之后者生效」叠加路由）。适配器把该服务提供出去，cordis 对同名服务第二次 `provide` 抛 `service "piAiProviders" has been registered at …`，因此「再挂一条 `llm-pi-ai` 适配器行承载项目档案」不再是可行做法：项目档案改按每条路由一行 provider 行注入（`providerPatchRows`），适配器行保留自己的 `providers` 字典，`pnpm dsh:doctor` 增补该子路径探针。
- **注册表与 SDK 的可选化**：注册表 Config 的 `default` 从必填改为可选，缺省时 `resolve/mount` 报 `agent-preset/no-default`（本项目始终显式传 `default`，无行为变化）；SDK server 新增 `startupWaitMs`（默认 0，用于等 MCP 首次连接），`maxTokensAsSuccess` 未变。base bundle 把 `tool-executor-native/ptc` 改名 `tool-registry-native/ptc`、`tool-fs` 去掉 `applyPatch: false`，sdk-app 新增 `mcp-manager` 行，均不在本项目消费面上。

0.2.3-alpha.4 复核同样无需改代码：base bundle 把 `session` 行换成 `@deepseek-ai/dsh-session-store` 并新增 `session-data-persisted`，sdk-app/web-app 增 `typert-loader`/UI 行，均不在本项目导入面；四份预设 YAML 未变，`agentPlaneDisabledRows` 仍解析出 22 行；注册表、persona、settings 源码面、`@deepseek-ai/dsh-llm-pi-ai/provider` 子路径与 CLI 入口未漂移；镜像枚举与新版一致。真实 `runDsh` 四预设 `observedPresets` 全等于请求值；探针到达 WorkBuddy 后被 401 拒绝，因此只证明预设挂载，不证明模型可用。

0.3.0-rc.2 同步改了一处作答确认逻辑：SDK server 在创建会话时自行按注册表默认预设挂载，并把 `agentPreset` 写进 session header；它不再写 `agent-preset/selected` 事件。项目原先只在 header 为空时由桥接追加该事件，因此实测得到 `observedPresets: []` 与 `finishReason: preset-not-confirmed`。现在桥接在 `agent/created` 校验 header（存在时必须等于挂载预设）后**总是**追加该事件；`runDsh` 的确认规则不变。同一版本 web-app bundle 新增 `chat` 预设（order 2，不是基准预设）；页面预设目录只展示基准四种的处理见[启动向导的本地DSH模型目录读取](2026-09-14-dsh-local-model-catalog.md)。其余同版本核对无需项目改动：注册表新增 `agentPresetSelectable` 投影、`agent/status` 时补记选择（仅当日志未记）与 `remoteComposedPreset`，Config 仍只有 `default`/`selectedDefault`，`list()/mount()/composeFrom/composedPreset` 形状不变；SDK server 移除 `workingDirectory` 注入，base bundle 新增 `working-directory-context`、移除 `agent-loop` 的 `agents: []`；pi-ai 1.10.0 新增两个 compat 字段与 `google-ai-ultra` 目录项，镜像枚举仍为 11/7/2；`tool-subagent` 的 `environment→host`、`prepareContinuable→continuable` 不在项目消费面。standard 预设文本未变，ptc/minimal/cordis 因 order 递增使指纹改变。

0.4.0-alpha.1 同步有两处 DSH 接口适配，并接入用户指定的订阅插件预设。桥接监听器从 `ctx.on(..., true)` 改为 `ctx.on(..., { prepend: true })`：0.4.0 的 Cordis 不再把布尔值当 `prepend`。`providerProfileApis` 对齐运行中构建的 `supportedProtocols()`，补上 `google-generative-ai`；其余镜像 `SUPPORTED_THINKING_FORMATS`（11）、`THINKING_LEVELS`（7）、`MODALITIES` 逐项一致。SDK server 只改内部类型，注册表只新增 `remoteLabel` 元数据接口，`list()/mount()/composeFrom/composedPreset` 与启动配置接口保持；项目未消费的辅助模型、工作区环境和 `agent/request-finish` 迁移不适用。来自订阅插件的预设使用独立运行期路径：`dshPresetLabels` 增列 dispatch/reverse/direct/swarm，`isShippedDshPreset` 决定是否读取 DSH 随包 YAML；内置预设仍原样交付该层，运行期预设则由 profile 已安装的 `@eddyskywalker/dsh-chatgpt-subscription` 注册，桥接等待声明并挂载。运行期指纹取自插件 package.json、该预设的 `preset.yml` 与 `agent.cordis.yml`、运行入口以及实际让出的迁移平面行；插件缺失在创建运行时前拒绝。预设目录只在给出 `dshHome`/`profile` 时读取插件随包元数据并标为 `plugin`，不把静态枚举说成已验证运行期注册；API 与比较校验允许清单随 `dshPresetLabels` 扩展到这四种，仍然隐藏 `chat`。DSH 0.4 预设移除 workflow 行、展平子代理组、增加 `progress-updates`，并删除两条迁移平面 disabled 行；项目原样跟随这些 YAML，旧报告指纹因此变化，继续用新实验标识。

0.2.2-rc.3 逐项复核仍成立，无需代码改动：迁移平面用同一 `agentPlaneDisabledRows` 对 rc.1/rc.3 两版文本实测解析出完全相同的 22 行（平面文件的变更全在 web 面行与注释）；注册表仅 `session.ts` 注释变化，事件形状与 Config 不变；persona、settings 与枚举所在的 `llm-pi-ai/catalog.ts` 零源码变化；两个适配器保持具名导出；SDK server 的 subagent 归属/恢复语义变化（`parentSessionId` 取自事件、`waitForTreeWork`、拒绝直接恢复 subagent 会话）不在本项目消费面上；CLI `bin.js` 入口不变；vendored cordis 核心无代码变更。

新增预设、单个思考等级与报告输出选项，保留既有 --modes 多思考等级接口。预设和思考等级形成独立组合，固定一个模型，保持各组合分别计分。每个实验使用独占临时根和 RunStore，DSH 会话/存储/附件/新预设输出重定向本次 scratch。最终作答、评分、裁判及分级证据打包 gzip JSON，逐文件和压缩文件回读校验，报告保存成功后才删除临时根。

DSH 适配器从 `assistant/message` 的 `reasoning` 内容块汇总每次作答的 `DshRunResult.reasoning`：`characters`（Unicode 码点数）、`blocks`、`messages` 与 `longestBlock`。这组字段只读，进入 `experiment.json` 的 `rows[].solver.reasoning` 供报告核对，不参与评分；字符数不是 token，`usage` 仍保持 `null`。官方 Markdown 报告按 `settings.concurrency` 写明“串行”或“并发 N 路执行”，不把并发实验误写成串行。

## Alternatives considered

把工具模式标签改名不能产生四种真实预设；向 SDK 发不支持的初始化字段也无效，因此使用源码明确支持的 preset 作用域组合。删除共享 RunStore 会留下悬空索引，清扫共享 DSH home 会影响原配置和历史会话，因此仅清理带所有权标记的独占临时根。压缩 JSON 使用 Node 内置 zlib，不增加打包依赖。

## Consequences

正常结束（含已回收的失败/取消作答）只留下 report.md、experiment.json、evidence.json.gz。完整压缩证据可独立复核，比较不再写入默认 Web 的历史运行列表。回收未确认、写入/复制/校验失败或异常目录链接保留现场并明确报告，不能冒报清理完成。

原 DSH home 仍提供配置与认证，DSH 可能维护 profile 或迁移旧凭据，原配置不作为临时数据删除。SDK 回收只证明拥有的运行时退出，不证明所有脱离工具进程均退出。未调用真实作答模型或裁判，发布校准继续待定。

## Verification

- 裁判 providers.test.ts 42/42：dotenv 参数 high/max/disabled 正确进入两轮请求并区分指纹，无效组合拒绝。
- DSH adapter 13/13：原始预设资产、实际事件、初始化参数、取消/超时/回收与路径归属。
- 真实 DSH SDK 对 127.0.0.1 假 SSE：四预设各1次均 completed，工具数量为26/1/1/33，实际发送 deepseek-v4-flash、reasoning_effort=high、thinking.enabled；临时 home/workspace/runtime、HTTP 服务及 SDK 运行时全部关闭清理。验收代码通过 stdin 执行，没有遗留脚本或外部模型调用。
- 归档/清理与编排首轮定向8/8：含 Windows junction 拒绝、错误所有权、证据独立回读、输出失败保留、失败代码归档和最后评分阶段取消。
- 最终 `pnpm check` 通过：15个测试文件198项测试、类型检查、55题目录一致性、Web生产构建；包含同一思考等级下不同预设独立评分与预设指纹漂移回归。
- 0.2.2-rc.1 同步：`packages/evaluation/src/dsh.test.ts` 28 项通过，含两条新回归——迁移平面在终点注释改名后不再延伸到文件末尾、以 `/` 开头的提示词在创建运行时之前被拒（假 factory 未被调用）。
- 0.2.2-rc.1 实测挂载：真实 `runDsh` 逐个挂载 standard/ptc/minimal/cordis 与 reviewOnly 评分路径，五次均 `observedPresets` 等于请求值。探针故意使用不存在的模型，失败发生在预设挂载之后、首个模型请求之前，因此**模型调用为 0**，`finishReason: error` 是预期的探针结果。
- 0.2.2-rc.3 实测挂载：同样五条路径全部 `observedPresets` 等于请求值（模型调用 0）；`pnpm dsh:compare --check` 通过（含固定镜像核对与预设挂载前置条件）；目录发现实测读到 14 个供应商与 4 个 bundle 预设。
- 0.2.3-alpha.3 实测挂载：standard/ptc/minimal/cordis 四条路径在**项目供应商档案非空**的条件下全部 `observedPresets` 等于请求值（模型调用 0）。同一条探针在修复前于 `session/query` 报 `no adapter registered for provider "fsa-probe"`，修复后报 `pi-ai provider "fsa-probe" has no configured model`——证明项目路由确由 provider 行注册，而不是「能启动就算过」。探针要求 `reasoningEffort: default`：对不存在的模型名传 `high` 会在更早的校验处被拒（`does not support reasoning effort`），拿不到 `observedPresets`。
- 0.2.3-alpha.2 实测挂载：standard/ptc/minimal/cordis 四条路径全部 `observedPresets` 等于请求值、`dshVersion` 为 `0.2.3-alpha.2`（模型调用 0；探针用真实供应商配不存在的**模型**名，失败落在挂载之后、首个模型请求之前。用不存在的供应商名会在 `session/query` 阶段就被 `no adapter registered` 挡掉，拿不到 `observedPresets`，不能用来判断挂载）；`pnpm dsh:compare --check` 通过；完整 `pnpm check` 通过（290 项 vitest 22 文件、类型检查、55 题目录一致性、Web 生产构建）。
- Windows CLI 首次预检发现 pnpm 的 PowerShell shim 将逗号列表转为空格，已针对性修复列表解析。四预设统一 High、中文“创造”与多题/多思考列表两种命令预检均通过，预检临时目录已自动清理，模型调用0。
- 2026-12-07 思考统计回归：`packages/evaluation/src/dsh.test.ts` 27 项、`packages/evaluation/src/dsh-comparison.test.ts` 15 项、`apps/api/src/reports.test.ts` 通过，`pnpm typecheck` 通过；真实 qianwen 1017 冒烟与两轮极难题实验均把 `solver.reasoning` 写入 `experiment.json`。
- 2026-12-25 DSH 0.4.0-alpha.1：`pnpm check` 通过（22 文件 294 项），`pnpm test:e2e` 14/14；真实 `runDsh` + 本地假 SSE 对内置四种与订阅插件 dispatch/reverse/direct/swarm 全部 `completed` 且 `observedPresets` 确认为请求值，无外部模型调用。CLI `--check` 通过八个预设（四个内置资产 + 四个运行期声明）；真实验证不宣称模型路由可用，也未跑正式成绩。
