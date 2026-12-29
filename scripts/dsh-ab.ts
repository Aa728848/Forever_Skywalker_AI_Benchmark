import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { repositoryRoot } from '../packages/tasks/src/index.ts';
import { tasks } from '../packages/catalog/src/index.ts';
import { probeContainerRuntime, requirePinnedImage } from '../packages/executor/src/index.ts';
import { checkDshInstallation, checkDshPresetAssets, isShippedDshPreset, resolveDshPreset } from '../packages/evaluation/src/dsh.ts';
import { validateComparison } from '../packages/evaluation/src/dsh-comparison.ts';
import { subscriptionPresetDigest } from '../packages/evaluation/src/dsh-catalog.ts';
import { cleanupComparisonScratch, createComparisonScratch } from '../packages/evaluation/src/comparison-artifacts.ts';
import { inspectModelBuild } from '../packages/evaluation/src/model-trial.ts';
import { armOptions, runAb, type AbPlan } from '../packages/evaluation/src/model-ab.ts';

const help = `只对比同一 DSH 下的模型专项执行优化。默认仅预检，只有 --run 会真实作答。
pnpm dsh:ab --target kimi-code/k3.2-flash --reasoning high --tasks CACHE-04 --check
pnpm dsh:ab --provider workbuddy-subscription --model kimi-k3.2-flash,deepseek-v4.1-flash --tasks CACHE-04,FE-04
--target 供应商/模型 可重复；或用 --provider 和 --model（逗号分隔多个模型）。
--preset 默认 standard；--reasoning 默认 default；--repeat 默认 1 轮；--tasks 默认 CACHE-04，或 --all。
--minutes 默认 20；--no-timeout 取消整题倒计时；--max-tokens 默认每次请求 16384；--no-measure 关闭性能采样。
--concurrency 同时作答的模型数（1–8，默认 1），单模型串行；--qoder-context 指定 Qoder 工作窗口并同步每请求输出上限。
--output 报告根目录；--experiment-id 新实验名；--resume 已有实验名（须原参数和 --run）。
--max-answers 一次授权作答数上限，默认 12；仅 --run 执行，每组各一份独立报告。`;

