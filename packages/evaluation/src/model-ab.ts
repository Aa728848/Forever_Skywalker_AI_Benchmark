import { requireTask } from '@fsa/catalog';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { comparisonGroups, runDshComparison, validateComparison, type ComparisonServices, type DshComparisonOptions, type DshComparisonReport, type ComparisonRow } from './dsh-comparison.ts';
import type { ModelBuild, TrialArm } from './model-trial.ts';
import type { DshPreset } from './dsh.ts';

export interface AbTarget { provider: string; model: string; plugin: ModelBuild }
export interface AbPlan {
  dshVersion: string;
  targets: AbTarget[];
  rounds: number;
  modelConcurrency?: number;
  qoderContextWindow?: number;
  preset: DshPreset;
  reasoning: string;
  common: Pick<DshComparisonOptions, 'dshRoot' | 'dshHome' | 'profile' | 'workspacePermission' | 'taskIds' | 'maxTokens' | 'timeoutMs' | 'image' | 'imageDigest' | 'measurePerformance'>;
}

export function armOptions(plan: AbPlan, target: AbTarget, arm: TrialArm, outputDirectory: string): DshComparisonOptions {
  const contextWindow = plan.qoderContextWindow;
  if (contextWindow !== undefined && (target.provider !== 'qoder' || !Number.isSafeInteger(contextWindow)
    || contextWindow < 32_000 || contextWindow > 1_000_000 || plan.common.maxTokens >= contextWindow)) {
    throw new Error('--qoder-context 只适用于 Qoder；须为 32000–1000000 且大于每请求输出上限。');
  }
  return { ...plan.common, provider: target.provider, model: target.model, modes: [plan.reasoning], presets: [plan.preset],
    repeats: 1, concurrency: 1, outputDirectory, modelTrial: { ...target.plugin, arm,
      ...(contextWindow === undefined ? {} : { qoder: { contextWindow, maxTokens: plan.common.maxTokens } }),
    } };
}

function identity(plan: AbPlan, target: AbTarget, arm: TrialArm, row: ComparisonRow) {
  const solver = row.solver, proof = solver?.modelReceipt;
  if (!solver || !proof || proof.advisorEnabled !== false || proof.qoder?.contextWindow !== plan.qoderContextWindow
    || (proof.qoder && proof.qoder.maxTokens !== plan.common.maxTokens)) return null;
  const request = solver.requestedModel, actual = solver.observedRoutes[0];
  if (proof.build !== target.plugin.build || proof.launcher !== target.plugin.launcher || proof.family !== target.plugin.family
    || proof.arm !== arm || proof.execution !== (arm === 'optimized') || solver.dshVersion !== plan.dshVersion
    || row.preset !== plan.preset || row.mode !== plan.reasoning || row.taskVersion !== requireTask(row.taskId).version
    || solver.requestedPreset !== plan.preset || solver.observedPresets.length !== 1 || solver.observedPresets[0] !== plan.preset
    || request.provider !== target.provider || request.model !== target.model || solver.observedRoutes.length !== 1
    || actual?.provider !== target.provider || actual.model !== target.model || request.maxTokens !== plan.common.maxTokens
    || request.reasoningEffort !== (plan.reasoning === 'default' ? null : plan.reasoning)) return null;
  return JSON.stringify([solver.presetFingerprint, proof.mode, proof.anchor, proof.runaway, proof.openCache, proof.flashCache]);
}

function metrics(row?: ComparisonRow) {
  if (!row) return null;
  return { sessionId: row.sessionId, phase: row.phase, finish: row.solver?.finishReason ?? null,
    classification: row.evaluation?.status.classification ?? null, score: row.evaluation?.status.scoring.total ?? null,
    durationMs: row.solver?.durationMs ?? null, diagnostics: row.solver?.diagnostics ?? null, receipt: row.solver?.modelReceipt ?? null };
}

export function assessPair(plan: AbPlan, target: AbTarget, taskId: string, round: number, a?: ComparisonRow, b?: ComparisonRow) {
  const baseline = metrics(a), optimized = metrics(b);
  const facts = { provider: target.provider, model: target.model, taskId, track: requireTask(taskId).track, round, baseline, optimized };
  const exclude = (reason: string) => ({ ...facts, delta: null, reason, fingerprint: null });
  if (!a || !b) return exclude('未成对');
  if (a.taskId !== taskId || b.taskId !== taskId || a.sessionId === b.sessionId) return exclude('题目或会话异常');
  if (a.phase !== 'done' || b.phase !== 'done' || a.solver?.finishReason !== 'completed' || b.solver?.finishReason !== 'completed') return exclude('未正常完成');
  const key = identity(plan, target, 'baseline', a);
  if (!key || key !== identity(plan, target, 'optimized', b)) return exclude('模型、构建、预设或配置漂移');
  if (!a.evaluation?.environmentKey || a.evaluation.environmentKey !== b.evaluation?.environmentKey) return exclude('评分环境缺失或不同');
  if ([a, b].some(r => r.evaluation?.status.classification === 'infrastructure-error')) return exclude('评分基础设施异常');
  if (!Number.isFinite(baseline?.score) || !Number.isFinite(optimized?.score)) return exclude('缺少分数');
  return { ...facts, delta: Math.round((optimized!.score! - baseline!.score!) * 100) / 100, reason: null, fingerprint: key + a.evaluation.environmentKey };
}

