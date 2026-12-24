import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { requireTask } from '@fsa/catalog';
import type { ExecutionArtifact } from '@fsa/contracts';
import type { EvidenceProvider } from '@fsa/executor';
import { measureVerificationCost } from './benchmark.ts';
export { discoverDshModels, discoverDshPresets, mergeProjectProviders, profilePluginSpecifiers, type DshCatalogProvider, type DshCatalogSource, type DshModelCatalog } from './dsh-catalog.ts';
export {
  dshPresetLabels, dshWorkspacePermissionLabels, emptyProviderStore, isShippedDshPreset, projectProviderRowPrefix, projectProviderStorePath,
  providerInputModalities, providerPatchRows, providerProfileApis, providerProfileValue, providerThinkingFormats,
  providerThinkingLevels, readProjectProviderStore, resolveDshPreset, resolveDshWorkspacePermission,
  validateProviderProfile, writeProjectProviderStore,
  type ProviderFieldError, type ProviderModelProfile, type ProviderProfile, type ProjectProviderStore,
} from './dsh.ts';
export { inspectRunSelection, summarizeRuns } from './suite.ts';

export interface EvaluationOptions {
  env?: NodeJS.ProcessEnv;
  measurePerformance?: boolean;
}

/**
 * 受控执行之外的附加证据：只有性能配对采样。它留档为环境事实与参考/候选对照，
 * 不产生任何分数；成绩只来自受控执行（规则 0.3.0 起没有代码质量分与裁判）。
 */
export function createEvidenceProvider(options: EvaluationOptions = {}): EvidenceProvider {
  return async context => {
    context.signal?.throwIfAborted();
    const artifacts: ExecutionArtifact[] = [];
    const notes: string[] = [];
    let benchmarkCalibrated = false;
    const env = options.env ?? process.env;
    const writeArtifact = (id: string, filename: string, value: unknown): void => {
      const text = JSON.stringify(value, null, 2) + '\n';
      writeFileSync(join(context.artifactDirectory, filename), text);
      artifacts.push({ id, path: filename, sha256: createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text) });
    };
    if (options.measurePerformance ?? env.BENCH_MEASURE_PERFORMANCE === '1') {
      try {
        const benchmark = await measureVerificationCost(context);
        writeArtifact('benchmark-samples', 'benchmark-samples.json', benchmark);
        benchmarkCalibrated = benchmark.result.calibrated;
        notes.push(`性能测量已采集但不参与评分：${benchmark.workload} 的外部计时配对实测（包含启动及断言成本），${benchmarkCalibrated ? '匹配冻结校准环境' : '阈值尚未校准'}。`);
      } catch (error) { notes.push('性能证据未取得：' + (error instanceof Error ? error.message : String(error))); }
    } else notes.push('性能测量未启用（不影响评分）。');
    return { artifacts, notes, release: { taskReady: requireTask(context.manifest.task.taskId).status === 'ready', benchmarkCalibrated } };
  };
}
