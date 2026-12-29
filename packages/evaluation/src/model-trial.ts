import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { installedSubscriptionPackage } from './dsh-catalog.ts';
import type { DshPreset } from './dsh.ts';

export type TrialArm = 'baseline' | 'optimized';
export interface ModelBuild {
  version: string;
  /** The checkout revision is informational: the loaded bytes, not HEAD, identify the build. */
  sourceHead: string | null;
  build: string;
  launcher: string;
  family: string;
}
export interface ModelTrial extends ModelBuild { arm: TrialArm; qoder?: { contextWindow: number; maxTokens: number } }
export interface ModelReceipt extends ModelTrial {
  advisorEnabled: false;
  execution: boolean;
  mode: 'adaptive' | 'full';
  anchor: string;
  runaway: boolean;
  openCache: boolean;
  flashCache: boolean;
  recoveryEligible: boolean;
}

/** The launcher may point to a staged build. Compare this expected digest with the active SDK plugin before submission. */
export async function inspectModelBuild(options: { dshRoot: string; dshHome: string; profile: string; provider: string; model: string }): Promise<ModelBuild> {
  const installed = installedSubscriptionPackage(options);
  if (!installed) throw new Error('当前 DSH profile 未安装订阅插件，不能做专项优化对照。');
  const asset = (path: string) => {
    const file = realpathSync(path);
    const suffix = relative(installed.root, file);
    if (!suffix || isAbsolute(suffix) || suffix === '..' || suffix.startsWith('..' + sep) || !statSync(file).isFile()) throw new Error('订阅插件资产越界。');
    return file;
  };
  const manifest = JSON.parse(readFileSync(asset(join(installed.root, 'package.json')), 'utf8')) as { version?: unknown };
  if (typeof manifest.version !== 'string') throw new Error('订阅插件缺少版本标识。');
  const entry = asset(join(installed.root, 'lib', 'index.js'));
  const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
  const build = hash(entry);
  const url = pathToFileURL(entry);
  url.searchParams.set('digest', build);
  const plugin = await import(url.href) as { modelExperimentTarget?: (provider: string, model: string) => string | undefined };
  if (typeof plugin.modelExperimentTarget !== 'function') throw new Error('订阅插件没有实验接口，请构建支持专项优化对照的插件。');
  const family = plugin.modelExperimentTarget(options.provider, options.model);
  if (!family) throw new Error(`没有匹配的专项执行画像：${options.provider}/${options.model}；拒绝比较两个无效组。`);
  let sourceHead: string | null = null;
  try {
    const head = execFileSync('git', ['-C', installed.root, 'rev-parse', '--show-toplevel', 'HEAD'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).trim().split(/\r?\n/);
    if (head[0] && head[1] && realpathSync(head[0]) === installed.root && /^[a-f0-9]{40,64}$/.test(head[1])) sourceHead = head[1];
  } catch { /* npm installs need not be checkouts. */ }
  return { version: manifest.version, sourceHead, build, launcher: hash(asset(installed.entry)), family };
}

/** Only the allowlisted switch values cross the process boundary; never serialize config objects or credentials. */
export function readReceipt(path: string, trial: ModelTrial, preset: DshPreset, provider: string, model: string): ModelReceipt {
  let proof: Record<string, unknown>;
  try { proof = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>; }
  catch { throw new Error('实验漂移：缺少 SDK 运行时专项开关回执。'); }
  const { execution, mode, anchor, runaway, openCache, flashCache, recoveryEligible } = proof;
  if (!object(proof) || proof.advisorEnabled !== false || proof.protocol !== 1 || proof.build !== trial.build || proof.arm !== trial.arm || proof.family !== trial.family
    || (trial.qoder && (!object(proof.qoder) || proof.qoder.contextWindow !== trial.qoder.contextWindow || proof.qoder.maxTokens !== trial.qoder.maxTokens))
    || proof.provider !== provider || proof.model !== model || proof.presetId !== preset || execution !== (trial.arm === 'optimized')
    || (mode !== 'adaptive' && mode !== 'full') || typeof anchor !== 'string' || !['auto', 'full', 'recovery', 'off'].includes(anchor)
    || typeof runaway !== 'boolean' || typeof openCache !== 'boolean' || typeof flashCache !== 'boolean' || typeof recoveryEligible !== 'boolean') {
    throw new Error('实验漂移：订阅插件实际构建、画像或分组与请求不符。');
  }
  return { ...trial, advisorEnabled: false, execution, mode, anchor, runaway, openCache, flashCache, recoveryEligible };
}

const fields = ['inputTokens', 'outputTokens', 'reasoningTokens', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens'] as const;
const counts = ['rootCalls', 'childCalls', 'toolErrors', 'reads', 'repeatedReads', 'edits', 'checks', 'checkFailures', 'recoveredChecks'] as const;
const extraCounts = ['repeatedFailures', 'outputLimits', 'emptyLimits', 'emptyStops', 'truncatedClaims'] as const;
type ToolCounts = Record<(typeof counts)[number], number> & Partial<Record<(typeof extraCounts)[number], number>>
  & { firstEditMs: number | null; firstCheckPassed?: boolean | null };
const natural = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }

export function readToolCounts(path: string): ToolCounts | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!object(raw) || !(raw.firstEditMs === null || natural(raw.firstEditMs))) return null;
    const result = { firstEditMs: raw.firstEditMs } as ToolCounts;
    for (const key of counts) {
      if (!natural(raw[key])) return null;
      result[key] = raw[key];
    }
    if (typeof raw.firstCheckPassed === 'boolean' && result.checks > 0) result.firstCheckPassed = raw.firstCheckPassed;
    for (const key of extraCounts) if (natural(raw[key])) result[key] = raw[key];
    return result;
  } catch { return null; }
}

