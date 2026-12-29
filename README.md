# Forever Skywalker AI Benchmark

基于真实全栈工程任务的 AI 开发能力评测平台：核心题覆盖 12 个能力域，另有独立报告的来源仓库集成题。成绩只来自受控执行，满分 100（[评分标准](docs/scoring.md)）。

平台已实现导出独立工作区、完成提交、幂等冻结、受控执行、性能配对采样（只留档，不计分），以及中文报告与四级汇总。代码质量分与模型裁判已于 2026-11-19 移除。**题目包通过不等于正式发布**：难度与规则校准尚未完成。各题状态见 [题目目录](docs/task-catalog.md)。

接手先读 [交接执行文档](docs/handoff.md)。相关设计：[需求](docs/requirements.md)、[评分标准](docs/scoring.md)、[架构](docs/architecture.md)、[Linux 配置](docs/container-setup.md)、[来源与许可](docs/source-projects.md)。

第一次使用先看 [从启动到看报告](docs/quick-start.md)：说明 Docker、DSH 与网页分别何时启动，以及供应商 ID 和模型 ID 如何填写。

快速启动：Windows 双击根目录 `start.cmd`，或在终端运行 `pnpm start`。缺少 `.env` 或关键配置时，先引导补齐运行环境与 DSH 目录，令牌输入隐藏，确认后保存并立即生效。随后按阶段选择供应商、模型、DSH模式、思考等级、题目、预算和报告目录；最后可选择仅预检或实际测评，也支持导出/提交其他AI作答和启动网页。

题目审查、泄题清理与加难记录见 [题目质量审查](docs/task-quality-review.md)；实际模型区分度和难度标签仍须真实作答校准。

## 启动

需要 Node 24.14.1、pnpm 11.24.0；F# 题需要 .NET SDK 10，Python 集成题需要 Python 3。浏览器题使用 BENCH_BROWSER_EXECUTABLE 或本机 Edge/Chromium。

```powershell
pnpm install --frozen-lockfile
pnpm check
pnpm dev
```

中文面板：`http://127.0.0.1:4317`，API：`http://127.0.0.1:4318`。面板可筛选题目、查看实际检查和时间线、下载证据、选择每题一次作答生成四级汇总。端口冲突不会接管其他服务。

## 同一 DSH 下的专项优化 A/B

只比较同一模型的专项执行策略关闭（A）和开启（B）。使用 SDK、同一插件构建、相同预设与题目、相同思考档和时间上限。保留订阅线路、缓存配置、通用工具与安全护栏，不是卸载插件或比较其他 Agent。普通 `dsh:compare` 不变。

```powershell
# 默认只预检，不调用模型。换成你实际有额度的供应商和模型。
pnpm dsh:ab --target kimi-code/k3.2-flash --tasks CACHE-04 --reasoning high --check
# 同线路多模型；不同线路则重复 --target 供应商/模型。
pnpm dsh:ab --provider workbuddy-subscription --model kimi-k3.2-flash,deepseek-v4.1-flash --tasks CACHE-04,FE-04 --reasoning high --check
# 明确开始真实作答：下例一题两次，会消耗额度。
pnpm dsh:ab --target kimi-code/k3.2-flash --tasks CACHE-04 --reasoning high --run --experiment-id kimi-pilot
```

- 先运行 `pnpm dsh:doctor`。SDK profile 需安装已构建、支持实验接口的订阅插件。维持现有固定 Linux 评分镜像。预检只验证本地资产、画像、SDK 和镜像，不证明远端路由、额度或运行时已成功挂载。`--check` 与 `--run` 不能同时使用。
- 默认 standard 预设、default 思考、工作区可写、每题 20 分钟、每请求 16,384 Token。若全局脚手架为 minimal，先手动调回 adaptive/full；Direct + adaptive 不启用某些认知提醒。`--preset`、`--reasoning`、`--minutes`、`--max-tokens` 统一作用于两组。
- 计划作答数 = 模型数 × 题数 × `--repeat` × 2。默认串行；`--concurrency 3` 可并行跑三个模型（允许 1–8），每个模型内仍串行，每轮交换 A/B 顺序。默认最多授权 12 次，超过须显式给 `--max-answers`；这不是 API 请求数上限。`--all` 选全题库，建议先跑小样本。同一批只放思考档兼容的模型。
- 两组均关闭顾问。`--no-timeout` 取消整题限时（不能与 `--minutes` 同用），仍保留人工取消、SDK 初始化、单次请求和评分阶段的保护。
- `--qoder-context` 仅适用于全 Qoder 计划。它对同一批模型指定相同的目标窗口，并与 `--max-tokens` 一起在 SDK 启动时核对。`--check` 不验证实际窗口；若模型窗口不同，请分批指定或省略 `--qoder-context` 使用线路默认值。指定值与实际值不符时，该模型不会作答。实验不会修改日常配置，也不保证上游接受全部输出长度。
- 并发预检示例（假设两个模型均支持 50 万窗口）：`pnpm dsh:ab --provider qoder --model Kimi-K3.2-Flash,GLM-5.4 --tasks FE-04 --reasoning high --no-timeout --concurrency 2 --qoder-context 500000 --max-tokens 131072 --check`。改为 `--run` 才会开始 4 次作答。
- 默认输出 `data/model-ab/<实验名>/ab.md` 和 `ab.json`，`m1-r1-baseline` 等子目录保留原始实验、报告和归档。`--output` 可更换报告根目录。续跑用原命令将 `--experiment-id` 换成 `--resume`，保留 `--run`；已结算分数复用，未结算行可能再次消费额度。遇到目录占用、未安全清理或构建变更，先检查现场，不要覆盖旧结果。
- 只比较实际路线、预设、策略回执、评分环境一致的完整配对，按模型与赛道分别汇总 B−A。超时、缺测与无效样本单列；先看覆盖率，不把少数完成样本当作整体提升。`sourceHead` 只是本地源码参考，不代表工作树干净；实际实现以 SHA-256 为准。
- Token 只加总已提交助手消息的明确计数；字段缺报显示未知，不估算账单。工具诊断限主会话，读同一文件同一区间不一定冗余；校验只认支持的直接命令和明确退出码，恢复指同命令同工作目录从失败变为成功。诊断不参与评分。

