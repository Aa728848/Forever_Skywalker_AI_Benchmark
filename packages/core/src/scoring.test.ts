import { describe, expect, it } from 'vitest';
import sample from '../../../examples/assessment.json';
import { parseAssessment, scoreAssessment, summarizeLevels } from './index.ts';
import { executionScoreValidator, legacyExecutionScoreValidator, type Assessment } from '@fsa/contracts';

function input(functional = 100): Assessment {
  const value = parseAssessment(structuredClone(sample));
  for (const item of Object.values(value.functional)) item.score = functional;
  return value;
}

describe('百分制评分与合格（规则 0.3.0）', () => {
  it('总分即可用验证，满分 100', () => {
    expect(scoreAssessment(input())).toMatchObject({ functional: 100, total: 100, thresholdMet: true, mode: 'preview', rubricVersion: '0.3.0' });
  });
  it('合格只看关键检查，不另设总分门槛', () => {
    expect(scoreAssessment(input(70))).toMatchObject({ total: 70, thresholdMet: true });
  });
  it('保留原始分，但关键验收失败仍不合格', () => {
    const value = input();
    value.criticalChecks[0]!.passed = false;
    expect(scoreAssessment(value)).toMatchObject({ total: 100, thresholdMet: false, readiness: 'complete' });
  });
  it('缺失分项时总分待定，不重新分配权重', () => {
    const value = input();
    value.functional.state = { score: null, evidence: [] };
    expect(scoreAssessment(value)).toMatchObject({ functional: null, total: null, readiness: 'pending', thresholdMet: null });
  });
  it.each(['infra-error', 'incomplete'] as const)('%s 不产生总分', execution => {
    expect(scoreAssessment({ ...input(), execution })).toMatchObject({ total: null, thresholdMet: null });
  });
  it('关键项待定不变成失败或通过', () => {
    const value = input();
    value.criticalChecks[0]!.passed = null;
    expect(scoreAssessment(value)).toMatchObject({ total: null, readiness: 'pending' });
  });
});

describe('不可信输入边界', () => {
  it.each([NaN, Infinity, -1, 101, '100'])('拒绝非法分数 %s', score => {
    const value = input();
    expect(() => scoreAssessment({ ...value, functional: { ...value.functional, behavior: { score, evidence: ['demo-test'] } } })).toThrow();
  });
  it('拒绝空证据与未知引用', () => {
    const value = input();
    for (const refs of [[], ['missing']]) {
      value.functional.behavior.evidence = refs;
      expect(() => scoreAssessment(value)).toThrow(/证据/);
    }
  });
  it('拒绝重复证据和未知字段（包括已移除的质量分）', () => {
    const value = input();
    value.evidence.push(value.evidence[0]!);
    expect(() => scoreAssessment(value)).toThrow(/重复/);
    expect(() => scoreAssessment({ ...input(), official: true })).toThrow(/协议/);
    expect(() => scoreAssessment({ ...input(), quality: {} })).toThrow(/协议/);
  });
});

describe('四级汇总', () => {
  const tasks = [
    { id: 'a', difficulty: 'easy', track: 'core' }, { id: 'b', difficulty: 'medium', track: 'core' },
    { id: 'c', difficulty: 'hard', track: 'core' }, { id: 'd', difficulty: 'extreme', track: 'core' },
    { id: 'integration', difficulty: 'extreme', track: 'integration' },
  ] as const;
  it('按 10/20/30/40 汇总且不混入集成题', () => {
    const reports = [80, 85, 90, 100].map((score, index) => ({ taskId: tasks[index]!.id, result: scoreAssessment(input(score)) }));
    reports.push({ taskId: 'integration', result: scoreAssessment(input(0)) });
    expect(summarizeLevels(tasks, reports)).toMatchObject({ weightedTotal: 92, highestConsecutiveLevel: 'extreme' });
  });
  it('缺级不重分配权重，低等级未通过不能认证更高级', () => {
    const reports = tasks.slice(0, 4).map(task => ({ taskId: task.id, result: scoreAssessment(input(task.id === 'a' ? 50 : 100)) }));
    expect(summarizeLevels(tasks, reports).highestConsecutiveLevel).toBeNull();
    expect(summarizeLevels(tasks, reports.slice(0, 3)).weightedTotal).toBeNull();
  });
  it('不隐式挑选重复作答或接受题库外结果', () => {
    const report = { taskId: 'a', result: scoreAssessment(input()) };
    expect(() => summarizeLevels(tasks, [report, report])).toThrow(/一次作答/);
    expect(() => summarizeLevels(tasks, [{ ...report, taskId: 'unknown' }])).toThrow(/题库以外/);
  });
});

import { scoreExecution } from './index.ts';
import type { ExecutionResult, TaskManifest } from '@fsa/contracts';

