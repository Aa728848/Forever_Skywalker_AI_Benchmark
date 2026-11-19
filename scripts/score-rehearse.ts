import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyReferencePatch, exportWorkspace, readManifest, repositoryRoot } from '../packages/tasks/src/index.ts';
import { createEnvelope, createRunStore } from '../packages/runs/src/index.ts';
import { readExecutionScore, readRunStatus, verifySubmission } from '../packages/executor/src/index.ts';

/**
 * 评分演练：导出 CACHE-04 → 应用参考补丁 → 提交 → 受控执行 → 百分制成绩（规则 0.3.0）。
 * 演示完整的评分链路；标为 rehearsal，绝不是正式成绩。
 */
const taskId = 'CACHE-04';
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const store = createRunStore(join(repositoryRoot, 'data', 'score-rehearsal', stamp));
const candidate = mkdtempSync(join(tmpdir(), 'fsa-score-'));
const manifest = readManifest(taskId);
try {
  exportWorkspace(taskId, candidate);
  const applied = applyReferencePatch(manifest, candidate, join(repositoryRoot, 'data', 'score-rehearsal', 'raw'));
  if (applied.exitCode !== 0) throw new Error('参考补丁应用失败：' + applied.stderr);
  const envelope = createEnvelope(taskId, candidate, { idempotencyKey: 'score-rehearsal-' + stamp });
  const outcome = await verifySubmission({
    store, taskId, envelope, candidateDirectory: candidate, submittedBy: 'rehearsal', context: { mode: 'rehearsal' },
  });
  const status = readRunStatus(store, outcome.submission.attempt.runId, outcome.submission.attempt.attemptId);
  const score = readExecutionScore(outcome.submission.directory);
  console.log('执行结论：' + outcome.execution.classification + '（隔离 ' + outcome.execution.isolation + '）');
  console.log('评分模式：' + score?.mode + '；规则版本：' + score?.rubricVersion);
  console.log('分组：' + (score?.groups ?? []).map(group => group.group + ' ' + group.score + '%×' + group.weight).join('、'));
  console.log('总分：' + score?.total + ' / 100，合格：' + String(score?.thresholdMet));
  console.log('运行状态摘要：' + JSON.stringify(status.scoring));
  console.log('证据引用：' + (score?.evidenceRefs ?? []).join('、'));
  console.log('理由：' + (score?.reasons ?? []).join(' / '));
} finally {
  rmSync(candidate, { recursive: true, force: true });
}