type Pair = ReturnType<typeof assessPair>;
const mean = (values: number[]) => values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length * 100) / 100 : null;

export function summarizePairs(pairs: Pair[]) {
  const valid = pairs.filter(p => p.delta !== null);
  const drift = new Set(valid.map(p => p.fingerprint)).size > 1;
  const usable = drift ? [] : valid;
  const armMetrics = (arm: TrialArm) => {
    const rows = usable.map(p => p[arm]!);
    const tokens = rows.map(r => r.diagnostics?.observedTokens?.totalTokens ?? null).filter((n): n is number => n !== null);
    const durations = rows.map(r => r.durationMs).filter((n): n is number => n !== null && Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
    const passed = rows.filter(r => r.classification === 'passed').length;
    const firstChecks = rows.map(r => r.diagnostics?.tools?.firstCheckPassed).filter(x => typeof x === 'boolean');
    const reasoning = rows.map(r => r.diagnostics?.observedTokens?.reasoningTokens).filter((n): n is number => n != null);
    const sum = tokens.reduce((a, b) => a + b, 0);
    const complete = rows.length > 0 && tokens.length === rows.length && Number.isSafeInteger(sum);
    const timed = rows.length > 0 && durations.length === rows.length;
    return { score: mean(rows.map(r => r.score!)), durationMs: timed ? mean(durations) : null,
      p95Ms: timed ? durations[Math.ceil(durations.length * 0.95) - 1]! : null, passed,
      firstChecksPassed: firstChecks.filter(Boolean).length, firstCheckSamples: firstChecks.length,
      totalTokens: complete ? mean(tokens) : null, tokenSamples: tokens.length,
      reasoningTokens: reasoning.length === rows.length ? mean(reasoning) : null,
      tokensPerPass: complete && passed > 0 ? Math.round(sum / passed) : null };
  };
  return { planned: pairs.length, paired: usable.length, drift,
    baseline: armMetrics('baseline'), optimized: armMetrics('optimized'),
    delta: mean(usable.map(p => p.delta!)), wins: usable.filter(p => p.delta! > 0).length,
    ties: usable.filter(p => p.delta === 0).length, losses: usable.filter(p => p.delta! < 0).length };
}

const show = (n: number | null | undefined) => n == null ? '—' : String(n);
const cell = (v: string) => v.replace(/[|\r\n]/g, ' ');

function publish(directory: string, plan: AbPlan, pairs: Pair[], state: string) {
  const sets = new Map<string, Pair[]>();
  for (const p of pairs) {
    const key = JSON.stringify([p.provider, p.model, p.track]);
    if (!sets.has(key)) sets.set(key, []);
    sets.get(key)!.push(p);
  }
  const groups = [...sets.values()].map(items => {
    const { provider, model, track } = items[0]!;
    return { provider, model, track, ...summarizePairs(items) };
  });
  const markdown = [
    '# DSH 模型专项优化 A/B 试评', '',
    `顾问关闭 · 模型并发上限 ${plan.modelConcurrency ?? 1} · ${plan.common.timeoutMs === 0 ? '整题不限时' : '限时 ' + plan.common.timeoutMs / 60000 + ' 分钟'} · 每请求输出 ${plan.common.maxTokens} · 上下文 ${plan.qoderContextWindow ?? '线路默认'}。`,
    `DSH ${plan.dshVersion} · ${plan.preset} · ${plan.reasoning} · ${state}。A 关闭、B 开启模型专项执行；供应商、基础护栏、缓存配置和评分规则不变。`,
    '只汇总同一模型、赛道、题目和轮次中两组均完成且可比的样本。未完成不补零；须连同缺测和超时看覆盖率。', '',
    '| 路由 | 赛道 | 有效/计划 | 均分 A→B | Δ B−A | 胜/平/负 | 通过 A→B | 平均毫秒 A→B | 可见总 Token 均值 A→B |',
    '|---|---|---|---|---|---|---|---|---|',
    ...groups.map(g => `| ${cell(g.provider + '/' + g.model)} | ${g.track} | ${g.drift ? '漂移' : g.paired}/${g.planned} | ${show(g.baseline.score)}→${show(g.optimized.score)} | ${show(g.delta)} | ${g.wins}/${g.ties}/${g.losses} | ${g.baseline.passed}→${g.optimized.passed} | ${show(g.baseline.durationMs)}→${show(g.optimized.durationMs)} | ${show(g.baseline.totalTokens)}→${show(g.optimized.totalTokens)} |`),
    '', '## 配对效率', '',
    '首检只指首个有明确退出码的前台校验，不代表首稿通过。每通过一题的 Token = 同组可比作答（含未通过）的总量 ÷ 通过题数。缺报不补零。', '',
    '| 路由 | 赛道 | 组 | 首检通过/有回执 | P95 毫秒 | 平均推理 Token | 每通过一题 Token |',
    '|---|---|---|---|---|---|---|',
    ...groups.flatMap(g => (['baseline', 'optimized'] as const).map(arm => {
      const r = g[arm];
      return `| ${cell(g.provider + '/' + g.model)} | ${g.track} | ${arm} | ${r.firstCheckSamples ? r.firstChecksPassed + '/' + r.firstCheckSamples : '—'} | ${show(r.p95Ms)} | ${show(r.reasoningTokens)} | ${show(r.tokensPerPass)} |`;
    })),
    '', '## 逐题诊断', '',
    '可见 Token 只累加助手消息明确上报的字段，非计费量；重复读取指同文件同范围再次读取，不等于浪费。', '',
    '| 路由 | 题目 | 轮次 | 组 | 状态 | 分数 | 工具 主/子 | 重读 | 首改 ms | 校验/失败/恢复 | 纠偏/进展 | 压缩 | 备注 |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...pairs.flatMap(p => (['baseline', 'optimized'] as const).map(arm => {
      const row = p[arm], d = row?.diagnostics, t = d?.tools;
      return `| ${cell(p.provider + '/' + p.model)} | ${p.taskId} | ${p.round} | ${arm} | ${cell(row?.finish ?? row?.phase ?? '未运行')} | ${show(row?.score)} | ${show(t?.rootCalls)}/${show(t?.childCalls)} | ${show(t?.repeatedReads)} | ${show(t?.firstEditMs)} | ${show(t?.checks)}/${show(t?.checkFailures)}/${show(t?.recoveredChecks)} | ${show(d?.recoveryNotices)}/${show(d?.progressNotices)} | ${show(d?.compactions)} | ${p.reason ?? ''} |`;
    })),
    '', '## 交付和推理诊断（含未配对作答）', '',
    '上限指触及输出上限的请求。疑似截断仅指正常停止但代码未闭合且末行明确声称截断。无可见思考指模型上报推理用量而未返回思考正文的消息数，不估计隐含费用。', '',
    '| 路由 | 题目/轮次 | 组 | 相同失败 | 上限/空答达限 | 空停/疑似截断 | 治理截流/补答提醒 | 推理 Token | 无可见思考 |',
    '|---|---|---|---|---|---|---|---|---|',
    ...pairs.flatMap(p => (['baseline', 'optimized'] as const).map(arm => {
      const d = p[arm]?.diagnostics, t = d?.tools;
      return `| ${cell(p.provider + '/' + p.model)} | ${p.taskId}/${p.round} | ${arm} | ${show(t?.repeatedFailures)} | ${show(t?.outputLimits)}/${show(t?.emptyLimits)} | ${show(t?.emptyStops)}/${show(t?.truncatedClaims)} | ${show(d?.progressCuts)}/${show(d?.deliveryNotices)} | ${show(d?.observedTokens?.reasoningTokens)} | ${show(d?.reasoningWithoutText)} |`;
    })),
    '', '## 插件身份', '',
    ...plan.targets.map(t => `- ${cell(t.provider + '/' + t.model)} · ${t.plugin.family} · ${t.plugin.version} · Git ${t.plugin.sourceHead ?? '未知'} · SHA-256 ${t.plugin.build}`), '',
  ].join('\n');
  for (const [name, content] of [['ab.json', JSON.stringify({ state, plan, groups, pairs }, null, 2) + '\n'], ['ab.md', markdown]] as const) {
    const temp = join(directory, `${name}.${randomUUID()}.tmp`);
    writeFileSync(temp, content, { flag: 'wx' });
    renameSync(temp, join(directory, name));
  }
  return groups;
}

