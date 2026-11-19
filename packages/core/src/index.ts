import {
  assessmentValidator, difficulties, functionalWeights, qualityPointsPerDimension, qualityWeights, rubricVersion,
  type Assessment, type Difficulty, type ExecutionResult, type ExecutionScore, type ScoreResult, type Task, type TaskManifest,
} from '@fsa/contracts';
export { scoreBenchmark, type BenchmarkPolicy, type BenchmarkSamples } from './benchmark.ts';

const round = (value: number) => Math.round(value * 100) / 100;

/** Evidence is caller supplied in M0. A valid preview is never an authenticated evaluation. */
export function parseAssessment(value: unknown): Assessment {
  if (!assessmentValidator.Check(value)) throw new Error('评分输入不符合 0.1.0 协议：分数须为 0–100 或 null，且字段必须完整。');
  const evidence = new Map(value.evidence.map(item => [item.id, item]));
  if (evidence.size !== value.evidence.length) throw new Error('证据 ID 不得重复。');
  if (new Set(value.criticalChecks.map(item => item.id)).size !== value.criticalChecks.length) throw new Error('关键检查 ID 不得重复。');
  const verifyRefs = (refs: string[], hasValue: boolean, kinds: string[]) => {
    if (hasValue && refs.length === 0) throw new Error('有分数或判定的检查必须引用证据。');
    for (const ref of refs) {
      const item = evidence.get(ref);
      if (!item || !kinds.includes(item.kind)) throw new Error(`证据引用不存在或类型不匹配：${ref}`);
    }
  };
  for (const item of Object.values(value.functional)) verifyRefs(item.evidence, item.score !== null, ['test', 'benchmark']);
  for (const item of Object.values(value.quality)) {
    verifyRefs(item.objective.evidence, item.objective.score !== null, ['static']);
    verifyRefs(item.review.evidence, item.review.score !== null, ['review']);
  }
  for (const item of value.criticalChecks) verifyRefs(item.evidence, item.passed !== null, ['test', 'benchmark']);
  return value;
}

export function scoreAssessment(value: unknown): ScoreResult {
  const input = parseAssessment(value);
  let functional = 0;
  let functionalComplete = true;
  for (const [key, weight] of Object.entries(functionalWeights)) {
    const current = input.functional[key as keyof typeof functionalWeights].score;
    if (current === null) functionalComplete = false;
    else functional += current / 100 * weight;
  }
  const dimensions: ScoreResult['dimensions'] = { simplicity: null, maintainability: null, decoupling: null };
  let quality = 0;
  let qualityComplete = true;
  for (const [key, weight] of Object.entries(qualityWeights)) {
    const name = key as keyof typeof qualityWeights;
    const { objective, review } = input.quality[name];
    if (objective.score === null || review.score === null) qualityComplete = false;
    else {
      const dimension = objective.score * weight + review.score * (1 - weight);
      dimensions[name] = round(dimension);
      quality += dimension / 100 * qualityPointsPerDimension;
    }
  }
  const reasons: string[] = [];
  if (input.execution === 'infra-error') reasons.push('基础设施失败，等待同一快照重试。');
  if (input.execution === 'incomplete') reasons.push('执行证据尚未完成。');
  if (!functionalComplete) reasons.push('可用验证分项缺失。');
  if (!qualityComplete) reasons.push('代码客观指标或独立评审缺失。');
  if (input.criticalChecks.some(check => check.passed === null)) reasons.push('关键检查尚无结论。');
  const complete = reasons.length === 0;
  const total = functional + quality;
  const criticalPass = input.criticalChecks.every(check => check.passed === true);
  if (complete && !criticalPass) reasons.push('存在未通过的关键检查。');
  if (complete && functional < 40) reasons.push('可用验证低于 40/50。');
  if (complete && total < 70) reasons.push('总分低于 70/100。');
  return {
    mode: 'preview', rubricVersion,
    functional: functionalComplete ? round(functional) : null,
    quality: qualityComplete ? round(quality) : null,
    total: complete ? round(total) : null,
    dimensions,
    readiness: input.execution === 'infra-error' ? 'infra-error' : complete ? 'complete' : 'pending',
    // Compare unrounded values so display rounding cannot promote a failed attempt.
    thresholdMet: complete ? total >= 70 && functional >= 40 && criticalPass : null,
    reasons,
  };
}