Flash 长推理专项先做同预算预检，不自动增加预算。示例选择前端交互、长会话性能和故障恢复，分别检查两档，每档 12 次计划作答；须核对线路、套餐和实际窗口后才考虑付费运行。

```powershell
pnpm dsh:ab --target deepseek-official/deepseek-flash --target kimi-code/k3.2-flash --tasks FE-04,PERF-04,STATE-04 --max-tokens 131072 --reasoning high --check
pnpm dsh:ab --target deepseek-official/deepseek-flash --target kimi-code/k3.2-flash --tasks FE-04,PERF-04,STATE-04 --max-tokens 131072 --reasoning max --check
```

配对效率同时给出首个前台校验的通过数/有回执数、耗时 P95、上报推理量均值和每通过一题的用量（含配对内失败样本，缺报或无人通过时未知）。首检不是评分器首稿通过率。逐题交付诊断保留未配对行，区分真实输出达限、空答、正常停止却留下截断标记和进展治理截流。未公开的计费推理不能从文字长度反推。

## 提交与评分

在 DSH 中比较同一模型的思考等级，可用一个命令自动导出、作答、提交和生成对比报告：

```powershell
pnpm dsh:compare --model <你在DSH使用的模型ID>
```

默认标准预设、CACHE-04、Off/High 各一次，只用于检查流程。`--all` 选择全部题目；`--provider <供应商ID>` 与 `--model <模型ID>` 联合选择模型，同名模型可来自不同供应商。四预设统一思考等级可用 `--presets "standard,ptc,minimal,cordis" --reasoning high`；`--preset ptc` 选择一种，`--output <报告目录>` 指定报告位置。`--check` 仅预检，不调用模型。作答使用本机 DSH SDK，评分使用固定 Linux 容器内的受控验证。报告和压缩证据保存校验后清理本次独占临时数据，详情见 [DSH 自动对比](docs/dsh-comparison.md)。

```powershell
pnpm bench list
pnpm task:export CACHE-04 data/submissions/cache-demo
# 让 AI 在导出目录中按照 TASK.md 完成修改
pnpm bench submit CACHE-04 data/submissions/cache-demo --key cache-demo-1 --reason agent-completed --measure
pnpm bench runs
pnpm bench status <runId> <attemptId>
pnpm bench report <runId> <attemptId> --format markdown
pnpm bench summary <作答选择JSON>
```

选择文件为 `[{"runId":"实际运行ID","attemptId":"实际作答ID"}]`。不自动挑最高分，不混合不同环境；缺测等级和完整核心总分保持 null，集成题单列。

复制 `.env.example` 为本项目 `.env`。`--measure` 或 `BENCH_MEASURE_PERFORMANCE=1` 启用两次预热、七轮参考/候选配对，只留档、不计分。令牌不进入候选环境或报告。

API 完成入口是 `POST /api/runs`，需配置 BENCH_SUBMISSIONS_DIR、BENCH_RUN_TOKEN，并发送 x-bench-token。CLI 直接拥有本机运行目录写权限；不要同时用多个平台进程写同一运行目录。

## 验证与环境

```powershell
pnpm task:verify CACHE-04
pnpm task:mutants API-04
pnpm trial --all
pnpm score:rehearse
pnpm browsers:install
pnpm test:e2e
pnpm container:status
pnpm container:build
pnpm container:verify
pnpm container:trial --all --alternatives
pnpm dsh:doctor
```

DSH 或插件升级后先跑 `pnpm dsh:doctor`：只读本地，逐项核对本项目对 DSH 的九个运行期资产路径、当前 profile 的 bundle 组成、预设注册表行归属与关键包解析，并汇总需要同步适配的条目。配套流程见项目 skill `.dsh/skills/dsh-upgrade-sync/SKILL.md`。

`task:verify` 检查缺陷、参考和替代实现；`trial` 还要求参考获得 100/100。`score:rehearse` 演示受控执行到百分制成绩的完整链路。真实本机结果为 local，未校准容器结果为 rehearsal，不能更换标签冒充正式成绩。

用户已重启，Docker/WSL及固定运行镜像已配置；项目.env已选择Linux档案。实际网络/资源/回收5项与性能采样链通过，见 [容器手册](docs/container-setup.md) 和 [Linux验收报告](docs/trials/2026-09-14-linux-container-validation.md)。运行阶段不下载镜像或回退为宿主运行。

## 维护

`catalog/tasks.json` 是元数据源，`pnpm catalog:docs` 生成文档。非平凡变更附中文 [Agent Note](docs/notes/README.md)。运行证据在忽略的 data/，Web 示例预览单独存 SQLite，二者不是同一种成绩。

来源仓库只读取材，集成题保留固定提交的模块副本、许可证及哈希；副本集成测试不代表七个原产品的完整测试已通过。
