import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createComparisonScratch, cleanupComparisonScratch } from './comparison-artifacts.ts';
import { modelDiagnostics, type ModelReceipt } from './model-trial.ts';
import { runAb, summarizePairs, assessPair, type AbPlan } from './model-ab.ts';
import type { ComparisonServices, ComparisonEvaluation, ComparisonRow } from './dsh-comparison.ts';
import type { DshRunOptions, DshRunResult } from './dsh.ts';

const target = { provider: 'scripted', model: 'glm-5.4', plugin: { family: 'glm-54', version: '1', sourceHead: null, build: 'b', launcher: 'l' } };
const plan: AbPlan = {
  dshVersion: 'fixture', preset: 'standard', reasoning: 'high', targets: [target], rounds: 2,
  common: { dshRoot: 'unused', dshHome: 'unused', profile: 'sdk', workspacePermission: 'workspace-write', taskIds: ['CACHE-04'],
    maxTokens: 9000, timeoutMs: 30000, image: 'fixture', imageDigest: 'fixture', measurePerformance: false },
};

function solve(o: DshRunOptions): DshRunResult {
  const execution = o.modelTrial!.arm === 'optimized';
  const modelReceipt: ModelReceipt = { ...o.modelTrial!, advisorEnabled: false, mode: 'adaptive', execution, recoveryEligible: execution,
    anchor: 'auto', runaway: true, openCache: true, flashCache: true };
  return { finishReason: 'completed', modelReceipt, durationMs: execution ? 10 : 20, finalResponse: 'ok', usage: null,
    reasoning: { characters: 0, blocks: 0, messages: 0, longestBlock: 0 },
    requestedModel: { provider: o.provider, model: o.model, reasoningEffort: o.reasoningEffort, maxTokens: o.maxTokens },
    requestedPreset: o.agentPreset!, observedPresets: [o.agentPreset!], presetFingerprint: 'fixture',
    observedRoutes: [{ provider: o.provider, model: o.model }], responseModels: [], dshVersion: plan.dshVersion,
    runtimeClosed: true, cleanupScope: 'sdk-runtime' };
}

it('同条件独立作答、轮换 AB/BA；配对不混分，续跑不重付，拒绝变更策略和预算', async () => {
  const scratch = createComparisonScratch(), directory = join(scratch.directory, 'suite');
  const calls: DshRunOptions[] = [], rows: ComparisonRow[] = [];
  const services: ComparisonServices = {
    async solve(o) { calls.push(o); return solve(o); },
    async evaluate(_id, _workspace, row) {
      rows.push(row);
      return { environmentKey: 'fixed', status: { classification: 'check-failed',
        scoring: { total: row.solver!.modelReceipt!.execution ? 70 : 50 } } } as ComparisonEvaluation;
    },
  };
  try {
    const [g] = await runAb(plan, directory, false, services);
    expect(g).toMatchObject({ planned: 2, paired: 2, wins: 2, delta: 20, baseline: { score: 50 }, optimized: { score: 70 } });
    expect(calls.map(c => c.modelTrial?.arm)).toEqual(['baseline', 'optimized', 'optimized', 'baseline']);
    expect(new Set(calls.map(c => c.sessionId)).size).toBe(4);
    expect(new Set(calls.map(c => c.workspace)).size).toBe(4);
    expect(new Set(calls.map(c => JSON.stringify([c.prompt, c.model, c.provider, c.agentPreset, c.timeoutMs, c.maxTokens, c.reasoningEffort]))).size).toBe(1);
    expect(readFileSync(join(directory, 'ab.md'), 'utf8')).toContain('50→70');
    await runAb(plan, directory, true, services);
    await expect(runAb({ ...plan, common: { ...plan.common, maxTokens: 100 } }, directory, true, services)).rejects.toThrow(/漂移/);
    await expect(runAb({ ...plan, targets: [{ ...target, plugin: { ...target.plugin, build: 'other' } }] }, directory, true, services)).rejects.toThrow(/漂移/);
    expect(calls).toHaveLength(4);
    const [a, b] = rows;
    const pair = (first = a, second = b) => assessPair(plan, target, 'CACHE-04', 1, first, second);
    expect(assessPair(plan, target, 'CACHE-04', 1, a).delta).toBeNull();
    expect(pair(a, { ...b!, solver: null }).delta).toBeNull();
    expect(pair(a, { ...b!, solver: { ...b!.solver!, finishReason: 'timeout' } }).delta).toBeNull();
    expect(pair(a, { ...b!, solver: { ...b!.solver!, observedRoutes: [] } }).delta).toBeNull();
    expect(pair(a, { ...b!, solver: { ...b!.solver!, modelReceipt: a!.solver!.modelReceipt! } }).delta).toBeNull();
    const changed = (r: ComparisonRow) => ({ ...r, evaluation: { ...r.evaluation!, environmentKey: 'drift' } });
    expect(pair(a, changed(b!)).delta).toBeNull();
    expect(summarizePairs([pair(), pair(changed(a!), changed(b!))])).toMatchObject({ drift: true, paired: 0, delta: null });
  } finally { cleanupComparisonScratch(scratch); }
});

