import { describe, expect, it } from 'vitest';
import sample from '../../../examples/assessment.json';
import { parseAssessment, scoreAssessment, summarizeLevels } from './index.ts';
import { executionScoreValidator, type Assessment } from '@fsa/contracts';

function input(functional = 100, objective = 100, review = objective): Assessment {
  const value = parseAssessment(structuredClone(sample));
  for (const item of Object.values(value.functional)) item.score = functional;
  for (const item of Object.values(value.quality)) {
    item.objective.score = objective;
    item.review.score = review;
  }
  return value;
}

describe('50/50 评分与门槛', () => {
  it('保持三维比例及各自的客观/评审比例', () => {
    // 性能维度已移除；三维各占质量分 50/3。(40+30+50)/100×50/3=20。
    const result = scoreAssessment(input(100, 100, 0));
    expect(result).toMatchObject({ functional: 50, quality: 20, total: 70, thresholdMet: true, mode: 'preview' });
    expect(result.dimensions).toEqual({ simplicity: 40, maintainability: 30, decoupling: 50 });
  });
  it('三维齐备时质量分满分仍为 50，不因删维缩小刻度', () => {
    const result = scoreAssessment(input());
    expect(result).toMatchObject({ quality: 50, total: 100 });
  });
  it('不以代码高分补偿可用验证门槛', () => {
    expect(scoreAssessment(input(70))).toMatchObject({ total: 85, functional: 35, thresholdMet: false });
  });
  it('保留高原始分，但关键验收失败仍不合格', () => {
    const value = input();
    value.criticalChecks[0]!.passed = false;
    expect(scoreAssessment(value)).toMatchObject({ total: 100, thresholdMet: false, readiness: 'complete' });
  });
  it('不让两位小数展示跨越真实门槛', () => {
    expect(scoreAssessment(input(80, 59.998))).toMatchObject({ total: 70, thresholdMet: false });
  });
  it('缺失评审分时不重新分配权重', () => {
    const value = input();
    value.quality.maintainability.review = { score: null, evidence: [] };
    expect(scoreAssessment(value)).toMatchObject({ functional: 50, quality: null, total: null, readiness: 'pending', thresholdMet: null });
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
  it('拒绝空证据、未知引用和证据类型混用', () => {
    const value = input();
    for (const refs of [[], ['missing'], ['demo-review']]) {
      value.functional.behavior.evidence = refs;
      expect(() => scoreAssessment(value)).toThrow(/证据/);
    }
  });
  it('拒绝重复证据和未知字段', () => {
    const value = input();
    value.evidence.push(value.evidence[0]!);
    expect(() => scoreAssessment(value)).toThrow(/重复/);
    expect(() => scoreAssessment({ ...input(), official: true })).toThrow(/协议/);
  });
});

describe('四级汇总', () => {
  const tasks = [
    { id: 'a', difficulty: 'easy', track: 'core' }, { id: 'b', difficulty: 'medium', track: 'core' },
    { id: 'c', difficulty: 'hard', track: 'core' }, { id: 'd', difficulty: 'extreme', track: 'core' },
    { id: 'integration', difficulty: 'extreme', track: 'integration' },
  ] as const;
  it('按 10/20/30/40 汇总且不混入集成题', () => {
    const reports = [80, 85, 90, 100].map((score, index) => ({ taskId: tasks[index]!.id, result: scoreAssessment(input(score, score)) }));
    reports.push({ taskId: 'integration', result: scoreAssessment(input(0, 0)) });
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

describe('正式评分桥：执行结果 → 可用验证分', () => {
  it('全部通过时可用验证 50 分，但总分仍待定', () => {
    const score = scoreExecution(executionFixture({
      'public/behavior': 'passed', 'public/boundary': 'passed', 'public/state': 'passed', 'public/regression': 'passed', 'public/resources': 'passed',
    }, 'passed'), manifestFixture());
    expect(score.mode).toBe('local');
    expect(score.functional).toBe(50);
    expect(score.quality).toBeNull();
    expect(score.total).toBeNull();
    expect(score.readiness).toBe('pending');
    expect(score.thresholdMet).toBeNull();
    expect(score.groups.map(group => group.score)).toEqual([100, 100, 100, 100, 100]);
    expect(score.reasons.join(' ')).toContain('代码质量维度仍缺证据');
  });

  it('check 不通过时组内按通过权重比例计分（规则 0.2.0）', () => {
    // 规则 0.2.0：非关键项失败只按权重扣分；含失败关键项的组才整组记 0。
    const score = scoreExecution(executionFixture({
      'public/behavior': 'passed', 'public/boundary': 'failed', 'public/state': 'passed', 'public/regression': 'passed', 'public/resources': 'passed',
    }, 'check-failed'), manifestFixture());
    expect(score.rubricVersion).toBe('0.2.0');
    expect(score.functional).toBe(40);
    expect(score.groups.find(group => group.group === 'boundary')).toMatchObject({ score: 0, weightPassed: 0, weightTotal: 1 });
    expect(score.groups.find(group => group.group === 'behavior')).toMatchObject({ score: 100, weightPassed: 1 });
    expect(score.reasons.join(' ')).toContain('可用验证未通过');
  });

  it('新成绩按 0.2.0 记录，0.1.0 历史存档仍能通过校验读取', () => {
    const score = scoreExecution(executionFixture({ 'public/behavior': 'passed' }, 'check-failed'), manifestFixture());
    expect(executionScoreValidator.Check(score)).toBe(true);
    expect(executionScoreValidator.Check({ ...score, rubricVersion: '0.1.0' })).toBe(true);
    expect(executionScoreValidator.Check({ ...score, rubricVersion: '9.9.9' })).toBe(false);
  });

  it('含失败关键项的组整组记 0，其它组仍按比例计分', () => {
    const manifest = manifestFixture();
    manifest.checks.push(
      { id: 'public/behavior-extra', kind: 'public', group: 'behavior', weight: 3, critical: false, summary: '测试检查 behavior-extra' },
      { id: 'public/state-critical', kind: 'public', group: 'state', weight: 1, critical: true, summary: '测试检查 state-critical' },
    );
    const score = scoreExecution(executionFixture({
      'public/behavior': 'passed', 'public/behavior-extra': 'failed', 'public/boundary': 'passed',
      'public/state': 'passed', 'public/state-critical': 'failed', 'public/regression': 'passed', 'public/resources': 'passed',
    }, 'check-failed', manifest), manifest);
    expect(score.groups.find(group => group.group === 'behavior')).toMatchObject({ score: 25, weightPassed: 1, weightTotal: 4 });
    expect(score.groups.find(group => group.group === 'state')).toMatchObject({ score: 0, weightPassed: 1, weightTotal: 2 });
    expect(score.functional).toBe(25);
    expect(score.criticalPassed).toBe(false);
    expect(score.thresholdMet).toBe(false);
  });

  it('判为检查失败但所有检查都显示通过时，可用验证仍记 0', () => {
    const score = scoreExecution(executionFixture({
      'public/behavior': 'passed', 'public/boundary': 'passed', 'public/state': 'passed', 'public/regression': 'passed', 'public/resources': 'passed',
    }, 'check-failed'), manifestFixture());
    expect(score.functional).toBe(0);
    expect(score.thresholdMet).toBe(false);
  });

  it('超时时未取得结论的关键项使所在组记 0', () => {
    const manifest = manifestFixture('public/boundary');
    manifest.checks.push({ id: 'public/boundary-extra', kind: 'public', group: 'boundary', weight: 1, critical: false, summary: '测试检查 boundary-extra' });
    const score = scoreExecution(executionFixture({ 'public/behavior': 'passed', 'public/boundary-extra': 'passed' }, 'timeout', manifest), manifest);
    expect(score.groups.find(group => group.group === 'boundary')).toMatchObject({ score: 0, weightPassed: 1, weightTotal: 2 });
    expect(score.functional).toBe(20);
  });

  it('关键验收项失败时明确不合格', () => {
    const score = scoreExecution(executionFixture({
      'public/behavior': 'failed', 'public/boundary': 'passed', 'public/state': 'passed', 'public/regression': 'passed', 'public/resources': 'passed',
    }, 'check-failed'), manifestFixture());
    expect(score.criticalPassed).toBe(false);
    expect(score.thresholdMet).toBe(false);
    expect(score.reasons.join(' ')).toContain('关键验收项');
  });

  it('超时把未取得的检查项按被测失败记 0', () => {
    const score = scoreExecution(executionFixture({ 'public/behavior': 'passed' }, 'timeout'), manifestFixture());
    expect(score.functional).toBe(20);
    expect(score.readiness).toBe('pending');
    expect(score.reasons.join(' ')).toContain('时间预算');
  });

  it('基础设施故障与取消不给分数', () => {
    for (const classification of ['infrastructure-error', 'cancelled'] as const) {
      const score = scoreExecution(executionFixture({ 'public/behavior': 'passed' }, classification), manifestFixture());
      expect(score.functional).toBeNull();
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
});

describe('质量维度合成与总分', () => {
  const allPassed = {
    'public/behavior': 'passed' as const, 'public/boundary': 'passed' as const, 'public/state': 'passed' as const,
    'public/regression': 'passed' as const, 'public/resources': 'passed' as const,
  };
  const objective = (score: number) => ({ score, evidence: ['static-report'], kind: 'static' as const });
  const review = (score: number) => ({ score, evidence: ['review-1'] });
  const full = (score: number) => ({
    objective: { simplicity: objective(score), maintainability: objective(score), decoupling: objective(score) },
    review: { simplicity: review(score), maintainability: review(score), decoupling: review(score) },
  });

  it('检查全部打印通过但进程异常时仍不合格，可用验证分记 0', () => {
    // 分类与证据矛盾（全部检查 passed，分类却是 check-failed）说明通过声明不可信。
    // 旧行为按通过项给了满分 50（总分 100）；现在可用验证分记 0，质量分照常 50，故总分 50。
    const result = scoreExecution(executionFixture(allPassed, 'check-failed'), manifestFixture(), full(100));
    expect(result).toMatchObject({ functional: 0, total: 50, thresholdMet: false });
  });

  it('评审声明某维不可判时该维保持待定，不当作 0 分计入', () => {
    // 裁判按规则可以对某一维写 null（无法从材料判断时不得猜分）。
    // 早期实现用 Number.isFinite(null) 判定，会把合法的 null 当成越界值抛 RangeError；
    // 若改成把 null 当 0，则会伪造一个低分。两者都必须避免。
    const score = scoreExecution(executionFixture(allPassed, 'passed'), manifestFixture(), {
      objective: { simplicity: objective(100), maintainability: objective(100), decoupling: objective(100) },
      review: { simplicity: review(0), maintainability: review(0), decoupling: { score: null, evidence: ['review-1'] } },
    });
    expect(score.dimensions.decoupling).toBeNull();
    // 其余两维按各自权重照常合成，不因一维待定而重算或清零：100×0.4+0×0.6=40；100×0.3+0×0.7=30。
    expect(score.dimensions.simplicity).toBe(40);
    expect(score.dimensions.maintainability).toBe(30);
    expect(score.quality).toBeNull();
    expect(score.total).toBeNull();
    expect(score.reasons.join('；')).toContain('评审分声明不可判');
  });

  it('缺失客观分的维度保持待定，不因评审分存在而单独给分', () => {
    // 客观分由本项目自己的静态分析产生：测不到时应省略该维度。
    // 该维缺少客观一侧即保持待定，评审分不得单独构成维度分。
    const score = scoreExecution(executionFixture(allPassed, 'passed'), manifestFixture(), {
      objective: { simplicity: objective(100), maintainability: objective(100) },
      review: { simplicity: review(0), maintainability: review(0), decoupling: review(100) },
    });
    expect(score.dimensions.decoupling).toBeNull();
    expect(score.dimensions.simplicity).toBe(40);
    expect(score.quality).toBeNull();
  });

  it('客观分与评审分齐备时按权重合成维度分与总分', () => {
    const score = scoreExecution(executionFixture(allPassed, 'passed'), manifestFixture(), {
      objective: { simplicity: objective(100), maintainability: objective(100), decoupling: objective(100) },
      review: { simplicity: review(0), maintainability: review(0), decoupling: review(0) },
    });
    // 三维各占总分 50/3；S=40、M=30、D=50，(40+30+50)/100×50/3=20。
    expect(score.dimensions).toEqual({ simplicity: 40, maintainability: 30, decoupling: 50 });
    expect(score.quality).toBe(20);
    expect(score.functional).toBe(50);
    expect(score.total).toBe(70);
    expect(score.thresholdMet).toBe(true);
  });

  it('三维齐备时质量分满分仍是 50，总分满分 100', () => {
    // 移除性能维度不得缩小质量分刻度：50/50 量表必须保持。
    const score = scoreExecution(executionFixture(allPassed, 'passed'), manifestFixture(), full(100));
    expect(score.quality).toBe(50);
    expect(score.total).toBe(100);
  });

  it('缺评审分时该维度与总分保持待定，并指出缺哪些维度', () => {
    const score = scoreExecution(executionFixture(allPassed, 'passed'), manifestFixture(), {
      objective: { simplicity: objective(100), maintainability: objective(100) },
      review: { simplicity: review(80), maintainability: review(70) },
    });
    expect(score.dimensions.decoupling).toBeNull();
    expect(score.quality).toBeNull();
    expect(score.total).toBeNull();
    expect(score.thresholdMet).toBeNull();
    expect(score.reasons.join(' ')).toContain('decoupling');
  });

  it('性能维度已从评分口径移除：不接受该维输入，也不出现在报告里', () => {
    // 该维已删除，因为受控验证成本配对测量的是验证链路耗时而非候选代码性能。
    const score = scoreExecution(executionFixture(allPassed, 'passed'), manifestFixture(), full(100));
    expect(Object.keys(score.dimensions)).toEqual(['simplicity', 'maintainability', 'decoupling']);
    expect(score.quality).toBe(50);
  });

  it('分数缺少证据引用时拒绝合成', () => {
    const score = scoreExecution(executionFixture(allPassed, 'passed'), manifestFixture(), {
      objective: { simplicity: { score: 90, evidence: [], kind: 'static' } },
      review: { simplicity: review(90) },
    });
    expect(score.dimensions.simplicity).toBeNull();
    expect(score.reasons.join(' ')).toContain('必须引用证据');
  });

  it('总分不足门槛时明确不合格', () => {
    const score = scoreExecution(executionFixture({ 'public/behavior': 'passed' }, 'timeout'), manifestFixture(), full(0));
    expect(score.functional).toBe(20);
    expect(score.quality).toBe(0);
    expect(score.total).toBe(20);
    expect(score.thresholdMet).toBe(false);
  });

  it.each([NaN, Infinity, -1, 101])('正式质量输入拒绝非法分数 %s', value => {
    expect(() => scoreExecution(executionFixture(allPassed, 'passed'), manifestFixture(), {
      objective: { simplicity: objective(value) }, review: { simplicity: review(80) },
    })).toThrow(/有限数/);
  });

  it('以未舍入分数比较70分门槛，并保留质量证据引用', () => {
    const score = scoreExecution(executionFixture(allPassed, 'passed'), manifestFixture(), full(39.998));
    // 每维 39.998 → 质量 19.999 → 总分 69.999，显示舍入为 70 但门槛按未舍入值判定。
    expect(score).toMatchObject({ total: 70, thresholdMet: false });
    expect(score.evidenceRefs).toEqual(['public.stdout', 'static-report', 'review-1']);
  });

  it('隔离运行仍须校准与发布证据才能标记正式模式', () => {
    const execution = { ...executionFixture(allPassed, 'passed'), isolation: 'container' as const };
    expect(scoreExecution(execution, manifestFixture()).mode).toBe('rehearsal');
    const release = { taskReady: true, staticCalibrated: true, benchmarkCalibrated: true, independentReview: true };
    expect(scoreExecution(execution, manifestFixture(), { release }).mode).toBe('formal');
    expect(scoreExecution(execution, manifestFixture(), { release, mode: 'rehearsal' }).mode).toBe('rehearsal');
  });
});
