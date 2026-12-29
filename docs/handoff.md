# 开发交接与执行手册

## 2026-12-27 DSH 同模型专项优化 A/B

`pnpm dsh:ab` 复用 SDK 作答和评分链路，支持跨模型并发、整题不限时和 Qoder 预算核验。每个模型内部串行，两组均禁用顾问。操作与预算见[启动说明](../README.md#同一-dsh-下的专项优化-ab)，决策及验证见[单命令模式对比](notes/implemented/feature/2026-09-14-dsh-mode-comparison.md)。

专项报告分开显示初次校验、最终评分、推理开销与漏答，不把诊断当作成绩。长推理预检命令见上述启动说明；High 和 Max 分批，均不自动调高预算。

DSH 0.4.0-rc.1 的 Qoder 试跑已停止，未完成完整对照，不据此判断优化收益。题库正式校准状态不变。再次启动前须预检并核对供应商、窗口和额度。

## 2026-12-25 DSH 0.4.0-alpha.1 同步与订阅插件预设接入

项目记录从 DSH 0.3.0-rc.2 同步到本机 `BENCH_DSH_ROOT` 的 **0.4.0-alpha.1**（本机 checkout 的 `origin/master` 与该版本 tag；npm `latest` 标签仍是较旧的 0.3.0-rc.4，本次以已安装源码 alpha 版为准，没有降级）。本轮有代码改动。

**体检与迁移核对**：`pnpm dsh:doctor` 的资产/包解析仍全部通过，唯一条目仍是 `sdk` profile 不含 web-app bundle 的预期提示；迁移平面为 20 行顶层 disabled（移除了 `workflow-ptc`、`tool-workflow` 两行）。核对了 rc2、rc3、rc4、0.4.0-alpha.1 的升级说明；项目不监听 `agent/request-error`、不使用旧 `session/page`、不再导入 `agent-tool-presentation`、不直接调用 Agent 工厂，因此这些迁移不适用。

**改动（[DSH 原始预设选择与报告后清理](notes/implemented/feature/2026-09-14-dsh-presets-and-report-cleanup.md) 已更新，预设目录规则见[本地 DSH 模型目录读取](notes/implemented/feature/2026-09-14-dsh-local-model-catalog.md)）**：

- `packages/evaluation/src/dsh.ts` 的预设桥接把 `ctx.on(..., true)` 改为 `ctx.on(..., { prepend: true })`；0.4.0 的 Cordis 不再把布尔值当 `prepend`。项目接受的供应商协议表补上 DSH 当前 `supportedProtocols` 的 `google-generative-ai`。
- 预设标签表在标准/PTC/极简/创造之外纳入 `dispatch`、`reverse`、`direct`、`swarm`，并用 `isShippedDshPreset` 区分内置与运行期实现。内置四种仍直接把 DSH 随包 YAML 作为 launch patch 层；订阅插件四种不追加不存在的 web-app YAML，由 profile 内已安装的 `@eddyskywalker/dsh-chatgpt-subscription` 在 DSH 启动时注册后，经同一桥接 `agentPresets.mount`。运行期预设指纹包含插件 package.json、两份预设声明/组成文件、运行入口与迁移平面行；插件未安装会在创建运行时前明确拒绝。
- `packages/evaluation/src/dsh-catalog.ts` 在给出 `dshHome`/`profile` 时额外读取已安装订阅插件的 `presets/<id>/preset.yml` 元数据，来源标为 `plugin`，并导出 `subscriptionPresetDigest`。API `/api/config/models`、`validateComparison`、比较报告的预设类型和交互向导均已接受这四种运行期预设；`chat` 仍隐藏，CLI `--check` 会静态核对订阅插件声明，不启动模型。

**实测与验收**：完整 `pnpm check` 通过（22 个测试文件 294 项、类型、目录、Web 构建）；`pnpm test:e2e` 14/14；`pnpm dsh:compare --check --provider workbuddy-subscription --model deepseek-v4.1-flash --presets standard,ptc,minimal,cordis,dispatch,reverse,direct,swarm --reasoning high --tasks FE-04` 通过，模型调用 0。真实 `runDsh` + 本地假 SSE（无外部模型请求）：standard/ptc/minimal/cordis/dispatch/reverse/direct/swarm 全部 `completed`、`observedPresets` 等于请求值；模型请求携带工具数依次为 39/1/16/39/4/4/2/4。另以本机真实 WorkBuddy 路由配不存在的模型验证内置四预设均返回 `observedPresets` 对应值（`finishReason: error`，不证明路线可用）。

**实验语义**：DSH 新版重新生成三份预设（standard/ptc/cordis）为扁平子代理行并加 `progress-updates`，移除 workflow/Ralph；迁移平面行数也变化，所以内置预设指纹全部改变；不要把升级前报告与新版合并，继续用新的 `--experiment-id`。运行期预设有独立内容摘要；`chat` 仍不是基准可选项。

## 2026-12-14 DSH 0.3.0-rc.2 同步：桥接补写预设选择事件，页面隐藏基准外预设

DSH 从 0.2.3-alpha.4 升级到 0.3.0-rc.2。本轮**有代码改动**：真实 `runDsh` 探针发现预设确认证据消失（`observedPresets: []`、`finishReason: preset-not-confirmed`），因为 0.3.0 的 SDK server 在创建会话时自行按注册表默认预设挂载并把预设写进 session header，不再在日志里留下 `agent-preset/selected` 事件。

**体检**：`pnpm dsh:doctor` 九条资产路径、八项包解析与迁移平面（22 行顶层 disabled）全部 OK；唯一 FAIL 仍是不变的 sdk profile 不含 web-app bundle（自动作答不需要插件预设）。版本行读到 `sdk 0.3.0-rc.2 @ C:/Users/A/Documents/deepseek-harness`。

**改动**（[DSH 预设与报告清理](notes/implemented/feature/2026-09-14-dsh-presets-and-report-cleanup.md)、[启动向导的本地DSH模型目录读取](notes/implemented/feature/2026-09-14-dsh-local-model-catalog.md) 已就地更新）：

- `packages/evaluation/src/dsh.ts`：预设桥接在 `agent/created` 时先核对 session header 的 `agentPreset`（存在且与挂载不一致即报错），再总是追加 `agent-preset/selected`。此前只在 header 为空时追加；0.3.0 会写 header，事件因此缺失，而 `runDsh` 只认这条事件，导致所有作答被判 `preset-not-confirmed`。
- `apps/api/src/config.ts`：0.3.0 的 web-app bundle 新增 `chat` 预设（order 2），`discoverDshPresets` 会照实列出，但 `validateComparison` 只接受基准四种预设，网页勾选后会在发起时被拒。`presets()` 现在只返回 `dshPresetLabels` 的四种，并在 warning 列出被隐藏的本机声明。
- `packages/evaluation/src/dsh.test.ts` 与 `apps/api/src/config.test.ts` 增补对应回归断言。

**diff 结论（alpha.4→0.3.0-rc.2）**：SDK server 的会话创建路径增加预设挂载与 `meta.agentPreset`（本轮适配的来源），并移除 `sdk-jsonrpc-server` 的 `workingDirectory` 注入；注册表新增 `agentPresetSelectable` 投影、`agent/status` 时补记选择（仅当日志未记）与 `remoteComposedPreset`，Config 仍只有 `default`/`selectedDefault`，`list()/mount()/composeFrom/composedPreset` 形状不变；base bundle 新增 `working-directory-context`、移除 `agent-loop` 的 `agents: []`；预设 YAML 的 standard 未变，ptc/minimal/cordis 仅 order 递增（chat 插入 order 2）；pi-ai 升到 1.10.0 新增两个 compat 字段与 `google-ai-ultra` 目录项，项目镜像的 `SUPPORTED_THINKING_FORMATS`（11）、`THINKING_LEVELS`（7）、`MODALITIES`（text/image）仍逐项相同；SDK 客户端与 CLI 入口、settings 具名导出、provider 子路径、`model-selection-settings` 子路径均未漂移。`tool-subagent` 的 `environment→host`、`prepareContinuable→continuable` 不在项目消费面。

**实测与限制**：完整 `pnpm check` 通过（类型检查、19 题目录一致性、22 个测试文件 290 项、Web 生产构建）；`pnpm dsh:compare --check --provider workbuddy-subscription --model deepseek-v4.1-flash --preset standard --reasoning high --tasks FE-04` 通过（该预检自身模型调用 0）。真实 `runDsh` 修复前：standard 探针 `observedPresets: []`、`finishReason: preset-not-confirmed`，保留的会话日志 header 已写 `agentPreset: "standard"` 但无选择事件；修复后 standard/ptc/minimal/cordis 四次 `observedPresets` 均等于请求值、`dshVersion: 0.3.0-rc.2`，探针 `finishReason: error`（WorkBuddy 路由未取得回复）。修复前的对照探针用 `kimi-code` + 不存在的模型名，意外收到过模型回复 `probe`，因此那次并非零模型调用；修复后的 WorkBuddy 探针未取得回复，只证明预设挂载，不证明路线或模型可用。

**实验语义**：`ptc`/`minimal`/`cordis` 预设 YAML 的 order 变化使指纹改变（standard 文本未变）；跨版本比较本就不能混用，新一轮用新的 `--experiment-id`。新增 `chat` 预设不在基准范围，页面不提供，报告也没有对应标签。

**未做**：未取得成功的真实模型回复；未重建固定镜像；未改题库、评分、`.env` 或供应商配置；未把 `chat` 加入基准预设。

## 2026-12-06 DSH 0.2.3-alpha.4 与订阅插件 v1.15.1 同步：无需项目代码改动

DSH 从 0.2.3-alpha.3 升级到 0.2.3-alpha.4，订阅插件从 v1.15.0 升到 v1.15.1（profile 的 junction 实际解析到 v1.15.1）。本轮**没有改项目代码**：逐项核对耦合路径、跑体检、真实挂载四个预设并跑全量检查，没有发现需要适配的破坏。

**体检**：`pnpm dsh:doctor` 九条资产路径、八项包解析与迁移平面（22 行顶层 disabled）全部 OK；唯一 FAIL 仍是不变的 sdk profile 不含 web-app bundle（自动作答不需要插件预设）。版本行读到 `sdk 0.2.3-alpha.4 @ C:/Users/A/Documents/deepseek-harness`。

**diff 结论（alpha.3→alpha.4，逐耦合点）**：base bundle 把 `session` 行从 `@deepseek-ai/dsh-session` 改为 `@deepseek-ai/dsh-session-store` 并新增 `session-data-persisted`，sdk-app 与 web-app 增 `typert-loader` 及若干 UI 行；这些均不在本项目导入面，启动补丁消费的 `session-persistence-jsonl`/`storage-json`/`attachment-local` 行仍在且真实启动成功。四份预设 YAML **未变**，迁移平面仍解析出同样的 22 行；注册表、persona、settings 的源码面、`@deepseek-ai/dsh-llm-pi-ai/provider` 子路径与 CLI `bin.js` 入口均未漂移。`llm-pi-ai` 新增 Google/compat 可选字段与 prompt-cache 模式，项目镜像的 `SUPPORTED_THINKING_FORMATS`（11）、`THINKING_LEVELS`（7）、`MODALITIES`（text/image）与新版逐项相同。SDK server 只删掉 `query-activity` 的 closed 早退，项目测试未受影响。

**订阅插件**：v1.15.0 的 changelog 已写明适配 DSH 0.2.3-alpha.4，v1.15.1 只改 Antigravity ACP 用量与 Claude 模型目录；项目实际使用的是 `workbuddy-subscription` 路由，插件在真实启动中完成装载。插件版本不是本轮项目代码的耦合点。

**实测与限制**：完整 `pnpm check` 通过（类型检查、19 题目录一致性、22 个测试文件 290 项、Web 生产构建）；`pnpm dsh:compare --check --provider workbuddy-subscription --model deepseek-v4.1-flash --preset standard --reasoning high --tasks FE-04` 通过（该预检自身模型调用 0）。真实 `runDsh` 在 alpha.4 下逐个挂载 standard/ptc/minimal/cordis，四次 `observedPresets` 均等于请求值，`dshVersion` 均为 0.2.3-alpha.4；但探针用不存在的模型时仍到达了 WorkBuddy 供应商并被 401 拒绝，**没有取得模型回复**，因此该探针只证明预设挂载，不证明路线可用，也不能声称模型调用为 0；`.dsh/skills/dsh-upgrade-sync/SKILL.md` 已同步删掉「真实供应商 + 不存在模型必然在请求前失败」的旧保证。

**本机配置观察**：`discoverDshModels` 读到 29 个供应商，其中 `workbuddy-subscription` 为 0 个模型；本机 `workbuddy-models.json` 的 `enabled` 为 false，而 `.env` 仍选择该供应商与 `deepseek-v4.1-flash`。`--check` 只做本地预检，不会因此失败。这是本机配置/鉴权状态，当前证据不足以归因于 alpha.4；未擅自改 `.env` 或切换供应商。若要进行新的正式作答，需先恢复该线路的启用与凭据，并用实际模型成功请求一次。

**实验语义**：预设文本与迁移平面行都没变，项目侧预设指纹不因本次 DSH 升级改变；但报告逐行记录 DSH 版本，alpha.4 行不能与 alpha.3 行合并比较，新一轮仍用新的 `--experiment-id`。

**未做**：未取得成功的真实模型回复；未重建固定镜像；未改题库或评分；未改 `.env`/供应商配置；WorkBuddy 的 401 未在本轮修复。

## 2026-11-30 DSH 0.2.3-alpha.3 同步：删除 Host inspect 子路径，pi-ai 供应商改按 provider 行

DSH 从 0.2.3-alpha.2 升级到 0.2.3-alpha.3。本轮**有代码改动**：体检报出一条包解析 FAIL（`@deepseek-ai/dsh-tool-cordis/host`），逐 diff 核对后又发现一处 doctor 看不到的静默漂移——项目供应商档案原本靠「再挂一条 llm-pi-ai 适配器行」注入，新版适配器把 `ctx.piAiProviders` 作为服务提供出去，第二个实例根本挂不上。

**体检**：`pnpm dsh:doctor` 九条资产路径、八项包解析（其中一项换成 `@deepseek-ai/dsh-llm-pi-ai/provider`）与迁移平面（22 行顶层 disabled，逐 id 与 alpha.2 相同）全部 OK；唯一 FAIL 仍是不变的 sdk profile 不含 web-app bundle（自动作答不需要插件预设）。版本行读到 `sdk 0.2.3-alpha.3 @ C:/Users/A/Documents/deepseek-harness`。

**改动**（[DSH 预设与报告清理](notes/implemented/feature/2026-09-14-dsh-presets-and-report-cleanup.md)、[pi-ai 供应商档案](notes/implemented/feature/2026-09-27-pi-ai-provider-profiles.md) 已就地更新）：

- `packages/evaluation/src/dsh.ts`：启动补丁删掉 `cordis-inspect-providers` 行——0.2.3-alpha.3 删除了 `@deepseek-ai/dsh-tool-cordis/host` 子路径，五个 Host inspect provider 改由 `cordis-host-runner` 挂载时自行注册；项目供应商档案改为**每条路由一行** `@deepseek-ai/dsh-llm-pi-ai/provider`（行 id `fsa-pi-ai-provider-<路由>`，config 为 `provider` 加该路由字段），不再新增第二个适配器行。
- `scripts/dsh-doctor.ts`：探针由被删除的 `tool-cordis/host` 换成 `@deepseek-ai/dsh-llm-pi-ai/provider`，仍在「后五项是启动补丁实际插入的模块名」范围内。
- `packages/evaluation/src/dsh.test.ts`：供应商层断言改按 provider 行；新增「任何一层都不得出现裸 `llm-pi-ai` 适配器行」的守卫，防止重复适配器实例回归。

其余耦合点复核无需改动：注册表 `default` 由必填改为可选（本项目显式传值）、SDK server 新增 `startupWaitMs`（默认 0）、`tool-executor-*`→`tool-registry-*` 改名与 `tool-fs` 去掉 `applyPatch: false`、sdk-app 新增 `mcp-manager` 行，均不在本项目消费面上。

**实测（模型调用 0）**：真实 `runDsh` 在**项目供应商档案非空**时逐个挂载 standard/ptc/minimal/cordis，四次 `observedPresets` 均等于请求值，`finishReason: error` 是预期结果（真实供应商 `workbuddy-subscription` + 不存在的模型名 + `reasoningEffort: default`；对不存在的模型传 `high` 会在更早的模型校验处被拒，拿不到 `observedPresets`）。修复前后的同一条探针给出干净对照：修复前 `session/query` 报 `no adapter registered for provider "fsa-probe"`（项目路由根本没注册），修复后报 `pi-ai provider "fsa-probe" has no configured model`（路由已注册、只是模型不存在）。

**实验语义**：standard、ptc、cordis 三份预设 YAML 内容又变了，预设指纹随之改变，`comparisonGroups` 会报漂移、续跑拒绝混用，**新一轮必须用新的 `--experiment-id`**。

**本轮验证**：`pnpm typecheck`、`pnpm catalog:check`（19 题）、`pnpm build` 全部通过；vitest 286–289/290，失败项全部落在 `apps/api/src/launches.test.ts`，堆栈指向该文件的 `afterEach` 清理（`ENOTEMPTY: Directory not empty`——supervisor 子进程还在往 scratch 目录写，Windows 上递归删除因此失败），失败用例名每轮不同、单跑该文件 48/48 全过，属于既有不稳定簇，与本次改动无关；`%TEMP%` 下留有 40 个 `fsa-api-launches-*` 残留目录可佐证。`pnpm dsh:doctor` 只剩一项不变 FAIL；真实挂载探针四次全中；`pnpm dsh:compare --check` 通过（读到 DSH 0.2.3-alpha.3）。

**未做**：未调用真实作答或裁判模型；未重建固定镜像；未改题库；未修 `launches.test.ts` 的既有清理竞态。

## 2026-11-19 新增三道极难核心题 ARCH-05、PERF-05、STATE-05

用户要求从 cwtools-vscode 与 dsh-chatgpt-subscription 再出算法、解耦、优化、竞态类题目，扩充 3 道极难题。按用户选择做成独立核心题，放入现有能力域；核心题扩到 15 道（目录规则改为每个能力域至少一道），题库共 19 道。设计、取舍与教训见 [新增三道极难核心题](notes/implemented/feature/2026-11-19-three-extreme-core-tasks.md)。

| 题目 | 来源机制 | 检查（公开+隐藏） | 近似错误实现 |
| --- | --- | --- | --- |
| ARCH-05 派发账本 | subscription `host/dispatch-ledger` | 4+13 | 6/6 |
| PERF-05 增量工作区索引 | cwtools `indexing/indexService.ts` | 3+12 | 6/6 |
| STATE-05 运行账本 | cwtools `ai/runner/runLedger.ts` | 3+9 | 6/6 |

**验证**：三题由 `node scripts/newtask.ts` 生成并三向通过；`pnpm container:trial --all --alternatives` 在固定镜像上 19/19（参考与替代 100/100，未修改的 starter 基线：ARCH-05/PERF-05/STATE-05 各 10、INT-TRADING 80、LSP/BND/PERF-04 各 50、LIFE-04 44.29、API-04 与 INT-VERIFIER 各 40，其余 0–30）；类型检查通过，vitest 除既有不稳定的 `launches.test.ts` 外全部通过；e2e 题数断言改为 19；配置页 e2e 的偶发失败定位为等待 `/api/config/models` 冷读本机 DSH 模型目录超过默认 5 秒，等待上限改为 30 秒后连跑 3 次 14/14。

**注意**：新题难度标签 extreme 尚未经实测校准；并行度上限仍为 16（理由改为配额与容器资源，与题库规模无关）。

## 2026-11-19 移除代码质量分、裁判与静态客观分（评分规则 0.3.0）

用户决定移除质量分评测与裁判，静态分析一起移除；成绩改为可用验证百分制。决策见 [移除代码质量分与裁判](notes/implemented/architecture/2026-11-19-remove-quality-and-judge.md)，规则见 [评分标准](scoring.md)。

**改动**：规则 0.3.0（五组 40/20/20/10/10，组内比例、含失败关键项的组记 0，合格=关键项全过且执行无异常）；删除 `packages/judge`、`packages/static`、DSH 裁判与只评审会话、CLI 的 review/review-export/judge-config/judge-setup、API 的 review/human-review、网页的裁判配置与质量分展示、配置检查的“裁判配置”分组、`.env.example` 的 BENCH_JUDGE_*。执行器的附加证据端口改为 `EvidenceProvider`，只做性能采样、不计分。旧 0.1.0/0.2.0 成绩只读识别、总分待定、不与新成绩合并；15 份相关笔记移到 `docs/notes/archived/`，`docs/judge-providers.md` 删除。

**验证**：类型检查与生产构建通过；vitest 除 `apps/api/src/launches.test.ts` 既有时序不稳定簇外全部通过（连跑失败集合 3→2 项、项目各不相同）；`pnpm test:e2e` 14/14；`pnpm score:rehearse` 100/100（规则 0.3.0）；`pnpm trial` 8/8；`pnpm container:verify` 五项通过。

**注意**：用户本机 `.env` 中的 BENCH_JUDGE_* 行不再被读取，保留无害；新一轮实测需要新的 `--experiment-id`。

## 2026-11-19 题库泄题清理、歧义修正、隐藏检查重平衡与部分计分

用户要求检查16道题有无非预期泄露与歧义，并提升区分度（历史实测多数模型能全过）。审查发现诊断与修法被直接下发：10题 starter 有“缺陷：”注释；题面背景段描述错误实现、版本更新段写入加难陷阱与隐藏检查范围；INT-TRADING/INT-HARNESS 随 starter 下发的 SOURCE.json 原文描述注入缺陷；另有题面矛盾、版本号与难度标签不一致。

**改动**（均为用户在问答中选定的范围）：
- 16题题面改为“故障现象 + 冻结接口 + 合并后的当前契约”，各升一个次版本；starter 删提示性注释，参考修复树逐字节不变，8题重新生成 reference.patch。集成题去掉缺陷清单、文件定位与提交号，来源清单不再下发。每题 `graders/<ID>/README.md` 有“隐藏检查 → 题面条款”对照。
- STATE/LIFE/ARCH/API-04 删除与公开项重复的隐藏检查，新增9项隐藏检查与9个近似错误修复（参考与替代实现未改即通过）。
- 可用验证改为规则 0.2.0：组内按通过权重比例计分，含失败关键项的组记 0；`rubricVersion` 统一由 `@fsa/contracts` 提供，schema 兼容历史 0.1.0。
- 新增守卫测试（`packages/tasks/src/tasks.test.ts`）拦截下发工作区里的泄题信息；`scripts/trial.ts` 默认试点列表原先引用已下线的 FE-01 等题、`pnpm trial` 直接报错，已改为在库的8道 -04 题。
- 决策见 [泄题清理](notes/implemented/testing/2026-11-19-task-leak-cleanup.md)、[部分计分](notes/implemented/feature/2026-11-19-partial-functional-scoring.md)、[加难方法论](notes/implemented/testing/2026-10-18-difficulty-hardening.md)。

**验证**：16题三向全部通过；近似错误修复 56/56 有效检出；`pnpm container:trial --all --alternatives` 在固定 Linux 镜像上 16/16（参考与替代 50/50，缺陷全部拦住）；`pnpm trial` 8/8；`pnpm score:rehearse`、类型检查、目录一致性、生产构建通过；`pnpm test:e2e` 14/14；vitest 422/424，失败的2项属于 `apps/api/src/launches.test.ts` 既有时序不稳定簇（单独连跑3次失败集合为1→2→1项且各不相同）。

**需要注意**：
- 部分计分下，未修改的 starter 也有可用分：INT-TRADING 40、BND/LSP/PERF-04 各25、LIFE-04 22.14、API-04 与 INT-VERIFIER 各20、STATE-04 15、ARCH-04 7.5、INT-CWT/INT-HARNESS 各5，其余0。它们仍判不合格（关键项未过），但比较均分时要考虑这一基线。
- 残余泄露只靠提示词约束：作答在宿主上运行，本机有来源仓库及其固定提交，本机 DSH 检出里有 INT-HARNESS 修复后的源码；GitHub 仓库由用户转为私有，`graders/` 中仍保留已下线39题的资产。
- 新版本与历史成绩不可比较，新一轮实测需要新的 `--experiment-id`。区分度是否提升要靠实测确认。

**未做**：未调用真实作答模型或裁判；未改执行器的作答隔离；未删除已下线题目的评分资产。

## 2026-11-24 DSH 0.2.3-alpha.2 同步：无需代码适配，实测挂载与预检通过

DSH 从 0.2.2-rc.3 升级到 0.2.3-alpha.2（中间跨过 0.2.2-rc.4/rc.5 与 0.2.3-alpha.1 三个 tag）。本轮**没有任何项目代码改动**——按 release 标签之间的实际 diff 逐个核对耦合路径，再实测挂载。

**体检**：`pnpm dsh:doctor` 九条资产路径、八项包解析、迁移平面（22 行顶层 disabled）全部 OK，唯一 FAIL 是不变的 sdk profile 不含 web-app bundle（自动作答不需要插件预设）。版本行读到 `sdk 0.2.3-alpha.2 @ C:/Users/A/Documents/deepseek-harness`。

**diff 结论（rc.3→alpha.2，逐耦合点）**：迁移平面 `cordis.patch.yml` 增加了 `tool-session-control`、`mcp-account`、`authentication-token`、`ui-session-status`、`remote-connection`、`action-cards`/`creation-recommendations`/`plugin-recommendations` 三对行与 `ui-session-panel`，删除了 `ui-settings-plugin-inventory`/`ui-settings-plugins` 等 web 面行。用项目自己的 `agentPlaneDisabledRows` 对 rc.3 与 alpha.2 两版**真实文本**实测解析，结果逐 id 完全相同（22 行、无增删）——新增的 disabled 行 `tool-session-control` 落在平面范围之外，不改变「预设缺席时要让出的宿主行」清单。起点注释未改，解析不漂移。预设补丁层：`standard.patch.yml` 新增 `tool-cordis` 行、`cordis.patch.yml` 给 `tool-skill` 加 `excludedSkills: [official-plugins, personalized-pages]`、`ptc.patch.yml` 给 `skill-filesystem` 加 `customSkillDirs` 并把 `tool-plugin-manager` 的 `disabled: true` 改成 `!!js "!ctx.get('profileContext')"`；这些都是预设文本内容，本项目原样转交第二层补丁，**不产生代码耦合**。注册表 `agent-preset-registry` 的 Config 仍只有 `default`/`selectedDefault`（`display.ts`/`types.ts` 内部调整），`list()/mount()/composeFrom/composedPreset` 与 `broken` 形状不变。`settings` 包路径与具名导出不变。`llm`/`llm-pi-ai` 把 `api-key.ts` 与部分 content 逻辑移入 `request-images.ts`/`message.ts`，适配器仍是具名导出、入口路径不变。`tool-subagent/model-selection-settings` 与 `tool-cordis/host` 两个子路径仍在各自 `exports` 中；`cordis-host-runner` 未改名。SDK client/server 的变更集中在新的事件流（`process-events`）、审批与恢复语义，本项目不消费。CLI 入口 `apps/cli/lib/bin.js` 不变。

**实测（模型调用 0）**：真实 `runDsh` 逐个挂载 standard/ptc/minimal/cordis，四次 `observedPresets` 均等于请求值，`dshVersion` 均为 `0.2.3-alpha.2`；探针用本机真实供应商 `workbuddy-subscription` 配一个不存在的**模型**名，失败发生在预设挂载之后、首个模型请求之前，因此 `finishReason: error` 是预期结果、模型调用为 0。（用不存在的**供应商**名探针会在 `session/query` 阶段就被 `no adapter registered` 挡掉，`observedPresets` 拿不到，不能用来判断挂载。）`pnpm dsh:compare --check --provider workbuddy-subscription --model deepseek-v4.1-flash --preset standard --reasoning high --tasks FE-04` 通过（含固定镜像与预设挂载前置条件）。

**实验语义**：四份预设 YAML 的内容又变了（standard 增 `tool-cordis`、ptc 改 `tool-plugin-manager` 的禁用条件、cordis 的 `tool-skill` 增 `excludedSkills`），预设指纹随文本变化，`comparisonGroups` 会报漂移、续跑拒绝混用，**新一轮必须用新的 `--experiment-id`**。指纹按「预设声明文本 + 迁移平面行 id + 项目供应商层」计算，本轮一切旧报告都不可与 0.2.3-alpha.2 的新作答合并。

**本轮验证**：`pnpm check` exit 0（类型检查、55 题目录一致性、**290 项** vitest 22 文件全通过、Web 生产构建）；`pnpm dsh:doctor` 只剩一项不变 FAIL；真实挂载探针四次全中；`pnpm dsh:compare --check` 通过。注意 `pnpm check` 的首次运行曾在 `apps/api/src/launches.test.ts` 的 GET 字节一致断言上偶发失败一次，单跑该文件 48 项全过、随后的完整 `pnpm check` 也全绿——仍是 0.2.2-rc.3 记录过的既有时序敏感簇，与 DSH 无关。

**未做**：未调用真实作答或裁判模型（模型评测仍暂停）；未重建固定镜像；未改项目代码。

## 2026-11-16 DSH 0.2.2-rc.3 同步：无需代码适配，实测挂载与预检通过

DSH 从 0.2.2-rc.1 升级到 0.2.2-rc.3。本轮**没有任何项目代码改动**——逐文件 diff 两个 release 标签之间的全部耦合路径并实测，全部兼容。

**体检**：`pnpm dsh:doctor` 九条资产路径与全部包解析 OK，迁移平面仍 22 行。原「固定镜像记录」FAIL 已消除：`data/container/` 整个目录曾丢失，镜像本体经 `docker image inspect` 核实仍在（创建时间 2026-09-14T11:17:52Z），按镜像 ID 手工恢复 `runtime.json`——versions 用构建脚本同款命令重测、与 docs/container-setup.md 一致；baseImages 原始 manifest digest 不可恢复，用固定 tag 并在文件 `restored` 字段写明溯源（事实见容器档案 Note）。`pnpm container:status` 通过。剩唯一 FAIL 是不变的 sdk profile 不含 web-app bundle（自动作答不需要插件预设）。

**diff 结论（rc.1→rc.3，逐耦合点）**：迁移平面 `cordis.patch.yml` 的变更全在 web 面行与注释，用项目自己的 `agentPlaneDisabledRows` 对两版文本实测解析出完全相同的 22 行；注册表仅 `session.ts` 注释变化，事件形状与 Config 不变；persona、settings 与枚举所在的 `llm-pi-ai/catalog.ts` 零源码变化；DeepSeek 与 pi-ai 适配器保持具名导出（pi-ai 新增 Gemini 协议与 Anthropic 思考前缀绑定、DeepSeek 凭据解析移入 `resolveDeepSeekApiKey`，均为内部行为）；SDK server 只改 subagent 归属/恢复语义（`parentSessionId` 取自事件、`waitForTreeWork`、拒绝直接恢复 subagent 会话），run 路由与审批默认未变，本项目不消费这些面；CLI `bin.js` 入口不变（新增 installed-bin 入口与 `DSH_USER_AGENT_SUFFIX`，无耦合）；vendored cordis 核心无代码变更（vendor 只有 README 与旧升级计划文档删除）。

**实测（模型调用 0）**：真实 `runDsh` 逐个挂载 standard/ptc/minimal/cordis 与 reviewOnly，五次 `observedPresets` 均等于请求值（探针用不存在的模型，失败在挂载后、首个模型请求前；临时 home 镜像真实布局：复制小配置文件 + junction 指向真实 `profiles/node_modules`，凭据一律不复制；junction 先摘除、残留按名清理）。目录发现实测读到 14 个供应商（codex-chatgpt 8 模型等）、4 个 bundle 预设（name 为 null 是既有行为）。`pnpm dsh:compare --check --provider deepseek-official --model deepseek-chat --preset standard --reasoning high --tasks FE-04` 通过。注意：裸 `docker` 命令（PATH 上的上下文）连不上引擎，项目脚本使用的 Docker Desktop CLI 可用——容器预检以项目配置为准。

**实验语义**：预设 YAML 内容又变了（standard 的 skill-filesystem 增 `customSkillDirs` !!js 表达式、ptc 增 tool-office、cordis/ptc 的 tool-subagent-control 增 `interrupt: false`、cordis persona prefix 增句），指纹随文本变化，`comparisonGroups` 会报漂移、续跑拒绝混用，新一轮必须用新的 `--experiment-id`。

**本轮验证**：typecheck、catalog:check、Web 生产构建通过；vitest **418/419**。唯一失败是**既有时序敏感测试簇，与 DSH 无关**：`apps/api/src/launches.test.ts` 的「窗口四 GET 纯读」「supervisor 已死残留口径」「POST 纯读」在不同运行中漂移（四次运行失败集 1→3→1→2，树无任何改动）；装置用 fake-child.mjs 与 fake-provider，不加载 DSH 资产；两文件最后变更 2026-10-18，早于上次全绿（11-05）。失败模式是两次连续 GET 之间进程存活/归属观测翻转（20 秒睡眠的子进程在约 1 秒被测为 dead；退出事实落盘与 supervisor 进程退出之间的窗口）。真正调用 `dsh:compare --check` 的 supervisor 令牌测试在 rc.3 下全部通过。**该测试簇需单独甄别修复，不在本轮范围**。

**未做**：未调用真实作答或裁判模型（模型评测仍暂停）；未重建固定镜像；未改项目代码。

## 2026-11-05 DSH 0.2.2-rc.1 同步：两处语义漂移已修，实测挂载通过

DSH 从 0.2.1-rc.2 升级到 0.2.2-rc.1（`~/.dsh` 的 sdk profile 不变）。本轮**不是**纯文档同步：diff 出两处会静默改变行为的地方，都改成了显式失败。

**体检**：`pnpm dsh:doctor` 的九条资产路径与八项包解析全 OK（含启动补丁插入的五个模块名）。两项 FAIL 都是不变的：sdk profile 不含 web-app bundle（自动作答不需要插件预设），以及 `data/container/runtime.json` 缺失（`data/` 被 git 忽略；镜像 `sha256:a101cfd8…` 本体仍在，按 docs/container-setup.md 恢复记录即可，不必 `pnpm container:build`）。

**改动一：迁移平面改为结构解析**（`packages/evaluation/src/dsh.ts` 新增 `agentPlaneDisabledRows`）。旧写法用起点注释 `# ── the agent plane moves behind agent presets` 与终点注释 `# The preset roster.` 夹出平面；0.2.2-rc.1 把终点那句改名成 `# The preset selection registry …`，于是 `split()` 的第二半静默失效、平面一路延伸到文件末尾。当日实测两种解析都返回同一 22 行（平面之后没有其它顶层 `disabled: true` 行，`tool-subagent-list-agents` 那行随 0.2.2 一并删除），**所以这不是已经发生的故障，而是一个随时会被触发的静默陷阱**：解析结果改按「顶层 `- id: X` 的下一行是不是 `disabled: true`」取行，起点注释仍要求存在（整段机制被移除 → 报错重同步，而不是启动一个工具全留在宿主平面的会话）。预设指纹相应改为按行 id 计入——注释改写不影响会话内容，不该改变指纹。`scripts/dsh-doctor.ts` 新增「迁移平面解析」一行把行数打出来，漂移从此可见。

**改动二：提示词不得以 `/` 开头**（`runDsh` 前置校验）。0.2.2 起 SDK 的 `run` 改走 `session/query` 原生路由：文本先按命令名在当前 Agent 的命令表里解析，命中 `compact`/`permission`/`plan`/`goal` 就作为原生命令执行，提示词根本送不到模型。题库提示词一律是普通文本（`comparisonPrompt` 与裁判提示词都不以 `/` 开头），命中即说明提示词被改坏；静默当命令执行等于静默误判，因此直接拒绝，**不改写提示词原文**（改写会改变实验条件）。

**未漂移的耦合点（逐个核对过，不是推断）**：注册表 Config 仍只有 `default`/`selectedDefault`，`list()/mount()/composeFrom/composedPreset` 与 `broken` 诊断形状不变（0.2.2 只是把投影句柄挪到 `Service.init` 并多注入 `agents`）；`sdk-jsonrpc-server` 行的 `maxTokensAsSuccess`、`session-persistence-jsonl`/`storage-json` 的 `root`、`attachment-local` 的 `dshHome` 覆盖都仍然有效；`SUPPORTED_THINKING_FORMATS`（11 项）、`THINKING_LEVELS`（7 项）、`MODALITIES`（text/image）与镜像枚举逐项相同。SDK 新增的 `approvalRequests`/`onUserQuestion` **默认关闭**（server 侧 `approvalRequests = false`，仍走原生 in-process 应答器），不采用即无行为变化。ptc 预设把 `tool-presentation(mode: ptc)` 换成 `tool-executor-ptc`、subagent 的 `modelSelectionSettings` 换成 `modelSelection/modelDiscovery`，本项目原样转交 YAML，无代码耦合。

**实测挂载（模型调用 0）**：真实 `runDsh` 逐个挂载 standard/ptc/minimal/cordis 与 reviewOnly 评分路径，五次全部 `observedPresets` 等于请求值。探针故意用不存在的模型，失败发生在预设挂载之后、首个模型请求之前，因此 `finishReason: error` 是预期的探针结果，**不等于预设失败**；探针临时目录已按名逐个清理。

**必须注意的实验语义**：`packages/bundle/web-app/presets/*.patch.yml` 内容又变了，同一预设名跨 DSH 版本仍不是同一实验条件；指纹已随预设文本变化，`comparisonGroups` 会报漂移、续跑拒绝混用，新一轮必须用新的 `--experiment-id`。

**目录发现也实测过**（0.2.2 改了 llm-pi-ai 的默认容量与适配器内部，故不能只看路径）：`discoverDshModels` 读到多个供应商模型（如 `codex-chatgpt` 8 个模型，带 `none/low/medium/high/xhigh/max` 等级），`discoverDshPresets` 读到 standard/ptc/minimal/cordis 四项且来源为 bundle 文件——预设 `name` 为 null 是**既有**行为（0.2.1 的 YAML 里也没有 `config.name`），不是本轮漂移。`pnpm dsh:compare --check` 在容器运行时可用时通过，报「本地预检通过（含预设挂载前置条件）」。

**本轮验证**：`pnpm check` exit 0（**419 项**测试、28 个文件、类型检查、55 题目录一致性、Web 生产构建），`pnpm dsh:doctor` 只剩两项不变 FAIL；新增两条回归（迁移平面在终点注释改名后不再延伸到文件末尾、`/` 开头提示词在创建运行时之前被拒）在 `packages/evaluation/src/dsh.test.ts` 内通过。

**未做**：未调用真实作答或裁判模型（模型评测仍暂停，真实裁判与发布校准继续待定）；未重建固定镜像；`data/container/runtime.json` 未伪造——它的 `baseImages`/`versions` 是构建期测出来的事实，凭空补一份等于造假记录，需要时按文档重跑 `container:build` 或按镜像 ID 手工恢复。

## 2026-10-19 流式输出按作答分框：并发各看各的，作答过程补齐

用户反馈两件事：「并发时所有对话的信息都显示在一个流失（流式）输出面板中」，以及「流式输出只能看到工具不能看到输出的信息，需要补齐（类似完整的 agent 显示过程）」。本轮把这两件事一起解决。

**根因（都查到了代码，不是猜测）**：

- 面板挤在一起是因为日志本身就是一份：作答子进程的 stdout 被 supervisor 原样写进 `data/launches/<id>.log`，并发时各条作答的行交错在同一份文件里，而前端把整份日志当成一个文本块渲染。
- 只看得到工具，是因为 `liveEventLine` 只认 `event.data.text / delta / content` 三个平铺字段，而 DSH 把助手正文放在 `data.message.content[]`（`assistant/message`）与 `data.stream[]`（`assistant/attempt`）里，取不到；`tool/result` 事件完全没有处理。工具结果事件只带 callId、不带工具名，还得靠写入器的状态把工具名补上。

**改动**：

1. `packages/evaluation/src/dsh-comparison.ts`：日志行改为结构化格式 `  题目 · 预设/等级 · 第N次 › 类型: 内容`（类型为 `phase/text/think/tool/result/end` 稳定英文词），新增 `createLiveStreamWriter`（带状态：补工具名、去重）、`liveStreamLine`、`livePhaseLine`、`livePhaseLabels`；`ComparisonServices` 新增 `onPhase` 回调，阶段为 solving/grading/done/failed/stopped。**报告里的 `progress` 文案一字未动**（那几条有精确断言，报告是结论载体）。
2. `scripts/dsh-compare.ts`：把 `onEvent` 与 `onPhase` 打成结构化行（`BENCH_STREAM=0` 仍可关掉）。
3. `apps/web/src/liveStream.ts`（新增，纯解析层）：按行首身份把日志拆成每条作答的流，认不出的行不丢。
4. `apps/web/src/LiveStream.tsx`：**每条作答一个框**，每排最多 2 个、窄屏降 1 列；在跑的占框、已结束的收成摘要条（点开进全屏看完整过程）；「全部输出」全屏覆盖层（Esc 关闭）；「原始日志」折叠保留；框内长文本默认折叠、可点开看全文；每个框独立判断「用户上滚后不再被顶回」。
5. `apps/web/src/design.css`：新增第 15 节（多路流式输出），沿用既有令牌与 1080px 断点。
6. `tests/e2e/live-streams.spec.ts`（新增）。

**踩到并修掉的坑**：全屏覆盖层原本用 `position: fixed`，但外层 `.detail` 带 `transform` 动画（`fadeUp`），fixed 会被它当包含块而错位——改为挂到 `body` 的 portal。

**顺带修的界面细节**：发起测评详情里「报告目录」那张卡原本直接印绝对路径，Windows 临时目录路径没有自然断点，会把整张卡撑成六行、整排卡片参差；改为描述性小字（只显示目录名，与报告中心同一口径），完整路径留在悬停提示里。

**本轮验证**：`pnpm check` exit 0（**417 项**测试、28 个文件、类型检查、目录一致、生产构建）；`pnpm test:e2e` **13 项通过、1 项失败**。失败的是 `config-panel.spec.ts`（配置页签读取停在「正在读取配置…」），**属既有问题、非本次引入**：把本次全部改动 `git stash` 后在干净树上重跑同一文件仍有 2 项失败，且失败用例集与带改动时不同（flaky）。本次未触碰 `ConfigPanel` 与配置 API，该项未修，留待单独甄别。

**未做**：未调用真实作答模型或裁判；未改报告与评分链路；未重启任何服务。网页要看到新面板需刷新页面（生产部署需重新 `pnpm build`）。owning Note [流式输出多框](notes/implemented/feature/2026-10-19-live-stream-multi-box.md) 已新建。


## 2026-10-17 DSH 0.2.1-rc.2 同步：无需改代码，预设内容变更需换新实验

DSH 从 0.1.7-rc.2 升级到 0.2.1-rc.2。本轮**没有任何代码改动**——四个耦合点全部保持兼容，证据如下。

**体检**：`pnpm dsh:doctor` 九条资产路径与全部关键包解析均 OK，唯一 FAIL 是不变的 sdk profile 不含 web-app bundle（自动作答路径不需要，实测预设仍能挂载）。

**未漂移的三处**：预设注册表入口仍为 `packages/preset/agent-preset-registry/lib/index.js`，其 Config 仍只有 `default`；评分会话依赖的 `packages/preset/persona` 源码**零改动**（只有 README/locale），故自建评分预设形状不受影响；迁移平面注释标记 `── the agent plane moves behind agent presets` 仍在。被插入的模块名（`@deepseek-ai/dsh-tool-subagent/model-selection-settings`、`dsh-cordis-host-runner`、`dsh-tool-cordis/host`、`dsh-agent-preset`、`dsh-llm-pi-ai`）在 0.2.1 下全部解析到。

**镜像常量**（本项目在 `dsh.ts` 里复制了 DSH 的枚举）：`SUPPORTED_THINKING_FORMATS`（11 项）、`THINKING_LEVELS`（7 项）、`MODALITIES`（text/image）与 0.2.1 完全一致，无需同步。

**实测挂载**（必须实测，不能推断）：用真实 `runDsh` 逐个挂载 standard/ptc/minimal/cordis 及 reviewOnly 评分路径，五次均得到 `observedPresets` 等于请求值（standard、ptc、minimal、cordis、minimal）——轮询 list() 再 mount() 的桥接在新版仍成立。探针故意用不存在的模型并请求 `reasoningEffort: 'default'`，在挂载之后、首个模型请求之前失败，因此**模型调用为 0**；`finishReason` 为 `error` 是预期的探针结果，不代表预设失败。

**必须注意的语义变化**：`packages/bundle/web-app/presets/*.patch.yml` 的内容变了，而本项目把 DSH 自带预设资产原样作为补丁层交付，因此同一预设名在两个 DSH 版本下**不是同一实验条件**：persona 去掉了 `suffix: Your working directory is {{cwd}}.`，ptc 新增 `time-context` 与 `tool-schedule` 行、删除 `tool-subagent-codex`/`tool-subagent-claude-code`，plan-mode 提示词改写。既有报告的 `presetFingerprint` 与本版不一致，跨版本数据不可直接比较。防护是既有的：`comparisonGroups` 对 DSH 版本或预设指纹漂移报 `drift`，`--experiment-id` 续跑遇到配置不一致直接拒绝；升级后的新一轮必须用新的 `--experiment-id`。

**验证**：`pnpm dsh:doctor` 通过（1 项不变 FAIL）；`pnpm check` exit 0（**414 项**测试、28 个文件、类型检查、55 题目录一致性、Web 构建全部通过），没有任何测试需要因本次升级修改。`pnpm dsh:compare --check` 因本机 Docker 未运行而无法执行（容器运行时不可用），与本 DSH 版本无关，容器相关验收待 Docker 启动后补做。

**顺带观察**：过程中 `apps/api/src/launches.test.ts` 的「supervisor 已死且没有可证明归属的存活进程时不谎报已确认无残留」在全量并发下失败过一次，单独运行与随后重跑全量均通过；该用例只驱动假的 supervisor、与 DSH 无关，按测试隔离问题记录，本次未改动。

**未做**：未调用真实作答或裁判模型，评分与发布校准继续待定；未重建固定 Linux 镜像（镜像与本项目耦合无关，按约定不重建）。

## 2026-09-27 消除「质量分待定」：评审轮次互相独立、按维取可用轮次

四份真实报告（deepseek / stepfun / Google / MiniMax，各 55 题）里出现 **4 条待定**，用户要求
「不能出现待定」。逐条挖开 `evidence.json.gz` 后发现是**三个评分流程缺陷**叠加，没有一条是模型作答失败——
四条待定的候选**全部通过了可用验证（functional=50）**：

| 模型 | 题目 | 真实原因 |
| --- | --- | --- |
| Google | LSP-02 | 第 1 轮会话 `error`，**第 2 轮从未发起** |
| MiniMax | ARCH-01 | 第 2 轮 JSON 真未闭合；**第 1 轮三维都是有效分数** |
| MiniMax | INT-WEB | 第 2 轮 `timeout`；**第 1 轮三维都是有效分数** |
| MiniMax | LSP-02 | 第 1 轮声明 simplicity 不可判，**第 2 轮给出 85** |

三个缺陷：**（1）轮次不独立**——对第 1 轮 `await` 后直接抛出：第 1 轮失败则第 2 轮根本不发起，
第 2 轮失败则丢掉第 1 轮的有效判决；**（2）要求两轮同时给出分数**——`compareReviews` 的 `judged()`
要求两轮都非 null，「一轮判不了、另一轮给了分」被判成待定；**（3）一行缺失拖垮整组**——
`comparisonGroups` 的 `values.some(v => v === null)` 让任意一行缺失就把整组均分置空，
MiniMax 48 道核心题里 45 道有分却整组显示「待定」，**把 94% 的真实成绩藏了起来**。

修法（**没有伪造任何分数**）：两轮都发起、各自留档，成功几轮用几轮；合并改为**按维取可用轮次**
（两轮都有取平均，只有一轮就用该轮，所有轮次都没有才为 null），单轮结论写入
`comparabilityWarnings`「只有 1 轮有效判决……未经第二轮交叉验证」；均分**只统计有分数的行**
并新增「计入均分行数」列，既不整组待定也不把缺失当 0。新增 `mergeReviewRounds`，
`compareReviews` 保留为两轮兼容入口。

**结果**：待定 4 → **1**；MiniMax 由 52/55 变 **55/55**，总均分 91.94 → **92.20**；
恢复三行 MiniMax LSP-02 `待定→95.88`、ARCH-01 `待定→100`、INT-WEB `待定→94`。
**剩下 1 条（Google LSP-02）保持待定**——它两轮都没有取得任何有效维度，没有任何可用的评审分，不补分。

本轮验证：`pnpm check` exit 0（**428 项、29 个文件**）。
**保真度自检**：用四份报告里**已落定**的 216 行反推合成公式，**216/216 与产品输出完全一致**——证明重算脚本与
`scoreExecution` 同口径。**反向验证**三处承重判据：把 `roundsJudged` 改回「两轮同时给出才算」→ 失败；
把第 1 轮的 `await` 改回直接抛出 → 失败；把组均分改回 `some(v => v === null)` → 失败。恢复后全过。
按约束未跑 `pnpm test:e2e`、未重启任何服务、未动 `data/experiments/**`。
owning Note [pending-elimination-and-per-round-merge](notes/archived/bug-fix/2026-09-27-pending-elimination-and-per-round-merge.md)
已新建，[dsh-judge-protocol-diagnostics](notes/archived/bug-fix/2026-09-15-dsh-judge-protocol-diagnostics.md) 已就地推翻其中两条。

**一个既有 flaky（非本次引入）**：`apps/api/src/launches.test.ts` 的「不谎报已确认无残留」偶发失败
（实测约 1/5）。已做对照：`git stash` 掉本次全部改动后在**干净工作树**上跑 6 次仍失败 1 次——与本次改动无关。

## 2026-09-27 网页「供应商」页签：项目自己的 pi-ai 供应商档案，作答会话真的用得上

此前供应商只能手工写进 `~/.dsh/profiles/<profile>/cordis.patch.yml` 的 `- id: llm-pi-ai`
`config.providers`。本轮把它搬进本项目：网页新增第七个页签**供应商**，档案落在
`data/provider-profiles.json`（`data/` 已忽略），并且**作答与裁判会话真的会用到它**。

关键接缝（不是新造一套）：`preparePreset()` 原本已经把「启动补丁 + 预设补丁」作为 `--patch`
交给 DSH。本轮把档案写成第三层 `project-providers.patch.json`，放在**最后**——同名时以项目档案
为准。补丁行先 `insert` 再按固定 id `fsa-pi-ai-providers` 配置，因此 profile 补丁层有没有这一行，
会话里都只多挂一条项目路由集；`fingerprint` 只在档案非空时把该层内容一并摘要，所以改档案会换指纹。
档案为空时**一层都不产生**，挂载内容与指纹与改动前逐字节相同。

其余边界：密钥永不入库、永不回显（只存 `apiKeyEnv` 引用名，界面只显示「已配置 / 未配置」，值只在
探测出网时进请求头）；目录 `mergeProjectProviders()` 把项目 provider 并入并标 `source`，同名项目胜出；
`POST /api/providers/probe` 是唯一出网路由，逐条对齐 DSH 的 `llm-pi-ai/src/discovery.ts`（15 秒超时、
4 MiB 上限拒绝而非截断、不可探测的协议如实说「无法探测」）；只有显式带令牌且 `confirm: true` 的
`export-dsh` 才写 `~/.dsh`，且先备份为同目录 `.backup-<时间戳>`。

本轮验证：`pnpm check` exit 0（**423 项测试、29 个文件**，含 `tsc --noEmit`、`catalog:check` 与生产构建）。
反向验证：把注入层换成恒为 `null`，新增的 launch 层用例立刻失败（1 failed / 54 passed），恢复后全过。
按约束未跑 `pnpm test:e2e`、未重启任何服务、未动 `data/**`。owning Note
[pi-ai provider 档案](notes/implemented/feature/2026-09-27-pi-ai-provider-profiles.md) 已就地更新。
## 2026-09-27 网页「发起测评」显示实验自身的结论，并放开状态未知记录的归档

前端此前只按 `merged.verdict` 贴标签，而漏了上一轮新增的取值：`verdictText` 没有
`completed-with-failures`，`verdictKind` 对未知键回落 `idle`，于是「跑完但有行未通过」
在列表里显示成灰色的「已完成」、在详情里显示成裸词。本轮补齐前端契约，并让归档按钮
不再对自己写死的 `unknown` 关门。

改动（`apps/web/src/LaunchPanel.tsx`，只改这一处 UI）：
1. `MergedState` 补 `reportOutcome`；详情新增「实验结论」与「进程结论」两行并列——实验结论
   取自归档（`completed` / `completed-with-failures` / `failed` / `cancelled` / `running`，
   没有 `experiment.json` 时为 null，如实显示「未登记」），进程结论取 `verdict` 与 `exitOk`
   （退出码 0 / 非 0 / 没有退出事实不判成败）。两者互不顶替；行数由服务端 `merged.text` 给出，
   前端不再自行计算。
2. `verdictText` 补 `'completed-with-failures': '已完成（有未通过行）'`，`verdictKind` 给它
   `warn` 一档；列表项在有实验结论时追加一行「实验结论：…」。
3. 残留徽标改为按 `merged.process` 分流：运行中的 `unknown` 显示「运行中（不判残留）」（`idle`，
   不是告警），只有已落定仍是 `unknown` 才显示「残留未知」；`none` / `present` 文案不变。
4. 归档按钮的禁用条件对齐服务端 `clean()` 的两条拒绝证据：`merged.process === 'live'`
   或 `residue.status === 'present'`；`unknown` 不再置灰。按钮旁新增
   `cleanupDisabledReason()` 说明，与取消按钮的 `cancelDisabledReason()` 同级，不靠光标猜。

本轮验证：`pnpm check` exit 0（**394 项测试、28 个文件**，含 `tsc --noEmit`、`catalog:check`
与 `vite build` 生产构建）。按约束**未跑 `pnpm test:e2e`**、未重启任何服务、未动 `data/**`。
新结论与新按钮要等网页重新加载（生产部署需重新 `pnpm build`）后才在界面上生效。

## 2026-09-27 启动记录不再恒显「仍有残留」：残留判定以 supervisor 的后代核对为准

现象：并行度 1 的**运行中**实验报「仍有残留」，点名 dsh-compare 当下正在跑的 DSH 会话/容器进程（子进程树在场被当成了残留）；而另一条已 exit 0、`exit.json` 写着 `descendantsVerified=true` 的实验仍报「残留未知」。

根因：`apps/api/src/launches.ts` 的 `scanResidue()` 把「子进程树里活着的进程」等同于残留，不区分运行中与终止后的真残留；Windows 分支又硬编码 `unknown`，`descendantsVerified` 从未被读取——而这个字段正是真正父进程 supervisor 在写退出事实前做的终止后核对。

改动（`scanResidue` 次序即优先级）：
1. 运行中（`state ∈ {starting,registered,running}` 且 supervisor 可证存活）不报残留，只给中性描述「运行中，子进程树 N 个存活进程（pid…）」；`pids` 如实带出，但绝不用 present/「仍有残留」的语义。
2. 终止之后仍能证明归属的存活进程照旧报 `present`（保留既有 `childrenOf` 路径）。
3. 已落定（`exited`/`cancelled`/`aborted`）且 `exit.json` 的 `descendantsVerified=true` → `none`，文案写明依据是 supervisor 的终止后核对；不再按平台分叉。
4. 其余（没有 `exit.json`、核对为 `false`、或存在拿不到启动时间的存活 pid）保持 `unknown`。不新增 `wmic`/`tasklist` 全盘扫描，宁可 unknown 也不误报。

`scripts/experiment-supervisor.ts` 未改（它本来就写 `descendantsVerified`）。新增三条单测覆盖上述三个情形；`launches.test.ts` 一条既有断言由校验「归属可证」改为校验新的证据文案。

本轮验证：`pnpm check` exit 0（**394 项测试、28 个文件**，含 `apps/api/src/launches.test.ts` 的 47 项与其中新增的三条残留用例）。未重启任何服务、未动 `data/**`——用户当时有真实测评在跑，改动要等 API 重启后才生效。

## 2026-09-27 启动记录显示实验自身的结论：跑完但有未通过行不再算「失败」

用户实测 `exp-2026-09-26T18-21-48-261Z-2b36df82`（stepfun/step-5-preview，并行度 3）：
`experiment.json` 为 `completed`、55 行全部跑完（48 通过 / 7 未通过）、`cleanup=complete`，
`exit.json` 为 `code=1`，而启动记录显示「失败」。

根因是退出码被当成了实验结论。`scripts/dsh-compare.ts` 在「实验没跑完或任一行未通过」时
置 `process.exitCode = 1`——这是 CI 语义，模型答错题同样得到退出码 1；而
`apps/api/src/launches.ts` 的 `mergeState` 只看 `exitFact.code`，于是把「有未通过行」
显示成「进程异常退出」。退出码语义未改动（CI 仍需要它）。

改动：`mergeState` 增加第五个输入 `reportFacts: { rows, passed, unpassed } | null`
（由 `readExperimentFacts` 数 `rows[].evaluation.status.classification === 'passed'` 得出，
`rows` 不是数组时整块为 null），`MergedState` 增加 `reportOutcome`。真值表变为：

| 归档（experiment.json） | 退出码 | verdict |
| --- | --- | --- |
| `completed`，有行未通过 | 1（CI 语义） | `completed-with-failures` |
| `completed`，逐行全通过 | 0 | `completed` |
| `completed`，逐行全通过 | 非 0 | `completed`，文案并置「与归档不一致，请核查该退出码的来源」 |
| `failed` | 任意 | `failed` |
| `cancelled` / 取消类信号 | 任意 | `cancelled`（优先于 `completed-with-failures`） |
| 无 `experiment.json`（仅预检） | 0 / 非 0 | `completed` / `failed`（原语义不变） |
| 无 `exit.json` | — | 跟随进程判定，`unknown` 仍是 `unknown`；`reportOutcome` 仍如实带出归档结论 |

文案直接用行数：「N 行未通过（共 M 行）」。逐行统计读不到时用「`completed` + 非零退出码」
这一 CI 语义兜底识别有未通过行，此时只说「有未通过行」不报行数——不把兜底说成归档的明写事实。

验证：`pnpm typecheck` 通过；`apps/api/src/launches.test.ts` **44 项全通过**，新增真值表 6 项
与两条经真实启动链路的用例（复用真实 supervisor，把退出事实改写成 `code=1` 再写入归档，
覆盖「48 通过 / 7 未通过 → 已完成但有未通过行」与「`state=failed` → 仍为失败」）。
**未重启任何服务**：执行中的实验已装载旧代码，新结论需重启 API 后才生效。

前端契约（交给 web-launch，task-4）：`merged.reportOutcome` 取值为
`'running' | 'completed' | 'completed-with-failures' | 'cancelled' | 'failed' | null`，
与 `merged.verdict` 并列；`verdict` 新增取值 `completed-with-failures`，
`verdictText` 需补这一项。本次未改 `apps/web/**`。

## 2026-09-27 sdk profile 补齐 mimo（与网页可选项对齐）

用户在 `~/.dsh/profiles/web/cordis.patch.yml` 的 `llm-pi-ai` providers 里加了 mimo
（`apiKeyEnv: MIMO_API_KEY`，模型 `mimo-v2.6-flash` / `mimo-v2.6-pro`）。网页能选到，
但本项目自动作答用的是 `BENCH_DSH_PROFILE=sdk`，而 sdk 的补丁层只有 stepfun——
同一台机器上「网页」与「自动作答」的可选模型因此差一个供应商。

改动（**本机 DSH 配置，不属于仓库**）：`~/.dsh/profiles/sdk/cordis.patch.yml` 的
`- id: llm-pi-ai` providers 段追加与 web 完全相同的 mimo 声明（同 apiKeyEnv / api /
baseURL / 模型 / 思考等级）。凭据仍在 `~/.dsh/.credentials.yaml` 的 refs 里，补丁层只补
声明、不复制密钥。改动前备份：同目录 `.backup-20260927-105825`。

实测（未调用模型、未联网）：`discoverDshModels` 在 `sdk` 与 `web` 下都返回 **9** 个
供应商且同名同模型，`sdk -> mimo -> [mimo-v2.6-flash, mimo-v2.6-pro]`。仓库内文档同步：
`docs/quick-start.md`「把订阅渠道装进 sdk profile」第二步补上 pi-ai provider 档案这一半，
owning Note [pi-ai provider 档案](notes/implemented/feature/2026-09-27-pi-ai-provider-profiles.md)
就地更新，写明两个 profile 的 pi-ai 声明必须同名同模型。

未做：没有改本项目代码（worker 本就动态读补丁层），没有把 `.env` 的作答模型切到 mimo，
也没有调用任何真实模型或裁判。

## 2026-09-27 单题失败不再中止整轮；超时与 check 不通过判 0

一次 55 题实验（stepfun + 并行度 3）只跑完 **4 题**就 failed，其余 51 题停在 pending。
报告里唯一的问题是 `initialize timed out after 10000ms waiting for dsh profile \"sdk\"`。

三个缺陷叠加：
1. **DSH 的 initialize 超时默认 10 秒**，是按单进程估的；并行同时拉起多个 DSH 进程时不够。
2. **单题失败中止整轮**——任何一题抖动都让实验 failed。
3. **超时留成待定**——该行没有 evaluation，总分保持待定。

修复：`initializeTimeoutMs` 按并行度放大（作答与裁判共用同一个常量）；单题失败记为该题失败**并继续**；
超时/未完成仍走进验证按 0 分计；漂移改为记录并继续（`comparisonGroups` 本就拒绝合并漂移分数）。

另：**check 不通过直接判 0**（原先按通过项比例给部分分，实测 ARCH-04 因此拿到 79.58 总分）。
质量分仍由裁判独立评，只把可用验证分归零。

**报告页「继续测评」点了没反应**的原因：轮询只在列表里已有 `state: 'running'` 报告时启动，
而续跑发起后报告仍是旧状态，界面不会自己进入轮询。现在发起续跑即进入轮询，
并显示「续跑中」标签，落定后给出结论。

**发布前注意**：现在「有分数的报告」更常见，看分数时必须同时看 `classification` 与 `reasons`——
0 分可能来自 check 不通过或超时，原因写在那一行上。

本轮验证：`pnpm check` exit 0（**380 项**）、`pnpm test:e2e` **9 项**通过。

## 2026-09-27 模型目录补齐 pi-ai 的 provider 档案（stepfun 出现）

用户在「模型」列表里看不到 **stepfun**（`step-5-preview`）。根因**不是** profile 选错：

DSH 的 base bundle 把 pi-ai 适配器以**休眠**方式挂载——
「mounted dormant: zero routes (and no extra models in the picker) until a `llm-pi-ai:`
settings section supplies provider profiles」（`bundle/base/cordis.patch.yml:120`）。
插件已加载，但**没有 provider 档案就注册 0 条路由**。

而目录探测原先只 `context.plugin(piAdapter)`、**不传 config**，于是 stepfun 在任何 profile
下都不出现——实测 sdk 与 web 返回**完全相同**的 7 个供应商。

修复：worker 读 profile 补丁层 `cordis.patch.yml`，取出 `- id: llm-pi-ai` 的 `config`，
装载时传给 pi 适配器。**解析放在 worker 内**（它本就在 DSH 的模块解析上下文里），
因此 YAML 解析只有一处实现，不新增项目依赖。父进程只传补丁层路径。

结果：`discoverDshModels(sdk)` 供应商 7 → **8**，出现 `stepfun -> step-5-preview`；
`GET /api/config/models` 同样能看到。反向验证：不透传 config 时新增用例立刻失败。

**本机配置改动**（不属于仓库）：`~/.dsh/profiles/sdk/cordis.patch.yml` 追加了
`- id: llm-pi-ai` 的 providers 段（原备份 `.backup-20260927-005926`）。

本轮验证：`pnpm check` exit 0（**379 项**）、`pnpm test:e2e` **9 项**通过。

## 2026-09-26 测评并行：259 分钟 → 约 87 分钟（3 路）

用户反馈「测试时间太久了」。实测 55 题耗时 **259 分钟**，分解：作答 120 分钟（46%），
容器验证 + 两轮裁判 + 归档 139 分钟（54%）。主循环逐条串行，三类工作从不重叠。

**新增 `--concurrency <1-16>`**（默认 1 = 原串行行为逐字不变）：固定大小 worker 池，
3 路可让作答、容器验证与裁判评分重叠。网页「发起测评」表单也有「并行度」输入框。

估算（作答与验证/评分都重叠）：2 路约 130 分钟、**3 路约 87 分钟**、4 路约 65 分钟。

改动的四个要点：
1. 停止语义由 `break` 改为停止标记——并行时在飞行的行必须收尾，不能半截。
2. 落盘改唯一临时名 + Promise 链串行，否则并发写互相覆盖、rename 乱序。
3. 落盘链**有界**：返回前排空再关闭。少了这步会在调用方清理目录后抛 `ENOENT` 未处理拒绝。
4. 隔离前提本就成立（独立 workspace / 唯一容器名 / 独立 DSH 会话 / 每题独立裁判实例），未改动评分路径。

**一处自我纠正**：我起初判定「裁判适配器内的队列是跨题瓶颈」并据此征询了用户；
查清该实例是**每题新建**后，队列只序列化同一题的两轮，并非跨题瓶颈，故未改它。

**直接证据**：测试记录「同时在飞」峰值——串行 1、3 路 3，且 3 路墙钟显著更短。
本轮验证：`pnpm check` exit 0（**377 项**）。

## 2026-09-26 续跑实测完成：55/55 无待定

续跑按钮的**真 bug 已修**：按钮只发实验标识（这是对的——续跑不该让用户重选题目与等级），
但 plan 仍按界面缺省值构造，与报告里的 55 题/ptc/high 不符，`--resume` 的配置核对**拒绝了自己**，
所以界面点了没反应。现在续跑的 plan **取自报告里的 settings**。

修完后的真实续跑（`exp-2026-09-26T11-21-31-129Z-32e16e34`）：复用 46 行、重跑 9 行，
9 条问题题全部拿到分数，**55/55 已落定、0 待定**：

| 题 | 续跑前 | 续跑后 |
| --- | --- | --- |
| GRAPH-04 | 待定 | 93.63 |
| STATE-01 | 待定 | 97.6 |
| STATE-03 | 待定 | 96.55 |
| INT-HARNESS | 出错 | 95.11 |
| INT-SUB | 未作答 | 93.36 |
| INT-VERIFIER | 未作答 | 93.23 |
| INT-TRADING | 未作答 | 98 |
| INT-WEB | 未作答 | 95.51 |
| INT-PY | 未作答 | 96.54 |

**续跑暴露的第二个真 bug**：9 条全好、55/55 已落定，`state` 却是 `failed`，`issues` 一条
「未找到作答：run-…/attempt-…」。原因是续跑只为新跑的行建 run 记录，复用行的 run 数据在
上一次 scratch 里（已清理），而汇总会拿报告里**全部**带 evaluation 的行去 `summarizeRuns`。
修复：续跑开始时把既有归档**解回**本次 scratch（`restoreComparisonEvidence`），并校验路径与摘要。

本轮验证：`pnpm check` exit 0（**376 项**）、`pnpm test:e2e` 9 项通过；解回逻辑做了反向验证。

## 2026-09-26 续跑与重试：一次 55 题实验的三种失败

用户跑完 55 题，截图显示 1 题「出错」、多题「待定」。诊断出**三个互相独立**的原因：

| 现象 | 根因 | 修复 |
| --- | --- | --- |
| INT-HARNESS 出错，整轮 `state=failed` | `persist()` 用裸 `renameSync`，Windows 上文件被占用即 `EPERM` | 改名带重试（EPERM/EACCES/EBUSY/ENOTEMPTY） |
| GRAPH-04 / STATE-01 / STATE-03 待定 | 模型在中文字符串里写裸 ASCII 引号，JSON 被截断，整轮判决作废 | 适配器对无效响应重试一次；`calls` 只在成功时自增 |
| INT-SUB / INT-VERIFIER / INT-TRADING / INT-WEB / INT-PY 未作答 | 运行中止后从未执行 | `--resume <id>` 只补跑未完成行 |

**新增 `--resume <id>`**：复用已落定的行，只重跑 phase 非 done、或 total 为 null 的行。
配置（供应商/模型/预设/等级/重复次数）必须与既有报告一致才允许续跑，否则拒绝——不同配置的分数不可合并。
证据归档在续跑时**合并**，不覆盖：落定行的 `evidenceRefs` 指向旧 scratch，覆盖会让它们悬空。

**一个容易写错的判据**：「已落定」不能只看 `phase === 'done'`。待定行的 phase 同样是 `done`，
只按 phase 判断会把它们当已完成跳过，待定就永久留在报告里。必须要求**拿到数值总分**。

**网页新增「续跑未完成的 N 条…」按钮**（报告中心）：N 按同一判据统计，两步确认，结果提示在页面级。
对真实失败报告实测显示「续跑未完成的 9 条」，与逐行核对的 9 条一致。

**真实报告核对**：对 `exp-2026-09-26T11-21-31-129Z-32e16e34`（55 行、failed）套用落定判据，
续跑复用 46 行、重跑 9 行，用户截图里需要修的 9 个题 **9/9 覆盖、零遗漏**。

本轮验证：`pnpm check` exit 0（**368 项**）、`pnpm test:e2e` **9 项**通过。

## 2026-09-26 评分：两轮评审不同即取平均；报告中心增加总体评价

用户实测 12 题，出现 **1 个待定（LSP-01）**，要求「取消人工复核部分，2 次不同就采用平均值」，并补上「平均总分评价」。

**LSP-01 为什么待定**：它的两轮评审是 100/100/100 与 78/80/80，差异 22 分超过旧的 20 分阈值，触发 `needsHumanReview`；调用方据此**整份丢弃**两轮结果，评审分缺失 → 质量分与总分一起待定。它两轮都是有效判决，不是失败。

**改动**：
- `compareReviews` 不再因分歧置 `needsHumanReview`；两轮不同直接给出平均，差异只逐维记录在 `differences` 与 `reasons` 里供复核参考。
- 「两轮不可比」与「两轮分数不同」分开：前者（配置指纹、服务端返回模型、DSH 运行时或预设指纹不一致、两轮门槛结论不同）记入 `comparabilityWarnings`，**分数照样取平均**但保留告警并写进 notes。只有「两轮都判不可判」才真正没有可平均的东西。
- 顺带修一处遗留：`compareReviews` 判断「两轮是否可能跨越门槛」用的是四维时代的固定 `0.125`，删维后每维满分是 `qualityPointsPerDimension`（`50/3`）；改用该常量后系数从 0.225 修正为 0.300，否则门槛交互判断低估 1.33 倍。

**真实数据验证**：把 LSP-01 现场的两轮判决喂给新逻辑，`needsHumanReview=false`、平均 89/90/90，不再作废。按静态 100/100/100 合成后，该题由「待定」变为 **96.90/100**，落在其余 11 题（94.83–99.50）的同一区间。

**报告中心新增「总体评价」**：平均总分、中位总分、最低/最高、已评分/待定条数、低于 70 分条数。关键规则是**待定项不参与平均**——把 `total: null` 当成 0 会把「还不知道」误报成「很差」（同一份数据会从 97.27 掉到 89.17）。待定条数单独显示，并在提示里说明它们不参与平均。

**反向验证**：把 `packages/evaluation/src/index.ts` 里落地评审分的条件从 `unjudgedEverywhere` 改回「`needsHumanReview` 即作废」，`evaluation.test.ts` 的「三维齐备」用例立刻失败（`expected null to be 88`）——正是 LSP-01 当时的表现；恢复后通过。（我第一次的「反向验证」改错了行：那条只影响 `reasons` 文本，不影响作废决策，属于无效验证，已改为在真正的判定点上做。）

本轮验证：`pnpm check` exit 0（**364 项**）、`pnpm test:e2e` **9 项**通过。

## 2026-09-26 网页清理记录与报告：移入回收目录，不删除

用户要求「在对应的界面增加清理记录和清理报告的按钮」。三处界面都加了：**报告中心**清理实验报告、**运行记录**清理单次作答、**发起测评**清理启动记录（账本）。

**核心取舍：移动而不是删除。** 这些目录是评测证据——报告里有 `experiment.json`、`report.md`、`evidence.json.gz` 与逐条作答记录，运行记录里还有冻结快照与全部评分证据，删掉不可恢复。清理统一把条目移进该根目录下的 `.trash/`，列表立刻干净，误删仍可手动移回。界面与接口的措辞都是「移入回收目录」。

**实现只用 `renameSync`。** 仓库明令禁止递归删除（会穿过 junction 抹掉链接指向的真实目录）。`renameSync` 既不跟随链接也不递归删除，因此结构上不存在这个风险；收尾清空目录用 `rmdirSync`，它拒绝删除非空目录。

**四道护栏，任一不过即整笔拒绝**（且在移动任何东西之前报错）：相对路径规范（非空、非绝对、无 `..`）、目标存在、`lstat` 不是符号链接或 junction、`realpath` 仍落在真实根目录之内。拒绝链接是刻意的——把 junction 移进回收站虽然只移动链接本身，但之后「清空回收目录」时的递归删除会穿过它抹掉真实目录。

**必须同步维护索引**：运行记录列表先读 `index.json` 再逐个读目录，若留着指向已移走目录的条目，`readJson` 会抛错导致**整个运行记录列表打不开**，幂等键也会仍被认为已用过。新增 `RunStore.forgetMissing()` 在清理后丢弃目录已不存在的条目。

**拒绝清理尚未落定的东西**：运行中的 attempt（`active` 有条目）与未落定的启动记录都拒绝——账本是对账依据，移走会让 sweeper 失去依据、进程失管。三个列表扫描都跳过 `.trash`，否则清理过的条目会重新出现。

### 过程中修掉的两个真实缺陷

1. **清理请求根本到不了服务端**：前端在无请求体的 DELETE 上带了 `content-type: application/json`，Fastify 以 `400 FST_ERR_CTP_EMPTY_JSON_BODY` 拒绝。浏览器里表现为「清理失败（400）：Bad Request」。新增无体的 `authHeaders()`（只带令牌）给所有 DELETE 使用。**我的进程内测试当时没带这个头，所以第一次是假通过**——是 e2e 抓出来的。
2. **清理后看不到结论**：被清理的报告立刻从列表消失，明细区随之换成空状态，而结论提示当时渲染在明细区里，用户永远看不到自己刚做的事成功了没有。改为渲染在列表之外。

### 顺带修正上一轮的遗留

上一轮移除性能维度时，从示例夹具 `examples/assessment.json` 删掉了 `demo-benchmark`，使 `tests/e2e/workbench.spec.ts` 里「4 类证据」的断言失效。`pnpm check` 不跑 e2e，所以它逃过了那次验收。已改为按夹具长度断言，不再写死魔法数字。

本轮验证：`pnpm check` exit 0（**364 项**，28 个文件）、`pnpm test:e2e` **9 项**通过。清理护栏有反向验证——去掉 `lstat` 的符号链接判断后该用例失败，说明护栏是承重的。

## 2026-09-26 评分口径：移除性能维度，质量分改由三维构成

用户要求「缺的那一维度取消了」——把 `performance` 从代码质量评分中移除，四维变三维。

**为什么该维注定缺分**：本项目的受控验证成本配对实测测量的是**验证链路耗时**（含启动与断言成本），不是候选代码本身的性能，用它给候选打分名不副实；而 55 题中 **0 题**有独立的 `benchmark.ts` 性能负载。该维因此必然缺证据，而 `composeQuality` 要求四维齐备才出总分——一个度量不到候选性能的维度把总分永久锁死。

**关键约束：删维不得缩小刻度。** 质量分恒为 50 分（与可用验证各占一半）。每维满分改为由维度个数推导（`qualityTotalPoints / 维度个数` = `50/3`），而不是把 12.5 改成别的常数——增删维度时 50/50 基线自动保持。

**保留采集**：配对实测仍会跑并写入 `benchmark-samples.json`。它作为发布校准需要的环境事实与参考/候选对照证据依然有价值，只是不再产生维度分。

**改动范围**：`packages/contracts`（权重、三个维度形状、新增刻度常量）、`packages/core`（`composeQuality`/`scoreAssessment` 改用推导刻度、客观证据统一为 `static`）、`packages/judge`（`sampleVerdict`、`compareReviews`）、`packages/evaluation`（裁判提示词改为三维、DSH 与 HTTP 两条链一致）、`packages/executor`（评审形状落盘）、`scripts/score-rehearse.ts`。裁判提示词必须同步改——否则会继续索要一个不再评分的维度。

**端到端实测**：`pnpm score:rehearse` 输出三维 91/86/95 → 质量 **45.33/50**、总分 **95.33/100**、门槛 true；`packages/executor` 落盘用例实测三维齐备时 `quality=44`、`total=84.67`（此前因缺 performance 恒为 null）。

**顺带修掉一个测试隔离缺陷**：`apps/api/src/app.test.ts` 的正式运行用例没有隔离仓库根 `.env`，而 `.env` 含 `BENCH_JUDGE_DSH_*`，于是该用例真的去调用模型裁判——同一用例在不同运行分别给出 39.63 与 null 两种分数，且单跑耗时 63 秒。改为注入空配置后确定性通过，耗时降到 1.2 秒。全量测试从 64 秒降到 28 秒。

本轮验证：`pnpm check` exit 0（**358 项**，27 个文件全过）。缺证据仍然保持待定——删维不是「缺测变完整成绩」，三维中任一侧证据缺席时该维为 `null`、总分待定。

## 2026-09-26 DSH 0.1.7 同步：预设挂载、目录发现与直达入口

DSH 升级到 0.1.7-rc.2 后有三处破坏性重构，本项目已同步适配，并修掉一个被掩盖的既有缺陷。

**预设挂载**：旧路径 `packages/preset/agent-presets/**` 已删除，真实作答会直接 `ENOENT`，而 `pnpm dsh:compare --check` 仍报「预检通过」（假通过）。现改为读 `packages/bundle/web-app/presets/<id>.patch.yml` 并把整份 YAML 作为第二个 launch patch 层交付（含 `!!js` 标签，JSON 层无法承载）；注册表入口改为 `packages/preset/agent-preset-registry/lib/index.js`，其 Config 只剩 `default`。两个必须显式处理的事实：预设声明行与 bridge 并发激活，直接 mount 会随机拿到空列表，故轮询 `list()` 并先查 broken；「创造」预设依赖两个宿主行，缺任一个启动即失败。`--check` 现在校验预设挂载前置条件，缺资产即 exit 1。

**目录发现**：`packages/settings/settings-file` 已改为 `packages/settings/settings`（`FileSettingsProvider` 全库不存在，新服务要求注入 `profileContext`/`configEditor`）。查询**不再装载 settings 宿主插件**——适配器不需要它即可注册路由；适配器改为具名导出模块，按模块命名空间交给 cordis；DeepSeek 入口移到 `llm-deepseek-api-key`。订阅渠道插件声明注入 `settings`，缺该服务会永远停在 pending 且不报错，现提供**不带 register** 的同形状接缝（带 register 会让插件改用空的进程内作用域），并把真实 home 的 `storages/*-models.json` 复制进临时 home（凭据不复制）。本机实测 7 个供应商、26 个模型：deepseek-official、antigravity(12)、kimi-code(4)、command-code、workbuddy-subscription、codex-chatgpt(6)，含各自声明的思考等级。

**预设枚举**：读 `presets/*.patch.yml` 解析 id/name/order，无需启动 DSH 运行时；探测失败时前端回退内置四项并显示原因。只枚举文件里声明的预设，不冒充运行期注册的那些。

**失败可诊断**：此前探测失败一律回落成「请手工填写」，真实原因被外层 catch 吞掉，DSH 漂移与「没安装」无法区分。现在 worker 的 stderr 保留有界片段，父进程用分类器压成结构性事实（缺失资产路径 / 无法解析的模块 / 装载失败的插件）再进 warning，并提示需同步适配。异常原文不回传——插件异常可能带凭据；第一版直接被既有的不泄漏用例拦下。

**`.env` 遮蔽（既有缺陷）**：API 的 dev 脚本曾带 `--env-file-if-exists`，把 `.env` 载入 `process.env`，于是每个键遮蔽自己——配置页签「保存即生效」实际失效，界面还满屏误报「被系统环境变量覆盖」。现由 ConfigProvider 自己读文件；真实 OS 变量仍优先并仍被正确标注。新增 `start-web.cmd` / `pnpm start:web` 非交互直达网页（缺 `.env` 时明确报错，不静默失败、不写文件）。

本轮验证：`pnpm check` 通过（348 项测试，含新增守卫用例）、`pnpm test:e2e` 7 项通过；四个预设经真实 DSH 运行时逐个挂载成功（`observedPresets` 分别等于请求值，旧实现为 ENOENT）；缺失预设资产的 DSH root 上 `--check` exit 1（旧实现 exit 0）。仍未做真实模型调用，评分与发布校准继续待定。

## 2026-09-26 网页成为完整操作入口：报告中心、配置面板与受控发起测评

网页新增三个页签（共六个：题目目录、评分预览、运行记录、报告中心、发起测评、配置）。**报告中心**只读列出报告根下一层的实验报告，展开逐条作答阶段、阶段统计、进度日志与清理状态，并可下载 `report.md`/`experiment.json`/`evidence.json.gz`；损坏报告仍列出并写明原因，不会被静默跳过。**配置面板**分「作答 / 裁判 / 目录与预算」三组写入项目 `.env`，保存分两步（先看待写清单、确认后才落盘），密钥字段永不回显，保存后本进程立即按新值工作、**无需重启 API**；`BENCH_RUN_DIR` 与 `BENCH_DSH_ROOT/HOME/PROFILE`、`BENCH_IMAGE`、`BENCH_IMAGE_DIGEST`、`BENCH_PROFILE` 只读并给出原因，写入路径也真的拒绝。**发起测评**默认「仅预检」（`check: true`，不调用模型），真实作答需二次确认并显示计划总作答次数。

实验子进程不被 API 持有：链路是 `API --spawn(detached)--> scripts/experiment-supervisor.ts --spawn--> scripts/dsh-compare.ts`。supervisor 做自登记握手、子进程执行前的令牌与租约授权屏障、5 秒心跳（租约 30 秒）、持有并终止整棵进程树、子进程退出时原子写退出事实、代理取消。展示语义由纯函数 `mergeState(experimentState, recordState, exitFact, cleanupState)` 唯一决定：四个事实互相独立，无退出事实且租约过期时报 `unknown`（不推断为失败），清理只认 `experiment.json` 的明写值，`pending` 一律「清理未知，可能残留」。sweeper 每 10 秒对账一次并在 API 启动时先跑一次；`GET /api/experiments` 是纯读，不写账本。

`.env` 读写迁到新包 `packages/config`（`@fsa/config`），`packages/evaluation` 新增 DSH 模型目录与预设/权限标签导出。本轮 `pnpm check` 通过 332 项测试（27 个测试文件）及严格类型、目录一致与生产构建；`pnpm test:e2e` 7 项通过（含 config-panel 3 项、report-center 2 项）。实测确认仓库根 `.env` 全程未被创建、`GET /api/config` 响应不含任何密钥值、无令牌 `POST /api/config` 返回 401。

已知限制如实记录：Windows 上取进程启动时间依赖 PowerShell `Get-CimInstance`，负载高时可能超时，此时归属降级为 `unconfirmed`（取消路径另有「心跳仍在租约内」作为独立证据）；Windows 上几乎不会报「已确认无残留」，`taskkill /t` 之后无法排除脱离进程组的后代，因此刻意保守报 `unknown`；未先配好 `BENCH_DSH_ROOT/HOME` 时网页改不了 `BENCH_JUDGE_*` 字段（`validateConfigPatch` 会退回不认 `BENCH_JUDGE_DSH_*` 的 HTTP 裁判校验，返回 400），真实部署先跑 `pnpm start` 的正常路径不受影响；报告中心目前只扫描单个报告根，多报告根登记与跨根历史保留属后续阶段；真实模型端的端到端取消未验证（需要真实额度），测试全程使用假脚本。详见 [网页操作入口 Note](notes/implemented/feature/2026-09-26-web-config-and-launch.md) 与 [报告中心 Note](notes/implemented/feature/2026-09-26-experiment-report-api.md)。

## 2026-09-16 订阅渠道进入 DSH 模型目录

DSH 模型目录发现现在按 BENCH_DSH_PROFILE 读取该 profile 的 dsh.profile.bundles，把 DSH 安装目录之外的本地插件包（订阅渠道）装进目录子进程再枚举 provider/model，因此 ChatGPT 订阅、Command Code、Kimi Code 等会出现在启动向导与 pnpm bench judge-setup 的供应商列表里；插件装载失败只丢该插件的路由并提示手工填写，不影响其余目录。查询仍然禁网、禁子进程、禁读 .credentials*/.env*，文件写入被收窄到本次查询的临时 DSH home（插件把凭据物化在 $DSH_HOME 下），真实 home 只读并在查询后整体回收。未初始化或非法的 profile 名直接返回手工输入提示。

本轮离线验证：dsh-catalog.test.ts 12/12；真实本机读取（未调用模型、未联网）在 profile=web 下得到 deepseek-official / antigravity / kimi-code / command-code / codex-chatgpt，profile=sdk 下与改动前一致只有 deepseek-official；tsc --noEmit 通过，全量 pnpm check 见下。订阅渠道是否可用仍取决于用户在该 profile 里是否已登录，目录只列路由、不验证凭据与额度。订阅渠道插件声明注入 webServer，sdk profile 默认不挂该服务、插件会整体停在 pending；把插件装进 sdk 后还必须在 profiles/sdk/cordis.patch.yml 补一个 loopback webserver（port 0），两步都已写入 docs/quick-start.md。详见 [订阅渠道目录 Note](notes/implemented/feature/2026-09-16-dsh-subscription-channel-catalog.md)。

## 2026-09-15 裁判模型的 DSH 供应商/模型设置过程

新增裁判模型的设置流程：环境补齐向导在 DSH 目录就绪时，改用与作答模型相同的本地目录发现（`discoverDshModels`）列出供应商、按关键词过滤模型、从模型声明的思考等级中选择，并补齐每轮输出上限、单轮超时与提示版本；目录不可用时手工输入。新增独立命令 `pnpm bench judge-setup`，可随时重设裁判模型：读取当前 `.env`、显示现有 DSH 评分 Agent、重新选择、列出待写字段，确认 `y` 后才落盘；启动菜单新增“设置裁判模型”入口。全程不调用模型、不请求网络。

`.env` 写入器新增显式 `replace` 选项：默认仍只补缺失/空值（向导行为不变），只有独立命令在确认后覆写列出的 `BENCH_JUDGE_DSH_*`/`BENCH_JUDGE_PROMPT_VERSION`，其它键、注释与 CRLF 保持原样；多行引号值等无法安全定位的赋值直接拒绝写入。已有但无效的非空值会被重新询问，不再因“已填写”而放行。详见 [裁判模型设置 Note](notes/archived/feature/2026-09-15-dsh-judge-model-setup.md)。

本轮离线验证：`tsc --noEmit` 通过；`env-file.test.ts`、`judge-dsh-setup.test.ts`、`judge-setup.test.ts`、`env-setup.test.ts` 共 40/40 通过；`launcher.test.ts` 新增入口用例通过（仅有既存的 `spawnSync EPERM` 沙箱失败）。未调用模型或裁判。

## 2026-09-15 评分判决协议中断与缺失评分修复

最新 CACHE-04 实验（`187fb412`）执行与性能采样通过、功能分 50，但第 2 轮评分判决未过 `ReviewVerdict` 协议校验，四维评审分缺失使质量分与总分继续待定，且失败轮原始响应被丢弃、报告不写原因。已修复三处：平台自有字段 `cost`/`reviewedAt` 改由平台注入（不再要求模型回显）；模型附带的装饰字段与重复证据引用按记录式归一化处理，写入 `normalizations` 与执行说明，四维分数与证据引用仍严格校验；`JudgeProtocolError` + `explainReviewVerdict` 保留失败轮 `roundId`、原始响应（≤64 KiB）与字段路径，落盘为 `review-round-<n>-error.json`，`review-error.json` 增加 `roundId`/`issues`，报告对这类行输出「待定原因」。

历史实验目录不改写；要拿到质量分必须用同一作答（`bench review`）或重新运行实验。两轮独立判决的规则未变：任一轮不通过仍保持质量分待定，不得补分。详见 [协议中断诊断 Note](notes/archived/bug-fix/2026-09-15-dsh-judge-protocol-diagnostics.md)。

本轮离线验证：`tsc --noEmit` 通过；`dsh-judge.test.ts` 7/7（含 3 项新增）。

## 2026-09-15 DSH 评分启动错误修复

归档实验 `b71463a5-468d-4250-900d-c6de8bf03ad8` 的 Linux 检查与性能采样均通过；失败根因为评分桥接插件访问 `ctx.tools` 时漏声明 `tools` 注入，随后超长错误堆栈又使 `notes` 超过协议限制。现已修复注入声明，并将超长说明完整保存为 `execution-notes.json`、摘要保持在协议长度内。33 项评分/执行专项测试及本地假 SSE 的真实 DSH SDK 两轮评分通过（未调用外部模型）。旧实验报告保留原样；重新运行同一命令即可取得新评分。

## 2026-09-15 评分待定排查

已核对本机 `.env`：DSH 评分为 `command-code / deepseek/deepseek-v4.1-flash`、思考等级 `high`、`minimal` 评审预设，两轮使用独立 session；`pnpm bench judge-config` 通过。评分响应解析已兼容 JSON 前后的简短说明或 Markdown 围栏，仍严格校验协议身份和证据引用。`pnpm dsh:compare --check --provider command-code --model deepseek/deepseek-v4.1-flash --preset ptc --reasoning high --tasks CACHE-04` 在 Docker Desktop Linux 引擎可访问时通过；若终端提示 `docker_engine` 或 `.docker/config.json` access denied，应先使用有权限的用户启动 Docker Desktop，并确认 Docker context 为 `desktop-linux`。修复提交为 `64e07d3`，已推送公开仓库。

## 最新交付：DSH 评分 Agent 已接入质量链

`createQualityProvider()` 现在默认使用 `createDshJudgeFromEnvironment`，不再自动路由到 HTTP 裁判。评分 Agent 每轮创建独立 DSH session，采用 review-only 无工具预设，严格校验 JSON、题目/运行身份、版本和证据引用；两轮需保持 DSH 版本、预设指纹和模型路由一致。评分模型通过 `BENCH_JUDGE_DSH_PROVIDER`、`BENCH_JUDGE_DSH_MODEL`、`BENCH_JUDGE_DSH_REASONING_EFFORT`、`BENCH_JUDGE_DSH_MAX_TOKENS`、`BENCH_JUDGE_DSH_TIMEOUT_MS` 配置。`BENCH_DSH_ROOT/HOME/PROFILE/WORKSPACE_PERMISSION` 沿用作答 DSH 配置，未知用量记为 null。评分超时、无效响应或回收失败继续保持质量分待定，不生成假分数。

本轮离线验证：`dsh-judge.test.ts` 与 `evaluation.test.ts` 共 6 项通过；未调用真实模型。评分模型可以与作答模型相同，但仍是不同 session。真实 DSH 供应商认证和正式评分校准仍需用户另行运行，不能把离线结果当作模型成绩。

更新：2026-09-14。本文件描述当前状态；历史 M0/M1 Note 保留当时事实，不用于推断当前完成度。

## 最新交付：DSH 工作区权限与报告路径

DSH 自动比较新增 `BENCH_DSH_WORKSPACE_PERMISSION` / `--workspace-permission`，支持 `read-only`、`workspace-write`（默认，建议代码题使用）和 `danger-full-access`。运行时通过 DSH 公开的 `DSH_PERMISSION_MODE` 环境变量传给 SDK；每题独立工作区作为边界，权限写入 `experiment.json` 并显示在 `report.md`。快速启动和首次 `.env` 配置均可选择，完整访问会显示警告。报告默认位于 `data/experiments/<时间戳>-<随机ID>/`，结束时打印 `report.md`、`experiment.json`、`evidence.json.gz` 的绝对路径；`BENCH_DSH_REPORT_DIR` 或 `--output` 可更改父目录。相关记录见 [DSH 权限 Note](notes/implemented/feature/2026-09-15-dsh-workspace-permission.md) 与 [报告位置 Note](notes/implemented/feature/2026-09-14-report-location-output.md)。本轮未调用真实模型/裁判。

用户已授权继续完成项目和安装 Linux 依赖。工作目录：`C:/Users/A/Documents/ChatGPT/Forever_Skywalker_AI_Benchmark`。七个来源仓库只读；接手先检查 git status，保留当前改动，不重新初始化。

用户已自行重启Windows，固定Linux容器已配置并验收。实际模型评测仍暂停；不会因环境就绪自动调用真实裁判。

## 最新交付：快速配置 .env

`pnpm start`/`start.cmd` 在缺少 `.env` 或关键字段时先进入环境配置：生成本地 API 访问令牌，选择提交/运行目录和 Linux 或本机档案，复用已记录的固定镜像，补齐 DSH 项目/home/报告路径，并用本地校验器收集裁判供应商、端点、模型、隐藏令牌、思考参数和预算。已有非空环境变量、`.env` 注释/未知键和 DSH 原配置保留；OS 非空同名变量优先。令牌不进入普通提示、命令参数或报告，确认前不写文件，取消/放弃保存不会落盘；保存后新环境只传给本次及其子进程，不隐式改写当前 `process.env`。

裁判表单支持8家原生供应商及 OpenAI-compatible，参数检查复用 `judgeConfigFromEnvironment`/`createEnvironmentJudge`，没有网络请求或真实模型调用。DSH 本地目录读取仍只返回 provider/model/已声明思考等级；没有目录或额外 profile 时保留手工输入。快速配置实现、保存并发保护、密钥终端行为见 [环境配置 Note](notes/implemented/feature/2026-09-14-env-setup.md)、[裁判表单 Note](notes/archived/feature/2026-09-14-judge-setup.md) 和 [终端 Note](notes/implemented/feature/2026-09-14-terminal-secret-input.md)。

本轮最终 `pnpm check` 通过247项测试、严格类型、55题目录与生产构建；配置相关聚焦测试38项。此前快速启动实测仍有效，新增环境配置测试使用系统临时目录和虚构令牌，未读取或修改用户真实 `.env`，未调用模型/裁判。

## 最新交付：终端分步启动

新增 `pnpm start` 和 Windows 根目录 `start.cmd`。向导依次选择供应商/模型、DSH预设、思考等级、题目、预算和报告目录；最后展示组合次数、裁判状态与可复制命令，默认仅预检。还可导出外部作答、提交完成作答、启动网页/API或检查Linux环境。外部作答默认导出到仓库外的 `Documents/BenchAnswers`；不改写.env、原DSH配置或评分规则。

DSH目录读取调用已安装DeepSeek/Pi-ai适配器的本地接口，返回provider/model和声明的思考等级，不调用远程目录或模型。额外插件/profile覆盖有明确手工输入入口。未声明等级默认default；同名模型按供应商隔离。完整操作见 [快速启动](quick-start.md)，实现与限制见 [向导Note](notes/implemented/feature/2026-09-14-interactive-launcher.md) 和 [本地目录Note](notes/implemented/feature/2026-09-14-dsh-local-model-catalog.md)。

本轮 `pnpm check` 215项测试、严格类型、55题目录和构建通过。真实Windows终端选择标准/PTC × off/high，CACHE-04共4次计划，最终仅预检通过；模型调用0。外部导出实跑、项目外调用start.cmd并q退出通过，临时验证目录已清理。未变更题包或网页/API行为，不重复全量题目和浏览器验证；下方202项为上一轮交付。

## 最新交付：55题全量工程质量复核

逐题审查55题后改善32题、澄清4题、保留19题。新版任务强化异步生命周期、持久事务/崩溃恢复、多资源并发、插件发布回滚、增量图和有界流式投影；基础题保留作退化门槛。原有及新增83个近似错误修复均有对应版本和补丁哈希的有效检出记录。逐题版本、理由和证据见 [全量审查矩阵](reviews/2026-09-14-full-task-quality-audit.md) 与 [机器矩阵](../catalog/task-quality-audit.json)。

固定Linux分18题及37题两批复验，55/55通过；55个起始缺陷精确检出，参考/替代110次均50/50。PERF-03/04新增专用主路径负载各参考/替代一次，共4/4通过；不是正式配对性能校准。最终 `pnpm check` 202项、严格类型/目录/构建通过，本轮端到端2项通过。原始记录与逐题结果见 [最新Linux验收](trials/2026-09-14-full-quality-linux-validation.md)。下方旧题版本、检查数和历史“待强化”项不覆盖本节最新结论。

新增 [从启动到看报告](quick-start.md)：Docker负责Linux评分；`dsh:compare`自行启动DSH SDK；`pnpm dev`只负责网页/API；不用DSH则export给编程AI后submit。`--all`选全部55题，`--provider`与`--model`联合确定供应商和模型；同名模型不跨供应商匹配。`--reasoning default`省略DSH思考参数，适用于未声明等级的模型，与明确传off不同；原默认off/high保持。独立审查及修复见 [默认思考参数Note](notes/implemented/bug-fix/2026-09-14-dsh-provider-default-reasoning.md)。

全部任务仍fixture-ready，真实模型/裁判调用0；83个错误变体不是83次AI作答，实际模型通过率、难度和评分阈值继续待校准。根变更记录见 [全量工程质量Note](notes/implemented/testing/2026-09-14-full-engineering-task-quality.md)。本轮按用户授权提交并推送公开仓库，保留已有预览标签。

## GitHub 公开预览

用户已授权全部推送并明确选择公开仓库： [Aa728848/Forever_Skywalker_AI_Benchmark](https://github.com/Aa728848/Forever_Skywalker_AI_Benchmark)。首个预览标签为 `v0.1.0-preview.1`，保留 master 与既有历史；[发布说明](releases/v0.1.0-preview.1.md) 明确评分和难度尚待校准。

发布检查补齐被通用 dist/ 忽略的153个固定 YAML 运行时文件。Git导出的干净目录已通过198项检查、2项界面/API端到端及INT-WEB三向验证；.env、依赖安装目录、本机运行产物不发布。审查和验证依据见 [发布 Note](notes/implemented/process/2026-09-14-github-preview-publication.md)。

## 最新交付：DSH 自动模式比较

用户追加要求现已接入：裁判 `.env` 思考等级说明与两轮映射回归；DSH 标准/PTC/极简/创造真实预设（`standard/ptc/minimal/cordis`），与 `--model`、`--reasoning` 独立设置；`--output` / `BENCH_DSH_REPORT_DIR` 指定报告父目录。比较使用独占临时 RunStore，最终只保留 Markdown、experiment.json 和带哈希的压缩证据，报告校验落盘后清理本次工作区、会话/缓存/附件和评分中间数据。历史共享运行目录与原 DSH 配置不删除；回收或写报告失败保留现场并明确标记。

预设通过 SDK 公开 patch 和 Agent preset 作用域接口在首个模型请求之前挂载，实际选择事件必须核对。已使用真实 DSH 对本机假 SSE 服务检查四种预设均完成且工具集不同，没有外部模型请求；最终 `pnpm check` 198项及类型/目录/构建通过，Windows新命令预检通过。详细命令与清理边界见 [DSH 自动对比](dsh-comparison.md)，验收见 [Agent Note](notes/implemented/feature/2026-09-14-dsh-presets-and-report-cleanup.md)。下方185项为上次交付历史。

新增 `pnpm dsh:compare --model <模型ID>`，通过本地同版 DSH TypeScript SDK 自动导出独立工作区、建立新会话、指定思考等级、等待完成、提交 Linux 验证与质量评分，并保存逐次记录与模式对比表。默认 CACHE-04、Off/High 各一次，可选题目/等级/重复数。`--check` 不启动 DSH 或调用模型，见 [使用说明](dsh-comparison.md)。

仅明确 completed 触发评分；失败/超时/取消与未启动项保留，缺测不补分，环境/裁判漂移拒绝均分，核心和集成分开。费用和供应商实际返回版本未取得，保持缺失。DSH SDK profile 不自动复刻 Web profile；运行时关闭不等于所有脱离工具进程已回收。

本轮 `pnpm check` 通过185项测试及类型/目录/构建；DSH真实SDK模块导入与Linux镜像预检通过，只有模拟作答回归，无真实模型请求。DSH供应商认证、实际作答及独立裁判仍需用户启动后验收；不要把此自动化入口写成已跑出真实模型成绩。记录见 [Agent Note](notes/implemented/feature/2026-09-14-dsh-mode-comparison.md)。

## 最新验收：Linux环境已就绪

固定镜像与.env配置已完成，API健康检查为runProfile=linux-container、isolatedExecution=true。网络、非root、只读、CPU/内存/PID、超时/取消/OOM回收5项实际验收通过；PERF-04专用负载18次容器测量通过，模型调用0。

全量55题三种实现首次54/55通过；GRAPH-04发现测试构造超大断言差异导致OOM，已保持完整20,000节点语义做最小修复，针对复跑1/1通过。最终覆盖55/55，参考与替代110次均50/50，55个起始缺陷准确检出。修复与失败记录均保留，见 [Linux验收报告](trials/2026-09-14-linux-container-validation.md)。另修复了执行记录对Docker扩展参数的32项限制，原始题目命令限制保持不变。

当前阻塞已从容器环境移除；剩余是真实模型/裁判试跑以及静态、性能与难度发布校准，用户尚未启动这些操作。下方“172项测试”等属于上一批对应版本验收。

## 最新交付：裁判配置与题目质量

- 裁判支持8供应商和旧兼容入口，按实际模型校验思考/采样/输出参数，保存固定参数指纹与usage；`pnpm bench judge-config`仅做本地配置检查，不调用模型。说明及官方来源见 供应商参数（已删除）。
- 两轮参数或服务返回模型不一致会转待复核；不同裁判参数/版本的作答不能混入同一汇总。
- API-04/GRAPH-04升级0.2.0，分别新增真实SQLite跨进程任务协议，以及批次依赖图与诊断发布一致性。两题共6种近似错误修复全部由预声明目标检出，工具为 `pnpm task:mutants <ID>`。
- 题库审查发现部分原高难题实际偏局部，不能把三向通过当作难度证明；仍有待强化题列在 [质量审查](task-quality-review.md)。规模保持48核心+7集成，全部仍为fixture-ready。
- 最新 `pnpm check` 通过172项测试及类型/目录/构建，`pnpm test:e2e` 2项通过；两题受控回归参考均50/50。详见 [本轮验收](trials/2026-09-14-judge-and-task-quality.md)。下方131项及55题报告属于前一批对应版本的历史验收。

## 当前状态

| 范围 | 已交付 | 剩余验收 |
| --- | --- | --- |
| 核心题库 | 48 道完整题包；五组证据、Windows与固定Linux三种实现验收通过 | 难度与规则校准 |
| 来源集成 | 7/7 固定提交模块集成；来源许可/哈希、Windows与Linux三种实现验收通过 | 发布校准 |
| 完成/执行 | CLI/API 完成、冻结、执行、评分、回收与修订；Linux真实边界5项通过；作答会话按 `data/provider-profiles.json` 注入供应商层 | 真实模型作答与独立裁判验收 |
| 质量评分 | TS/Python/F# 静态事实；真实性能配对；两轮独立 DSH 评分 Agent、预算、证据、人工复核 | 用户配置 BENCH_JUDGE_DSH_*；真实评分 Agent 和静态/性能阈值校准 |
| 中文面板 | 五个页签：目录、提交与记录（运行记录 + 外部作答提交 + 四级汇总）、报告中心（实验列表/明细/四产物下载）、配置面板（.env 掩码读写、保存即时生效）、发起测评（仅预检默认 + supervisor 托管 + 取消）。**评分预览页签已于 2026-09-29 删除**（展示的是固定样例分），**供应商页签同日删除** | 随改动运行端到端测试；真实模型端的取消尚未验证 |
| Linux | Engine29.7.2/Linux、固定镜像四运行时、5项边界、55题三种实现及性能链均通过 | 固定环境上的发布校准 |

fixture-ready 不等于 ready。缺客观或评审证据时总分保持 null；本机为 local，未满足发布门槛的容器结果为 rehearsal；脚本演练不是模型成绩。

## 本轮修复

- 幂等提交、活跃执行、重启恢复与冻结摘要统一；查询最新完成修订，下载证据验证路径和哈希。
- Node 采用独立测试进程、恢复受信公开检查；重复 ID、异常退出、超时/OOM 和输出超限不能用 PASS 日志绕过。
- 本机历史不再显示为正式成绩；API realpath 校验阻止 junction 越过提交根目录。
- 静态分析读取冻结源码；两轮评审材料一致；性能保留两次预热及七轮配对，不挑最佳样本。
- API-02/03、CONC-02、LIFE-04、STATE-04、THR-01/03、PERF-02/04 补足幂等、字节流、会话、真实线程/进程、DOM 和测量行为。
- 新题及 API-04/GRAPH-04 曾缺功能分组，已补真实检查；manifest 和 trial 增加完整 50/50 门禁。
- 生成器拒绝覆盖既有包；失败仅回滚本次新目录。

## 验收与继续执行

```powershell
Set-Location -LiteralPath 'C:\\Users\\A\\Documents\\ChatGPT\\Forever_Skywalker_AI_Benchmark'
git status --short --branch
pnpm install --frozen-lockfile
pnpm check
pnpm test:e2e
pnpm trial --all
pnpm score:rehearse
```

平台类型/目录/131 项测试/生产构建、2 项浏览器端到端和真实性能配对链路均已通过。48/48 核心与 7/7 集成的参考可用分全部 50/50，缺陷均被声明检查检出，见 [55 题最终验收报告](trials/2026-09-14-full-fixture-audit.md)。`data/trials/2026-09-14T10-00-09-173Z` 是发现空评分组的首次审查记录，其结论已由后续回归取代，保留用于解释修复。

修改题目先冻结契约并提升版本，再跑 `pnpm task:verify <ID>`。必须起始缺陷在预声明项失败、参考与不同实现全部通过，才能标 fixture-ready。不能为了通过而删除失败项。改 catalog 后运行 `pnpm catalog:docs`。

## Linux 接续

用户已重启，Docker Linux引擎与固定镜像已就绪，详情见 [container-setup.md](container-setup.md)。日常使用 `pnpm container:status`、`pnpm container:verify` 与 `pnpm container:trial --all --alternatives`；不要每次评测都重建镜像。构建会更新.env的执行档案，保留裁判与访问令牌。

最终不可变image ID已保存在data/container/runtime.json，完整环境元数据及汇总在同目录；镜像含Node/.NET/Python/Chromium。没有容器即失败，不回退宿主。网络、CPU/内存/PID和回收已有真实验收，修改执行器后用container:verify重新确认。

## 裁判与发布校准

本项目 .env 已创建并配置本地访问令牌、提交目录和运行目录；DSH 评分 Agent 使用共用 DSH home 的供应商凭据，模型字段由用户填写。`BENCH_MEASURE_PERFORMANCE=1` 已启用；评分 Agent 配置完成后 submit 自动采集客观证据并调用两轮 DSH 评分，既有作答用 `bench review ... --measure` 追加修订。人工复核不覆盖历史。

PERF-02/03/04 有专用负载，其它题测完整验证成本并包含启动/断言开销。内部计时/RSS仅作诊断，外部阶段时间用于配对。性能比值和静态规则尚未发布校准，不能自动标正式成绩。

发布需真实正确/错误作答、固定容器噪声样本、裁判一致性和人工作答结果。没有这些证据时保持待校准。

## 模块与约束

| 位置 | 责任 |
| --- | --- |
| packages/contracts、core | 协议、50/50、等级与配对测量纯计算 |
| packages/catalog、tasks | 元数据、manifest、白名单导出、三向验证 |
| packages/runs、executor | 身份、快照、幂等、执行、回收、修订与报告 |
| packages/static、judge、evaluation | 静态事实、HTTP 裁判、证据组合与汇总 I/O |
| apps/cli、api、web | 操作入口和中文查询面板 |
| tasks/core、tasks/integration、graders | 对 AI 发布的题目包与受信验证资产 |

平台按单机单写者使用，不让多个 API/CLI 同时写同一个目录。容器中的隐藏检查仍可被候选读取；F#/Python 同进程检查与内部采样不能宣称防恶意篡改；本机候选拥有当前用户权限。哈希和标签不代替实际隔离。

非平凡变更在同批提交中附 [中文 Agent Note](notes/README.md)，写命令、结果和限制。未取得真实容器/裁判/校准证据，不把整个项目标为正式发布完成。