/** Each arm is an ordinary isolated comparison. Never flatten both arms into a legacy score group. */
export async function runAb(plan: AbPlan, directory: string, resume: boolean, services: ComparisonServices = {}) {
  if (!Number.isSafeInteger(plan.rounds) || plan.rounds < 1 || plan.rounds > 20 || !plan.targets.length) throw new Error('实验需要目标模型和 1–20 轮。');
  const width = plan.modelConcurrency ?? 1;
  if (!Number.isSafeInteger(width) || width < 1 || width > 8) throw new Error('模型并发须为 1–8。');
  for (const target of plan.targets) validateComparison(armOptions(plan, target, 'baseline', directory));
  const planPath = join(directory, 'plan.json');
  const expected = JSON.stringify({ protocol: 1, plan, taskVersions: plan.common.taskIds.map(id => requireTask(id).version) }, null, 2) + '\n';
  if (resume) {
    if (lstatSync(directory).isSymbolicLink() || lstatSync(planPath).isSymbolicLink() || readFileSync(planPath, 'utf8') !== expected) {
      throw new Error('A/B 计划或构建漂移，不能续跑；请新建实验。');
    }
  } else {
    mkdirSync(directory);
    writeFileSync(planPath, expected, { flag: 'wx' });
  }
  const runs = new Map<string, Map<string, ComparisonRow>>();
  const slots = plan.targets.flatMap((target, i) => Array.from({ length: plan.rounds }, (_, j) => ({ target, round: j + 1, key: `m${i + 1}-r${j + 1}` })));
  const save = (state: string) => publish(directory, plan, slots.flatMap(({ target, round, key }) =>
    plan.common.taskIds.map(id => assessPair(plan, target, id, round,
      runs.get(`${key}-baseline`)?.get(id), runs.get(`${key}-optimized`)?.get(id)))), state);
  const lock = join(directory, '.active');
  writeFileSync(lock, `${process.pid}\n`, { flag: 'wx' });
  try {
    const queues = new Map(plan.targets.map(target => [target, [] as { name: string; options: DshComparisonOptions }[]]));
    for (const { target, round, key } of slots) {
      const order: TrialArm[] = round % 2 ? ['baseline', 'optimized'] : ['optimized', 'baseline'];
      for (const arm of order) {
        const name = `${key}-${arm}`;
        const root = join(directory, name);
        const options = armOptions(plan, target, arm, root);
        if (resume && existsSync(root)) {
          const path = join(root, 'experiment.json');
          if (lstatSync(root).isSymbolicLink() || !lstatSync(path).isFile()) throw new Error('无效实验目录：' + name);
          const previous = JSON.parse(readFileSync(path, 'utf8')) as DshComparisonReport;
          const { resume: _previousResume, ...before } = previous.settings;
          if (previous.schemaVersion !== '0.3.0' || JSON.stringify(before) !== JSON.stringify(options)
            || previous.cleanup.state !== 'complete' || previous.rows.length !== options.taskIds.length
            || previous.rows.some((r, i) => r.taskId !== options.taskIds[i] || r.taskVersion !== requireTask(r.taskId).version || r.repetition !== 1 || r.mode !== plan.reasoning || r.preset !== plan.preset)) {
            throw new Error('子实验配置不匹配或未安全回收：' + name);
          }
          runs.set(name, new Map(previous.rows.map(r => [r.taskId, r])));
          if (previous.rows.every(r => r.phase === 'done' && Number.isFinite(r.evaluation?.status.scoring.total))) continue;
          options.resume = true;
        }
        queues.get(target)!.push({ name, options });
      }
    }
    save('running');
    try {
      // A worker owns one target through all AB/BA rounds. Never overlap two arms of the same model.
      const pending = queues.values();
      const errors: string[] = [];
      const worker = async () => {
        for (const queue of pending) {
          try {
            for (const { name, options } of queue) {
              services.signal?.throwIfAborted();
              services.onProgress?.(`${name} · ${options.provider}/${options.model}`);
              const report = await runDshComparison(options, services);
              runs.set(name, new Map(report.rows.map(r => [r.taskId, r])));
              save('running');
              if (report.state !== 'completed' || comparisonGroups(report).drift.length || report.rows.some(r => r.phase === 'error' || r.solver?.finishReason === 'preset-not-confirmed' || r.solver?.finishReason === 'error')) {
                throw new Error(`子实验 ${name} 未正常结束，已停下；检查该目录下的 report.md。`);
              }
            }
          } catch (error) {
            if (services.signal?.aborted) return;
            const message = error instanceof Error ? error.message : String(error);
            errors.push(message);
            services.onProgress?.(message);
          }
        }
      };
      const settled = await Promise.allSettled(Array.from({ length: Math.min(width, queues.size) }, worker));
      services.signal?.throwIfAborted();
      for (const result of settled) if (result.status === 'rejected') throw result.reason;
      if (errors.length) throw new Error(errors.join('；'));
      return save('completed');
    } catch (error) {
      save(services.signal?.aborted ? 'cancelled' : 'failed');
      throw error;
    }
  } finally { unlinkSync(lock); }
}