/** Visible assistant-message usage, not billing. Never infer a missing counter from text length or other counters. */
export function modelDiagnostics(events: readonly { type: string; data: Record<string, unknown> }[], tools: ToolCounts | null) {
  const totals = Object.fromEntries(fields.map(key => [key, 0])) as Record<(typeof fields)[number], number | null>;
  let messages = 0, usageReports = 0, compactions = 0, recoveryNotices = 0, progressNotices = 0;
  let progressCuts = 0, deliveryNotices = 0, reasoningWithoutText = 0;
  for (const { type, data } of events) {
    if (type === 'compaction/end') compactions++;
    if (type === 'turn/end' && object(data.reason) && data.reason.kind === 'aborted') {
      const cause = data.reason.reason;
      if (object(cause) && cause.kind === 'hook' && cause.reason === 'deepseek-v41-flash-progress-governor') progressCuts++;
    }
    if (type === 'user/message') {
      const message = object(data.message) ? data.message : data;
      const source = object(message.source) ? message.source : null;
      if (source?.form === 'notice' && source.kind === 'dsh-chatgpt-subscription') {
        if (source.summary === 'Repeated check failure') recoveryNotices++;
        if (source.summary === 'Delivery check') deliveryNotices++;
        if (source.summary === 'Model profile progress check' || source.summary === 'DeepSeek V4.1 Flash progress check') progressNotices++;
      }
    }
    if (type !== 'assistant/message') continue;
    messages++;
    const usage = object(data.usage) ? data.usage : null;
    if (usage) usageReports++;
    const blocks = object(data.message) ? data.message.content : undefined;
    if (natural(usage?.reasoningTokens) && usage.reasoningTokens > 0 && Array.isArray(blocks)
      && !blocks.some(b => object(b) && b.type === 'reasoning' && typeof b.text === 'string' && b.text.trim())) reasoningWithoutText++;
    for (const key of fields) {
      const value = usage?.[key], prior = totals[key];
      totals[key] = prior !== null && natural(value) && Number.isSafeInteger(prior + value) ? prior + value : null;
    }
  }
  return { messages, usageReports, observedTokens: usageReports ? totals : null, tools, compactions, recoveryNotices, progressNotices,
    progressCuts, deliveryNotices, reasoningWithoutText };
}