export function summarizeLevels(
  tasks: ReadonlyArray<Pick<Task, 'id' | 'track' | 'difficulty'>>,
  reports: ReadonlyArray<{ taskId: string; result: Pick<ScoreResult, 'total' | 'thresholdMet'> }>,
) {
  const byId = new Map(reports.map(report => [report.taskId, report.result]));
  if (byId.size !== reports.length) throw new Error('同一题只能选择一次作答，禁止隐式挑选最高分。');
  if (reports.some(report => !tasks.some(task => task.id === report.taskId))) throw new Error('存在题库以外的报告。');
  const levels = difficulties.map(difficulty => {
    const expected = tasks.filter(task => task.track === 'core' && task.difficulty === difficulty);
    const completed = expected.flatMap(task => {
      const result = byId.get(task.id);
      return result?.total !== null && result?.total !== undefined ? [result] : [];
    });
    const complete = expected.length > 0 && completed.length === expected.length;
    const rawScore = complete ? completed.reduce((sum, result) => sum + (result.total ?? 0), 0) / expected.length : null;
    const passRate = complete ? completed.filter(result => result.thresholdMet).length / expected.length : null;
    return { difficulty, expected: expected.length, completed: completed.length, score: rawScore === null ? null : round(rawScore), passed: rawScore !== null && rawScore >= 70 && passRate !== null && passRate >= 0.8 };
  });
  let highestConsecutiveLevel: Difficulty | null = null;
  for (const level of levels) {
    if (!level.passed) break;
    highestConsecutiveLevel = level.difficulty;
  }
  const weightedTotal = levels.every(level => level.score !== null)
    ? round(levels.reduce((sum, level, index) => sum + (level.score ?? 0) * (index + 1) / 10, 0)) : null;
  return { mode: 'preview' as const, levels, weightedTotal, highestConsecutiveLevel };
}

/** 可用验证分组顺序固定；权重来自评分标准（20/10/10/5/5）。 */
const executionGroups = ['behavior', 'boundary', 'state', 'regression', 'resources'] as const;

/**
 * 正式评分：把受控执行结果换算成可用验证分项。
 * - 只接受执行器产出的检查状态；未取得的结论不能被 0 或满分替代。
 * - infrastructure-error 与 cancelled 属于未完成执行：可用分为 null，状态 pending。
 * - 被测失败（check-failed / timeout / memory-exceeded）按评分标准把相关项记 0。
 * - 代码质量四个维度没有静态/基准/评审证据时保持 null，因此总分待定。
 */

/** 质量维度输入：三维的客观分都来自静态分析（static），另有独立评审分。 */
export type QualityDimension = keyof typeof qualityWeights;

export interface QualityObjective {
  readonly score: number;
  readonly evidence: readonly string[];
  readonly kind: 'static' | 'benchmark';
}

export interface QualityReview {
  /** null = 该维不可判（裁判无法从材料判断，按规则不得猜分）；该维保持待定，不当作 0。 */
  readonly score: number | null;
  readonly evidence: readonly string[];
}

export interface QualityEvidence {
  readonly mode?: 'rehearsal';
  readonly release?: { readonly taskReady: boolean; readonly staticCalibrated: boolean; readonly benchmarkCalibrated: boolean; readonly independentReview: boolean };
  readonly objective?: Partial<Record<QualityDimension, QualityObjective>>;
  readonly review?: Partial<Record<QualityDimension, QualityReview>>;
}

const qualityDimensions = Object.keys(qualityWeights) as QualityDimension[];

/**
 * 质量维度合成：维度分 = 客观分 × 客观权重 + 评审分 ×（1 − 客观权重）。
 * 任一半缺失、或客观分证据类型不符（性能维度必须是 benchmark）时该维度保持 null，不做重新归一化。
 */