async function main() {
  const str = { type: 'string' } as const, flag = { type: 'boolean' } as const;
  const { values: v } = parseArgs({ options: {
    target: { ...str, multiple: true }, provider: str, model: str, tasks: str, all: flag, repeat: str, preset: str,
    reasoning: str, minutes: str, 'max-tokens': str, 'no-measure': flag, output: str, 'max-answers': str,
    concurrency: str, 'qoder-context': str, 'no-timeout': flag,
    'experiment-id': str, resume: str, check: flag, run: flag, help: flag,
  } });
  if (v.help) { console.log(help); return; }
  if (process.env.BENCH_LAUNCH_RECORD?.trim()) throw new Error('A/B 套件只接受独立 CLI 启动。');
  if (v.run && v.check) throw new Error('--check 与 --run 互斥。');
  if (v.resume !== undefined && (!v.run || v['experiment-id'] !== undefined)) throw new Error('续跑只接受 --resume 实验名和 --run。');
  if (v.all && v.tasks !== undefined) throw new Error('--all 与 --tasks 互斥。');
  if (v.target && (v.provider !== undefined || v.model !== undefined)) throw new Error('--target 不能和 --provider/--model 混用。');
  const provider = v.provider ?? process.env.BENCH_DSH_PROVIDER;
  const routes = v.target ?? (provider && v.model ? v.model.split(',').map(model => `${provider}/${model.trim()}`) : []);
  if (!routes.length || new Set(routes).size !== routes.length) throw new Error('请明确指定不重复的 --target 供应商/模型。');
  const taskIds = v.all ? tasks.filter(task => task.status !== 'designed').map(task => task.id) : (v.tasks ?? 'CACHE-04').split(',').map(id => id.trim());
  const rounds = Number(v.repeat ?? '1'), limit = Number(v['max-answers'] ?? '12');
  const modelConcurrency = Number(v.concurrency ?? '1');
  if (!Number.isSafeInteger(modelConcurrency) || modelConcurrency < 1 || modelConcurrency > 8) throw new Error('模型并发须为 1–8。');
  if (v['no-timeout'] && v.minutes !== undefined) throw new Error('--minutes 与 --no-timeout 互斥。');
  if (v.minutes !== undefined && !(Number(v.minutes) > 0)) throw new Error('无限时长请明确使用 --no-timeout。');
  if (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 20 || !Number.isSafeInteger(limit) || limit < 1) throw new Error('轮数须为 1–20，作答上限须为正整数。');
  const id = v.resume ?? v['experiment-id'] ?? `ab-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id)) throw new Error('实验名应为 1–64 位字母、数字、下划线或连字符。');
  const output = resolve(v.output || join(repositoryRoot, 'data', 'model-ab'));
  const directory = join(output, id);
  if (!v.resume && existsSync(directory)) throw new Error('报告目录已存在，拒绝覆盖：' + directory);
  const dshRoot = resolve(process.env.BENCH_DSH_ROOT || join(homedir(), 'Documents', 'deepseek-harness'));
  const dshHome = resolve(process.env.BENCH_DSH_HOME || process.env.DSH_HOME || join(homedir(), '.dsh'));
  const preset = resolveDshPreset(v.preset ?? 'standard');
  const installation = checkDshInstallation(dshRoot);
  const sdk = await import(pathToFileURL(installation.sdkPath).href) as { DeepSeekHarness?: unknown };
  if (typeof sdk.DeepSeekHarness !== 'function' || !existsSync(dshHome)) throw new Error('DSH SDK 或本地目录未就绪。');
  const plan: AbPlan = {
    dshVersion: installation.version, targets: [], rounds, preset, reasoning: v.reasoning ?? 'default',
    modelConcurrency,
    ...(v['qoder-context'] === undefined ? {} : { qoderContextWindow: Number(v['qoder-context']) }),
    common: { dshRoot, dshHome, profile: 'sdk', workspacePermission: 'workspace-write', taskIds,
      timeoutMs: v['no-timeout'] ? 0 : Number(v.minutes ?? '20') * 60_000, maxTokens: Number(v['max-tokens'] ?? '16384'),
      image: process.env.BENCH_IMAGE ?? '', imageDigest: process.env.BENCH_IMAGE_DIGEST ?? '', measurePerformance: !v['no-measure'] },
  };
  checkDshPresetAssets(dshRoot, [preset]);
  if (!isShippedDshPreset(preset) && !subscriptionPresetDigest(plan.common, preset)) throw new Error(`SDK 未安装运行期预设 ${preset}。`);
  console.log(`DSH ${plan.dshVersion} · sdk · ${preset} · ${plan.reasoning} · 专项执行 OFF / ON`);
  for (const route of routes) {
    const i = route.indexOf('/');
    if (i <= 0 || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(route.slice(0, i)) || route.length > 320 || route.trim() !== route || !route.slice(i + 1).trim() || /[\x00-\x1f]/.test(route)) throw new Error('目标格式：供应商/模型。');
    const pair = { provider: route.slice(0, i), model: route.slice(i + 1) };
    const plugin = await inspectModelBuild({ ...plan.common, ...pair });
    const target = { ...pair, plugin };
    validateComparison(armOptions(plan, target, 'baseline', directory));
    plan.targets.push(target);
    console.log(`  ${route} → ${plugin.family} · 插件 ${plugin.version} · SHA-256 ${plugin.build.slice(0, 12)}`);
  }
  const total = taskIds.length * routes.length * rounds * 2;
  console.log(`${routes.length} 模型 × ${taskIds.length} 题 × ${rounds} 轮 × 2 组 = ${total} 次作答。${plan.common.timeoutMs ? '每题 ' + plan.common.timeoutMs / 60_000 + ' 分钟' : '整题不限时'}，每请求 ${plan.common.maxTokens} Token。`);
  console.log(`模型并发 ${Math.min(routes.length, modelConcurrency)}，模型内串行；上下文 ${plan.qoderContextWindow ?? '线路默认'}；顾问关闭。`);
  if (plan.targets.some(t => t.plugin.family === 'deepseek-v41-flash' || t.plugin.family === 'kimi-k32-flash')) {
    if (plan.common.maxTokens <= 16384) console.warn('长推理评测：当前输出预算可能在交付前耗尽。请核对线路上限，按需显式设置相同 --max-tokens；不会自动提高用量。');
    if (preset === 'direct') console.warn('直通预设在自适应模式下不注入专项提示，请核对两组实际策略。');
  }
  if (!plan.common.image || !plan.common.imageDigest) throw new Error('未配置固定 Linux 镜像。');
  const scratch = createComparisonScratch();
  try {
    const probe = { captureDir: join(scratch.directory, 'preflight'), timeoutMs: 5000 };
    requirePinnedImage(probeContainerRuntime(probe), plan.common.image, plan.common.imageDigest, probe);
  } finally { cleanupComparisonScratch(scratch); }
  if (total > limit) {
    const warning = `计划超过 ${limit} 次，实际运行须显式设置 --max-answers ${total} 或缩减目标。`;
    if (v.run) throw new Error(warning);
    console.warn(warning);
  }
  if (!v.run) { console.log('预检通过；未启动作答，模型调用：0。未验证账户、额度、运行时配置或远端可用性。'); return; }
  mkdirSync(output, { recursive: true });
  const controller = new AbortController();
  const stop = () => controller.abort(new Error('作答已停止。'));
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  console.log('报告目录：' + directory);
  try {
    const groups = await runAb(plan, directory, !!v.resume, { signal: controller.signal, onProgress: message => console.log(message) });
    console.log('配对报告：' + join(directory, 'ab.md'));
    if (groups.some(g => g.drift || g.paired < g.planned)) process.exitCode = 1;
  } finally { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); }
}

main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