function manifestFixture(criticalId = 'public/behavior'): TaskManifest {
  const id = (value: string) => value;
  const check = (value: string, group: 'behavior' | 'boundary' | 'state' | 'regression' | 'resources', critical: boolean) => ({
    id: value, kind: 'public' as const, group, weight: 1, critical, summary: '测试检查 ' + value,
  });
  return {
    schemaVersion: '0.1.0', taskId: 'CACHE-04', taskVersion: '0.1.0', title: '测试题', runtime: 'typescript',
    runtimeRange: 'node >=24.14.1 <25',
    workspace: { entries: [{ from: 'task.md', to: 'TASK.md' }] },
    commands: { public: ['node', 'x'], hidden: ['node', 'y'] },
    grader: { checks: 'graders/CACHE-04/checks', referencePatch: 'graders/CACHE-04/reference.patch', alternative: 'graders/CACHE-04/alternative', defectDetectors: [id('public/behavior')] },
    limits: { timeoutMs: 60000, memoryMb: 512, cpus: 1, network: false },
    checks: [
      check('public/behavior', 'behavior', criticalId === 'public/behavior'),
      check('public/boundary', 'boundary', criticalId === 'public/boundary'),
      check('public/state', 'state', false),
      check('public/regression', 'regression', false),
      check('public/resources', 'resources', false),
    ],
  };
}

function executionFixture(statuses: Record<string, 'passed' | 'failed' | 'not-run'>, classification: ExecutionResult['classification'], manifest: TaskManifest = manifestFixture()): ExecutionResult {
  return {
    schemaVersion: '0.1.0', runId: 'run-test', attemptId: 'attempt-test', taskId: 'CACHE-04', taskVersion: '0.1.0',
    candidateTreeHash: 'a'.repeat(64), classification, isolation: 'none',
    startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:01.000Z', durationMs: 1000,
    environment: { profile: 'local', image: null, imageDigest: null, platform: 'test x64', platformVersion: 'v24', candidateRuntimes: ['node'], containerRuntime: null, cpus: 1, totalMemoryMb: 1024, network: false },
    phases: [{ kind: 'public', declaredCommand: ['node', 'x'], argv: ['node', 'x'], cwd: '/w', timeoutMs: 60000, exitCode: 1, signal: null, timedOut: false, cancelled: false, durationMs: 10, resource: { peakRssBytes: null, userCpuMs: null, systemCpuMs: null, sampler: 'unavailable' }, missing: [], artifacts: [] }],
    checks: manifest.checks.map(check => ({
      id: check.id, kind: check.kind, group: check.group, critical: check.critical,
      status: statuses[check.id] ?? 'not-run', durationMs: 1,
    })),
    artifacts: [], evidenceRefs: ['public.stdout'], notes: [],
  };
}

