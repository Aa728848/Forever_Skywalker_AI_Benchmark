import { existsSync, readFileSync, readdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { createEnvelope, createRunStore } from '@fsa/runs';
import { readExecutionScore, readRunStatus, verifySubmission } from '@fsa/executor';
import { applyReferencePatch, exportWorkspace, readManifest } from '@fsa/tasks';
import { createEvidenceProvider, summarizeRuns } from './index.ts';
import { inspectRunSelection } from './suite.ts';

function release(scratch: string): void {
  const target = resolve(scratch);
  if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith('fsa-evaluation-')) throw new Error('测试临时目录越界。');
  rmSync(target, { recursive: true, force: true });
}

it('成绩只来自受控执行：不需要任何裁判配置，总分即百分制可用验证', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'fsa-evaluation-'));
  try {
    const candidate = join(scratch, 'candidate');
    exportWorkspace('CACHE-04', candidate);
    expect(applyReferencePatch(readManifest('CACHE-04'), candidate, join(scratch, 'patch')).exitCode).toBe(0);
    const store = createRunStore(join(scratch, 'runs'));
    const envelope = createEnvelope('CACHE-04', candidate, { idempotencyKey: 'evaluation-execution-only' });
    // 环境里残留的旧裁判配置不得被读取，也不得进入任何证据。
    const evidenceProvider = createEvidenceProvider({ measurePerformance: false, env: { BENCH_JUDGE_TOKEN: 'must-never-be-written' } });
    const request = { store, taskId: 'CACHE-04', envelope, candidateDirectory: candidate, submittedBy: 'evaluation-test', evidenceProvider };
    const first = await verifySubmission(request);
    expect(first.execution.classification).toBe('passed');
    expect(readExecutionScore(first.submission.directory)).toMatchObject({ mode: 'local', rubricVersion: '0.3.0', functional: 100, total: 100, thresholdMet: true, readiness: 'complete' });
    const files = readdirSync(join(first.submission.directory, 'execution'), { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => entry.name);
    expect(files.some(name => /review|static/.test(name))).toBe(false);
    for (const name of files) expect(readFileSync(join(first.submission.directory, 'execution', name), 'utf8')).not.toContain('must-never-be-written');
    const status = readRunStatus(store, envelope.runId, envelope.attemptId);
    expect(status.scoring).toMatchObject({ functional: 100, total: 100 });
    const again = await verifySubmission(request);
    expect(again.reusedExecution).toBe(true);
    const selected = { runId: envelope.runId, attemptId: envelope.attemptId };
    expect(summarizeRuns(store, [selected])).toMatchObject({ mode: 'local', weightedTotal: null, highestConsecutiveLevel: null });
    const inspection = inspectRunSelection(store, [selected, selected]);
    expect(inspection.selected[0]).toMatchObject({ ...selected, scoreRevision: 'execution', total: 100, thresholdMet: true });
    expect(inspection.environmentKey).toMatch(/^[a-f0-9]{64}$/);
    expect(() => summarizeRuns(store, [selected, selected])).toThrow('同一题只能选择一次');
  } finally { release(scratch); }
}, 30000);

it('旧规则（含代码质量分）的成绩只读识别：总分待定，且不与新规则成绩合并汇总', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'fsa-evaluation-'));
  try {
    const store = createRunStore(join(scratch, 'runs'));
    const selection: Array<{ runId: string; attemptId: string }> = [];
    for (const taskId of ['BND-04', 'CACHE-04']) {
      const candidate = join(scratch, taskId);
      exportWorkspace(taskId, candidate);
      expect(applyReferencePatch(readManifest(taskId), candidate, join(scratch, 'patch-' + taskId)).exitCode).toBe(0);
      const envelope = createEnvelope(taskId, candidate, { idempotencyKey: 'legacy-' + taskId });
      const result = await verifySubmission({ store, taskId, envelope, candidateDirectory: candidate, submittedBy: 'test', evidenceProvider: createEvidenceProvider({ measurePerformance: false, env: {} }) });
      selection.push({ runId: result.execution.runId, attemptId: result.execution.attemptId });
    }
    const legacyAttempt = store.readAttempt(selection[1]!.runId, selection[1]!.attemptId)!;
    const scorePath = join(legacyAttempt.directory, 'execution', 'score.json');
    const current = JSON.parse(readFileSync(scorePath, 'utf8'));
    writeFileSync(scorePath, JSON.stringify({ ...current, rubricVersion: '0.2.0', functional: 50, quality: 44, total: 94,
      groups: current.groups.map((group: { weight: number }) => ({ ...group, weight: group.weight / 2 })),
      dimensions: { simplicity: 88, maintainability: 86, decoupling: 90 } }));
    const legacy = readExecutionScore(legacyAttempt.directory)!;
    expect(legacy).toMatchObject({ rubricVersion: '0.2.0', functional: 50, total: null, readiness: 'pending' });
    expect(legacy.reasons[0]).toContain('旧评分规则 0.2.0');
    expect(readRunStatus(store, selection[1]!.runId, selection[1]!.attemptId).scoring.total).toBeNull();
    expect(() => summarizeRuns(store, selection)).toThrow('评分规则');
  } finally { release(scratch); }
}, 30000);

it('专用性能负载使用冻结快照和外部计时，保存全部配对且不影响分数', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'fsa-evaluation-'));
  try {
    const candidate = join(scratch, 'candidate');
    exportWorkspace('PERF-04', candidate);
    expect(applyReferencePatch(readManifest('PERF-04'), candidate, join(scratch, 'patch')).exitCode).toBe(0);
    const store = createRunStore(join(scratch, 'runs'));
    const envelope = createEnvelope('PERF-04', candidate, { idempotencyKey: 'dedicated-perf' });
    const outcome = await verifySubmission({ store, taskId: 'PERF-04', envelope, candidateDirectory: candidate, submittedBy: 'test',
      evidenceProvider: createEvidenceProvider({ measurePerformance: true, env: {} }) });
    const evidencePath = join(outcome.submission.directory, 'execution', 'benchmark-samples.json');
    expect(existsSync(evidencePath), outcome.execution.notes.join('\n')).toBe(true);
    const evidence = JSON.parse(readFileSync(evidencePath, 'utf8'));
    expect(evidence).toMatchObject({ workload: 'task-dedicated-workload', includesStartupAndAssertions: true, result: { calibrated: false } });
    expect(evidence.rawRuns).toHaveLength(18);
    expect(evidence.result.samples.pairs).toHaveLength(7);
    expect(evidence.rawRuns.every((run: { durationMs: number; diagnostic: { trust: string } }) => run.durationMs > 0 && run.diagnostic.trust === 'in-process-diagnostic')).toBe(true);
    expect(readExecutionScore(outcome.submission.directory)).toMatchObject({ mode: 'local', functional: 100, total: 100 });
  } finally { release(scratch); }
}, 60000);