function composeQuality(evidence: QualityEvidence, reasons: string[]): { dimensions: Record<QualityDimension, number | null>; quality: number | null } {
  const dimensions: Record<QualityDimension, number | null> = { simplicity: null, maintainability: null, decoupling: null };
  let total = 0;
  let complete = true;
  for (const key of qualityDimensions) {
    const objective = evidence.objective?.[key];
    const review = evidence.review?.[key];
    for (const item of [objective, review]) {
      // score 为 null 是「该维不可判」的合法声明（裁判无法从材料判断时不得猜分），不是越界值。
      if (item !== undefined && item.score !== null && (!Number.isFinite(item.score) || item.score < 0 || item.score > 100)) {
        throw new RangeError('质量维度 ' + key + ' 的分数必须是 0–100 的有限数或 null。');
      }
    }
    // 任一侧缺失或声明不可判，该维保持 null；不做重新归一化，也不把 null 当作 0。
    if (objective === undefined || review === undefined || objective.score === null || review.score === null) {
      if (objective !== undefined && review !== undefined) reasons.push('质量维度 ' + key + ' 的评审分声明不可判，该维保持待定。');
      complete = false;
      if (objective !== undefined && objective.evidence.length === 0) reasons.push('质量维度 ' + key + ' 的客观分缺少证据引用。');
      if (review !== undefined && review.evidence.length === 0) reasons.push('质量维度 ' + key + ' 的评审分缺少证据引用。');
      continue;
    }
    const expected = 'static';
    if (objective.kind !== expected) {
      complete = false;
      reasons.push('质量维度 ' + key + ' 的客观证据类型必须是 ' + expected + '，实际是 ' + objective.kind + '。');
      continue;
    }
    if (objective.evidence.length === 0 || review.evidence.length === 0 || [...objective.evidence, ...review.evidence].some(ref => ref.trim() === '')) {
      complete = false;
      reasons.push('质量维度 ' + key + ' 的分数必须引用证据。');
      continue;
    }
    const weight = qualityWeights[key];
    const value = objective.score * weight + review.score * (1 - weight);
    dimensions[key] = round(value);
    total += (value / 100) * qualityPointsPerDimension;
  }
  return { dimensions, quality: complete ? total : null };
}
export function scoreExecution(execution: ExecutionResult, manifest: TaskManifest, evidence: QualityEvidence = {}): ExecutionScore {
  if (execution.taskId !== manifest.taskId || execution.taskVersion !== manifest.taskVersion) throw new Error('执行结果与题目版本不一致。');
  if (new Set(execution.checks.map(check => check.id)).size !== execution.checks.length) throw new Error('执行结果的检查 ID 不得重复。');
  if (execution.checks.some(check => !manifest.checks.some(declared => declared.id === check.id))) throw new Error('执行结果含题目未声明的检查。');
  const statusOf = (id: string) => execution.checks.find(check => check.id === id)?.status ?? 'not-run';
  const undone = execution.classification === 'infrastructure-error' || execution.classification === 'cancelled';
  /**
   * 规则 0.2.0：组内按通过项权重比例计分，但组内任一关键项失败（含被测失败时未取得结论的关键项）则整组记 0。
   * 这样既保留区分度，又不会让带关键缺陷的作答看起来接近通过；合格判定仍要求关键项全过。
   * 分类为 check-failed 却所有检查都显示通过，说明进程异常而非检查结论，可用验证仍记 0。
   * 未取得结论的两种情形（基础设施故障、取消）保持 null，那是「无法判断」，与「没通过」不同。
   */
  const checkFailed = execution.classification === 'check-failed';
  const criticalMissed = (check: { critical: boolean; id: string }) => check.critical
    && (statusOf(check.id) === 'failed' || (!undone && execution.classification !== 'passed' && statusOf(check.id) === 'not-run'));
  const anomalousFailure = checkFailed && execution.checks.every(check => check.status === 'passed');
  const ratios = new Map<string, number>();
  const groups = executionGroups.map(group => {
    const declared = manifest.checks.filter(check => check.group === group);
    const weightTotal = declared.reduce((sum, check) => sum + check.weight, 0);
    const passed = declared.filter(check => statusOf(check.id) === 'passed');
    const failed = declared.filter(check => statusOf(check.id) === 'failed');
    const notRun = declared.filter(check => statusOf(check.id) === 'not-run');
    const weightPassed = passed.reduce((sum, check) => sum + check.weight, 0);
    // 被测失败（含超时/OOM）按评分标准把未取得的项记 0；只有基础设施故障与取消才是“未取得结论”。
    const complete = !undone && weightTotal > 0 && (execution.classification !== 'passed' || notRun.length === 0);
    const zeroed = anomalousFailure || declared.some(criticalMissed);
    const ratio = zeroed || weightTotal === 0 ? 0 : weightPassed / weightTotal;
    ratios.set(group, ratio);
    return {
      group,
      weight: functionalWeights[group],
      score: complete ? round(ratio * 100) : null,
      weightPassed,
      weightTotal,
      passed: passed.map(check => check.id),
      failed: failed.map(check => check.id),
      notRun: notRun.map(check => check.id),
    };
  });
  const complete = groups.every(group => group.score !== null);
  const functional = complete ? groups.reduce((sum, group) => sum + (ratios.get(group.group) ?? 0) * group.weight, 0) : null;
  const criticalPassed = manifest.checks.filter(check => check.critical).every(check => statusOf(check.id) === 'passed');
  const reasons: string[] = [];
  const releaseReady = evidence.release !== undefined && Object.values(evidence.release).every(value => value === true);
  const mode: ExecutionScore['mode'] = evidence.mode === 'rehearsal' ? 'rehearsal' : execution.isolation === 'none' ? 'local' : releaseReady ? 'formal' : 'rehearsal';
  if (mode === 'local') reasons.push('宿主执行结果仅供本地验证，不是隔离正式成绩。');
  if (mode === 'rehearsal') reasons.push('演练成绩：正式发布需要题目 ready、静态与性能阈值已校准、独立真实评审及容器隔离。');
  if (execution.classification === 'infrastructure-error') reasons.push('基础设施故障：只允许同一快照有限重试，本次不产生分数。');
  if (execution.classification === 'cancelled') reasons.push('执行被取消：未取得结论，总分保持待定。');
  if (execution.classification === 'timeout') reasons.push('候选未在时间预算内完成：未取得的检查项按被测失败记 0。');
  if (execution.classification === 'memory-exceeded') reasons.push('候选因内存耗尽终止：未取得的检查项按被测失败记 0。');
  if (checkFailed) reasons.push(anomalousFailure
    ? '执行判为检查失败但所有检查均显示通过：可用验证分按 0 计。'
    : '可用验证未通过：组内按通过项权重比例计分，含失败关键项的组整组记 0；代码质量分仍独立评审。');
  const notRunTotal = groups.reduce((sum, group) => sum + group.notRun.length, 0);
  if (!undone && notRunTotal > 0) reasons.push('仍有 ' + notRunTotal + ' 项检查未取得结论，' + (execution.classification === 'passed' ? '通过声明缺少完整证据，保持待定。' : '按被测失败记 0。'));
  const criticalFailed = manifest.checks.some(criticalMissed);
  const fatalExecution = ['timeout', 'memory-exceeded'].includes(execution.classification)
    || execution.phases.some(phase => phase.outputLimitExceeded)
    || (execution.classification === 'check-failed' && execution.checks.every(check => check.status === 'passed'));
  if (fatalExecution) reasons.push('执行异常或超出硬资源限制，不能仅凭已打印的通过检查判定合格。');
  if (criticalFailed) reasons.push('存在未通过的关键验收项。');
  else if (!criticalPassed) reasons.push('关键验收项尚未取得结论。');
  const composed = composeQuality(evidence, reasons);
  const total = functional !== null && composed.quality !== null ? functional + composed.quality : null;
  if (composed.quality === null) {
    const missing = qualityDimensions.filter(key => composed.dimensions[key] === null);
    reasons.push('代码质量维度仍缺证据：' + missing.join('、') + '（客观分需要 static/benchmark 证据，评审分需要 review 证据），总分待定。');
  }
  const readiness: ExecutionScore['readiness'] = execution.classification === 'infrastructure-error' ? 'infra-error' : total === null ? 'pending' : 'complete';
  return {
    schemaVersion: '0.1.0',
    mode,
    rubricVersion,
    runId: execution.runId,
    attemptId: execution.attemptId,
    taskId: execution.taskId,
    taskVersion: execution.taskVersion,
    candidateTreeHash: execution.candidateTreeHash,
    classification: execution.classification,
    functional: functional === null ? null : round(functional),
    quality: composed.quality === null ? null : round(composed.quality),
    total: total === null ? null : round(total),
    groups,
    dimensions: composed.dimensions,
    criticalPassed,
    readiness,
    // 总分已知时按「总分 ≥70、可用验证 ≥40、关键项全过」判定；证据不全时只保留关键项失败的确定结论。
    thresholdMet: total === null ? (criticalFailed || fatalExecution ? false : null) : !fatalExecution && total >= 70 && (functional ?? 0) >= 40 && criticalPassed,
    reasons,
    evidenceRefs: [...new Set([...execution.evidenceRefs, ...qualityDimensions.flatMap(key => [
      ...(evidence.objective?.[key]?.evidence ?? []), ...(evidence.review?.[key]?.evidence ?? []),
    ])])],
    scoredAt: new Date().toISOString(),
  };
}