describe('正式评分桥：执行结果 → 百分制成绩', () => {
  const allPassed = {
    'public/behavior': 'passed' as const, 'public/boundary': 'passed' as const, 'public/state': 'passed' as const,
    'public/regression': 'passed' as const, 'public/resources': 'passed' as const,
  };

  it('全部通过时总分 100 并合格，没有任何质量证据也不待定', () => {
    const score = scoreExecution(executionFixture(allPassed, 'passed'), manifestFixture());
    expect(score).toMatchObject({ mode: 'local', functional: 100, total: 100, readiness: 'complete', thresholdMet: true, rubricVersion: '0.3.0' });
    expect(score.groups.map(group => [group.group, group.weight, group.score])).toEqual([
      ['behavior', 40, 100], ['boundary', 20, 100], ['state', 20, 100], ['regression', 10, 100], ['resources', 10, 100],
    ]);
  });

  it('非关键项失败按组内权重比例扣分', () => {
    const score = scoreExecution(executionFixture({ ...allPassed, 'public/boundary': 'failed' }, 'check-failed'), manifestFixture());
    expect(score.functional).toBe(80);
    expect(score.total).toBe(80);
    expect(score.groups.find(group => group.group === 'boundary')).toMatchObject({ score: 0, weightPassed: 0, weightTotal: 1 });
    expect(score.reasons.join(' ')).toContain('可用验证未通过');
    expect(score.thresholdMet).toBe(true);
  });

  it('新成绩按 0.3.0 记录；旧规则存档只由旧规则 schema 识别', () => {
    const score = scoreExecution(executionFixture({ 'public/behavior': 'passed' }, 'check-failed'), manifestFixture());
    expect(executionScoreValidator.Check(score)).toBe(true);
    expect(executionScoreValidator.Check({ ...score, rubricVersion: '9.9.9' })).toBe(false);
    const legacy = { ...score, rubricVersion: '0.2.0', groups: score.groups.map(group => ({ ...group, weight: group.weight / 2 })), quality: 30, dimensions: { simplicity: 80, maintainability: 70, decoupling: null } };
    expect(legacyExecutionScoreValidator.Check(legacy)).toBe(true);
    expect(executionScoreValidator.Check(legacy)).toBe(false);
    expect(legacyExecutionScoreValidator.Check(score)).toBe(false);
  });

  it('含失败关键项的组整组记 0，其它组仍按比例计分', () => {
    const manifest = manifestFixture();
    manifest.checks.push(
      { id: 'public/behavior-extra', kind: 'public', group: 'behavior', weight: 3, critical: false, summary: '测试检查 behavior-extra' },
      { id: 'public/state-critical', kind: 'public', group: 'state', weight: 1, critical: true, summary: '测试检查 state-critical' },
    );
    const score = scoreExecution(executionFixture({
      ...allPassed, 'public/behavior-extra': 'failed', 'public/state-critical': 'failed',
    }, 'check-failed', manifest), manifest);
    expect(score.groups.find(group => group.group === 'behavior')).toMatchObject({ score: 25, weightPassed: 1, weightTotal: 4 });
    expect(score.groups.find(group => group.group === 'state')).toMatchObject({ score: 0, weightPassed: 1, weightTotal: 2 });
    // 40×25% + 20 + 0 + 10 + 10 = 50
    expect(score.functional).toBe(50);
    expect(score.criticalPassed).toBe(false);
    expect(score.thresholdMet).toBe(false);
  });

  it('判为检查失败但所有检查都显示通过时记 0 且不合格', () => {
    const score = scoreExecution(executionFixture(allPassed, 'check-failed'), manifestFixture());
    expect(score).toMatchObject({ functional: 0, total: 0, thresholdMet: false });
  });

  it('超时时未取得结论的关键项使所在组记 0', () => {
    const manifest = manifestFixture('public/boundary');
    manifest.checks.push({ id: 'public/boundary-extra', kind: 'public', group: 'boundary', weight: 1, critical: false, summary: '测试检查 boundary-extra' });
    const score = scoreExecution(executionFixture({ 'public/behavior': 'passed', 'public/boundary-extra': 'passed' }, 'timeout', manifest), manifest);
    expect(score.groups.find(group => group.group === 'boundary')).toMatchObject({ score: 0, weightPassed: 1, weightTotal: 2 });
    expect(score.functional).toBe(40);
    expect(score.thresholdMet).toBe(false);
  });

  it('关键验收项失败时明确不合格', () => {
    const score = scoreExecution(executionFixture({ ...allPassed, 'public/behavior': 'failed' }, 'check-failed'), manifestFixture());
    expect(score.criticalPassed).toBe(false);
    expect(score.thresholdMet).toBe(false);
    expect(score.reasons.join(' ')).toContain('关键验收项');
  });

  it('超时把未取得的检查项按被测失败记 0', () => {
    const score = scoreExecution(executionFixture({ 'public/behavior': 'passed' }, 'timeout'), manifestFixture());
    expect(score.functional).toBe(40);
    expect(score.thresholdMet).toBe(false);
    expect(score.reasons.join(' ')).toContain('时间预算');
  });

  it('基础设施故障与取消不给分数', () => {
    for (const classification of ['infrastructure-error', 'cancelled'] as const) {
      const score = scoreExecution(executionFixture({ 'public/behavior': 'passed' }, classification), manifestFixture());
      expect(score.functional).toBeNull();
      expect(score.total).toBeNull();
      expect(score.readiness).toBe(classification === 'infrastructure-error' ? 'infra-error' : 'pending');
    }
  });

  it('基础设施失败前未执行的关键项保持待定', () => {
    const result = scoreExecution(executionFixture({}, 'infrastructure-error'), manifestFixture());
    expect(result.thresholdMet).toBeNull();
    expect(result.reasons.join(' ')).toContain('尚未取得结论');
  });

  it('仅声明passed但没有实际检查结论时仍保持待定', () => {
    expect(scoreExecution(executionFixture({}, 'passed'), manifestFixture())).toMatchObject({ functional: null, total: null, thresholdMet: null, readiness: 'pending' });
  });

  it('拒绝串题、错版本和重复检查结论', () => {
    const execution = executionFixture({}, 'check-failed');
    expect(() => scoreExecution({ ...execution, taskId: 'FE-01' }, manifestFixture())).toThrow(/版本/);
    expect(() => scoreExecution({ ...execution, checks: [...execution.checks, execution.checks[0]!] }, manifestFixture())).toThrow(/重复/);
  });

  it('隔离运行仍须题目 ready 与环境校准才能标记正式模式', () => {
    const execution = { ...executionFixture(allPassed, 'passed'), isolation: 'container' as const };
    expect(scoreExecution(execution, manifestFixture()).mode).toBe('rehearsal');
    const release = { taskReady: true, benchmarkCalibrated: true };
    expect(scoreExecution(execution, manifestFixture(), { release }).mode).toBe('formal');
    expect(scoreExecution(execution, manifestFixture(), { release: { ...release, taskReady: false } }).mode).toBe('rehearsal');
    expect(scoreExecution(execution, manifestFixture(), { release, mode: 'rehearsal' }).mode).toBe('rehearsal');
  });
});