it('并发只跨型号，每个型号的两组不重叠，回执和预算成对验证', async () => {
  const scratch = createComparisonScratch();
  const targets = ['GLM-5.4', 'DeepSeek-Flash', 'Kimi-K3.2-Flash'].map(model => ({ ...target, model, provider: 'qoder' }));
  const config = { ...plan, targets, rounds: 1, modelConcurrency: 2, qoderContextWindow: 1000000,
    common: { ...plan.common, timeoutMs: 0, maxTokens: 131072 } };
  const active = new Set<string>();
  let max = 0;
  const answers: string[] = [];
  try {
    const groups = await runAb(config, join(scratch.directory, 'lanes'), false, {
      async solve(o) {
        expect(o.timeoutMs).toBe(0);
        expect(o.modelTrial?.qoder).toEqual({ contextWindow: 1000000, maxTokens: 131072 });
        expect(active.has(o.model)).toBe(false);
        active.add(o.model);
        max = Math.max(max, active.size);
        await new Promise<void>(resolve => setImmediate(resolve));
        active.delete(o.model);
        answers.push(o.model);
        return solve(o);
      },
      async evaluate() { return { environmentKey: 'fixed', status: { classification: 'check-failed', scoring: { total: 40 } } } as ComparisonEvaluation; },
    });
    expect(max).toBe(2);
    expect(answers).toHaveLength(6);
    expect(groups).toHaveLength(3);
    expect(groups.every(g => g.paired === 1)).toBe(true);
  } finally { cleanupComparisonScratch(scratch); }
});

it('只计真实助手消息；缺字段不当零，不把重试或思考字符当作计费 Token', () => {
  const first = { type: 'assistant/message', data: { usage: { inputTokens: 10, outputTokens: 4, totalTokens: 22, cacheReadTokens: 8 } } };
  const next = { type: 'assistant/message', data: { usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7, reasoningTokens: 1 } } };
  const note = { type: 'user/message', data: { source: { kind: 'dsh-chatgpt-subscription', form: 'notice', summary: 'Repeated check failure' } } };
  const data = modelDiagnostics([first, next, { ...first, type: 'assistant/attempt' }, note, { type: 'compaction/end', data: {} }], null);
  expect(data).toMatchObject({ messages: 2, usageReports: 2, tools: null, compactions: 1, recoveryNotices: 1,
    observedTokens: { inputTokens: 15, outputTokens: 6, cacheReadTokens: null, reasoningTokens: null, totalTokens: 29 } });
  expect(modelDiagnostics([], null).observedTokens).toBeNull();
  expect(modelDiagnostics([first, { type: 'assistant/message', data: {} }], null).observedTokens?.inputTokens).toBeNull();
});

it('区分缺失用量、无可见思考、真实截流、首检结果和每通过一题消耗', async () => {
  const scratch = createComparisonScratch(), directory = join(scratch.directory, 'diagnostics');
  const tools = { rootCalls: 2, childCalls: 1, edits: 1, reads: 0, repeatedReads: 0, toolErrors: 0, firstEditMs: 2,
    checks: 2, checkFailures: 1, recoveredChecks: 1, firstCheckPassed: false, repeatedFailures: 0, outputLimits: 1, emptyLimits: 1, emptyStops: 0, truncatedClaims: 0 };
  const events = [{ type: 'assistant/message', data: { usage: { totalTokens: 45, reasoningTokens: 20 }, message: { content: [{ type: 'text', text: 'ok' }] } } },
    { type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'hook', reason: 'deepseek-v41-flash-progress-governor' } } } }];
  const diagnostics = modelDiagnostics(events, tools);
  expect(diagnostics).toMatchObject({ progressCuts: 1, reasoningWithoutText: 1 });
  expect(modelDiagnostics([{ type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'user' } } } }], null).progressCuts).toBe(0);
  let n = 0;
  try {
    const [group] = await runAb(plan, directory, false, {
      async solve(o) {
        n++;
        return { ...solve(o), durationMs: n * 10, diagnostics: n === 2 ? modelDiagnostics([], null) : diagnostics };
      },
      async evaluate() {
        return { environmentKey: 'fixed', status: { classification: n === 1 ? 'passed' : 'check-failed', scoring: { total: n === 1 ? 100 : 50 } } } as ComparisonEvaluation;
      },
    });
    expect(group?.baseline).toMatchObject({ p95Ms: 40, tokensPerPass: 90, passed: 1, firstChecksPassed: 0, firstCheckSamples: 2, reasoningTokens: 20 });
    expect(group?.optimized).toMatchObject({ p95Ms: 30, tokensPerPass: null, totalTokens: null, passed: 0, tokenSamples: 1, reasoningTokens: null });
    const report = readFileSync(join(directory, 'ab.md'), 'utf8');
    expect(report).toContain('| 0/2 | 40 | 20 | 90 |');
    expect(report).toContain('| 1/1 | 0/0 | 1/0 | 20 | 1 |');
  } finally { cleanupComparisonScratch(scratch); }
});
