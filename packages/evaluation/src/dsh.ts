import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { modelDiagnostics, readToolCounts, readReceipt, type ModelReceipt, type ModelTrial } from './model-trial.ts';
const shippedDshPresetLabels = { standard: '标准', ptc: 'PTC', minimal: '极简', cordis: '创造' } as const;
/** dsh-chatgpt-subscription 的运行期声明；只有 profile 安装并启用了该插件时才可实际挂载。 */
const subscriptionDshPresetLabels = { dispatch: '调度模式', reverse: '逆向模式', direct: '直通模式', swarm: '蜂窝模式' } as const;
export const dshPresetLabels = { ...shippedDshPresetLabels, ...subscriptionDshPresetLabels } as const;
export type DshPreset = keyof typeof dshPresetLabels;
export function isShippedDshPreset(preset: DshPreset): boolean { return Object.hasOwn(shippedDshPresetLabels, preset); }

/** DSH file-effect permission modes exposed by its public sandbox-policy profile. */
export const dshWorkspacePermissionLabels = {
  'read-only': '只读（禁止修改工作区）',
  'workspace-write': '工作区可写（仅当前题目目录）',
  'danger-full-access': '完整访问（DSH 不限制文件修改）',
} as const;
export type DshWorkspacePermission = keyof typeof dshWorkspacePermissionLabels;

/** 作答与评分共用的 DSH 路径、profile、权限链。模型选择由各自调用方提供。 */
export function dshWorkspaceOptionsFromEnvironment(env: NodeJS.ProcessEnv = process.env) {
  return {
    dshRoot: resolve(env.BENCH_DSH_ROOT || join(homedir(), 'Documents', 'deepseek-harness')),
    dshHome: resolve(env.BENCH_DSH_HOME || env.DSH_HOME || join(homedir(), '.dsh')),
    profile: env.BENCH_DSH_PROFILE || 'sdk',
    workspacePermission: resolveDshWorkspacePermission(env.BENCH_DSH_WORKSPACE_PERMISSION || env.DSH_PERMISSION_MODE || 'workspace-write'),
  };
}

export function resolveDshWorkspacePermission(value: string): DshWorkspacePermission {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'full' || normalized === 'danger') return 'danger-full-access';
  if (Object.hasOwn(dshWorkspacePermissionLabels, normalized)) return normalized as DshWorkspacePermission;
  throw new Error('DSH 工作区权限必须是 read-only、workspace-write 或 danger-full-access。');
}

export function resolveDshPreset(value: string): DshPreset {
  const entered = value.trim().toLowerCase();
  const normalized = entered.replace(/模式$/, '').trim();
  for (const [id, label] of Object.entries(dshPresetLabels)) {
    if (entered === id || entered === label.toLowerCase() || normalized === id || normalized === label.toLowerCase()) return id as DshPreset;
  }
  throw new Error('DSH 模式必须是 ' + Object.keys(dshPresetLabels).join('、') + ' 或对应中文名称。');
}

/* ── 项目自己的 pi-ai 供应商档案 ─────────────────────────────────────────────
 * 供应商档案是**本项目拥有**的文件 data/provider-profiles.json。它既不改写用户的
 * DSH home，也不碰 profiles/<name>/cordis.patch.yml：那份补丁层带注释、由 DSH 自己的
 * 设置界面维护，覆盖式写入会连注释一起毁掉，改坏它 DSH 本身都可能起不来。
 *
 * 档案只存**凭据引用名**（apiKeyEnv），密钥值永不入库、永不回显。读取与校验在父进程
 * 完成：这里读的是 JSON，不需要第二套 YAML 语义。作答会话通过一个额外的
 * launch patch 层拿到这些路由，见 providerPatchRows。
 */

/** 项目档案接受的 pi-ai 协议；顺序与取值对齐 DSH 的 supportedProtocols。 */
export const providerProfileApis = ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'] as const;
/** 可用 compat.thinkingFormat 命名的推理方言（镜像 DSH 的 SUPPORTED_THINKING_FORMATS）。 */
export const providerThinkingFormats = ['openai', 'deepseek', 'openrouter', 'together', 'baseten', 'zai', 'qwen', 'chat-template', 'qwen-chat-template', 'string-thinking', 'ant-ling'] as const;
/** 可声明的思考等级（镜像 DSH 的 THINKING_LEVELS，按升级顺序）。 */
export const providerThinkingLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
/** 可声明的输入模态（镜像 DSH 的 MODALITIES）。 */
export const providerInputModalities = ['text', 'image'] as const;

/** 一个模型档案：只有 id 必填，其余留给 DSH 的目录默认值。 */
export interface ProviderModelProfile {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  input?: string[];
  /**
   * 等级名 → 发给端点的拼写；off 允许留空（null）表示「支持但不发参数」。
   * false 表示该模型不支持推理。省略则沿用 DSH 目录里该模型的能力。
   */
  reasoningEfforts?: Record<string, string | null> | false;
}

/** 一个供应商档案；providers 字典的键就是 DSH 的路由 ID，id 只是同值的自述字段。 */
export interface ProviderProfile {
  id: string;
  displayName?: string;
  api: (typeof providerProfileApis)[number];
  baseURL: string;
  apiKeyEnv?: string;
  compat?: { thinkingFormat?: string };
  models: ProviderModelProfile[];
}

export interface ProjectProviderStore {
  version: 1;
  providers: Record<string, ProviderProfile>;
}

export interface ProviderFieldError { field: string; message: string }

/**
 * 档案里的一个 provider 投影成 DSH 补丁层字典的值：路由键由外层字典给出，不重复写 id。
 * 字段顺序与 DSH 自己文档里的示例一致，导出的 YAML 片段因此可读。
 */
export function providerProfileValue(profile: ProviderProfile): Record<string, unknown> {
  return {
    ...(profile.displayName === undefined ? {} : { displayName: profile.displayName }),
    api: profile.api,
    baseURL: profile.baseURL,
    ...(profile.apiKeyEnv === undefined ? {} : { apiKeyEnv: profile.apiKeyEnv }),
    ...(profile.compat === undefined ? {} : { compat: profile.compat }),
    models: profile.models.map(model => ({
      id: model.id,
      ...(model.name === undefined ? {} : { name: model.name }),
      ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
      ...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),
      ...(model.input === undefined ? {} : { input: [...model.input] }),
      ...(model.reasoningEfforts === undefined ? {} : { reasoningEfforts: model.reasoningEfforts }),
    })),
  };
}

/** 档案默认位置：packages/evaluation/src/dsh.ts 上溯三层即仓库根，与 data/experiments 同一基准。 */
export const projectProviderStorePath = fileURLToPath(new URL('../../../data/provider-profiles.json', import.meta.url));

/**
 * 注入层的行 id 前缀：每条项目路由各占一行，id 为 `<前缀>-<路由>`，同一路由因此只注册一次。
 * 行 id 同时是这条路由的设置命名空间，所以它必须跟着路由走、不能共用一个常量。
 */
export const projectProviderRowPrefix = 'fsa-pi-ai-provider';
/** 承载单条路由的插件：0.2.3-alpha.3 起适配器行不再接受第二个实例（服务 piAiProviders 只能提供一次）。 */
const projectProviderPluginName = '@deepseek-ai/dsh-llm-pi-ai/provider';
const providerIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const credentialRefPattern = /^[A-Za-z_][A-Za-z0-9_]*$/;
const maxProviders = 64;
const maxModelsPerProvider = 256;
/** contextWindow / maxTokens 的上界：再大就不是模型容量而是手误。 */
const maxCapacity = 100_000_000;

/** 可见文本且不超长；控制字符会被 YAML 或 HTTP 头拒绝，这里先挡住。 */
function visible(value: string, maximum: number): boolean {
  if (value.length < 1 || value.length > maximum) return false;
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return false;
  }
  return true;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const positiveInteger = (value: unknown, maximum: number): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= maximum ? value : null;

function validateModel(raw: unknown, index: number, errors: ProviderFieldError[]): ProviderModelProfile | null {
  const at = 'models[' + String(index) + ']';
  if (!isPlainObject(raw)) { errors.push({ field: at, message: '每个模型必须是一个对象。' }); return null; }
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!visible(id, 200)) { errors.push({ field: at + '.id', message: '模型 ID 必须是 1–200 个可见字符。' }); return null; }
  const model: ProviderModelProfile = { id };
  if (raw.name !== undefined) {
    if (typeof raw.name !== 'string' || !visible(raw.name.trim(), 200)) { errors.push({ field: at + '.name', message: '显示名必须是 1–200 个可见字符。' }); return null; }
    model.name = raw.name.trim();
  }
  for (const field of ['contextWindow', 'maxTokens'] as const) {
    if (raw[field] === undefined) continue;
    const value = positiveInteger(raw[field], maxCapacity);
    if (value === null) { errors.push({ field: at + '.' + field, message: field + ' 必须是正整数（不超过 ' + String(maxCapacity) + '）。' }); return null; }
    model[field] = value;
  }
  if (raw.input !== undefined) {
    if (!Array.isArray(raw.input)) { errors.push({ field: at + '.input', message: '输入模态必须是数组。' }); return null; }
    const input: string[] = [];
    for (const modality of raw.input) {
      if (typeof modality !== 'string' || !(providerInputModalities as readonly string[]).includes(modality)) {
        errors.push({ field: at + '.input', message: '输入模态只能是 text 或 image。' }); return null;
      }
      if (!input.includes(modality)) input.push(modality);
    }
    model.input = input;
  }
  if (raw.reasoningEfforts !== undefined) {
    if (raw.reasoningEfforts === false) model.reasoningEfforts = false;
    else if (!isPlainObject(raw.reasoningEfforts)) {
      errors.push({ field: at + '.reasoningEfforts', message: '思考等级表必须是「等级名: 拼写」对象，或 false 表示不支持推理。' }); return null;
    } else {
      const table: Record<string, string | null> = {};
      let declared = 0;
      for (const [level, wire] of Object.entries(raw.reasoningEfforts)) {
        if (!(providerThinkingLevels as readonly string[]).includes(level)) {
          errors.push({ field: at + '.reasoningEfforts.' + level, message: '未知思考等级；可用：' + providerThinkingLevels.join('、') + '。' }); return null;
        }
        if (wire === null || wire === '') {
          // DSH 只允许 off 留空（支持但不发参数）；其它等级留空会让整条路由在启动时不可用。
          if (level !== 'off') { errors.push({ field: at + '.reasoningEfforts.' + level, message: '只有 off 可以留空（表示不发参数）；其它等级必须写明发给端点的拼写。' }); return null; }
          table[level] = null;
        } else if (typeof wire === 'string' && visible(wire, 64)) {
          table[level] = wire;
          if (level !== 'off') declared += 1;
        } else {
          errors.push({ field: at + '.reasoningEfforts.' + level, message: '拼写必须是 1–64 个可见字符的字符串。' }); return null;
        }
      }
      // DSH 拒绝「只有 off」的思考等级表：那既不表示继承也不表示禁用，只会在启动时报错。
      if (declared === 0) { errors.push({ field: at + '.reasoningEfforts', message: '思考等级表至少要有一个 off 以外的等级；不支持推理请填 false，或整项留空沿用目录能力。' }); return null; }
      model.reasoningEfforts = table;
    }
  }
  return model;
}

/**
 * 字段级校验：只接受已知字段并归一化，返回值可直接写盘、也可直接注入 DSH。
 * 未知顶层字段被忽略而不是报错——它可能是更新版本写的，旧版本读它不该整体失败。
 */
export function validateProviderProfile(id: string, raw: unknown): { profile: ProviderProfile | null; errors: ProviderFieldError[] } {
  const errors: ProviderFieldError[] = [];
  if (!isPlainObject(raw)) return { profile: null, errors: [{ field: 'id', message: '供应商档案必须是一个对象。' }] };
  if (!providerIdPattern.test(id)) return { profile: null, errors: [{ field: 'id', message: '供应商 ID 必须是 1–64 位字母、数字、点、下划线或连字符，且以字母或数字开头。' }] };
  const profile: ProviderProfile = { id, api: 'openai-completions', baseURL: '', models: [] };
  if (raw.displayName !== undefined) {
    if (typeof raw.displayName !== 'string' || !visible(raw.displayName.trim(), 120)) { errors.push({ field: 'displayName', message: '显示名必须是 1–120 个可见字符。' }); return { profile: null, errors }; }
    profile.displayName = raw.displayName.trim();
  }
  if (typeof raw.api !== 'string' || !(providerProfileApis as readonly string[]).includes(raw.api)) {
    errors.push({ field: 'api', message: '协议必须是 ' + providerProfileApis.join(' / ') + ' 之一。' }); return { profile: null, errors };
  }
  profile.api = raw.api as ProviderProfile['api'];
  if (typeof raw.baseURL !== 'string' || !visible(raw.baseURL.trim(), 2000)) {
    errors.push({ field: 'baseURL', message: '端点必须是 1–2000 个可见字符的 http(s) 地址。' }); return { profile: null, errors };
  }
  const baseURL = raw.baseURL.trim();
  let parsed: URL;
  try { parsed = new URL(baseURL); } catch { errors.push({ field: 'baseURL', message: '端点不是合法的 URL。' }); return { profile: null, errors }; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') { errors.push({ field: 'baseURL', message: '端点必须是 http 或 https。' }); return { profile: null, errors }; }
  // 用户名/口令形式的端点会把密钥写进档案：档案永不存密钥，这里直接拒绝。
  if (parsed.username !== '' || parsed.password !== '') { errors.push({ field: 'baseURL', message: '端点不能带用户名或口令；请改用凭据引用名。' }); return { profile: null, errors }; }
  profile.baseURL = baseURL;
  if (raw.apiKeyEnv !== undefined) {
    if (typeof raw.apiKeyEnv !== 'string' || !credentialRefPattern.test(raw.apiKeyEnv.trim())) {
      errors.push({ field: 'apiKeyEnv', message: '凭据引用名只能是环境变量样式（字母或下划线开头，仅字母数字下划线），例如 STEPFUN_API_KEY。' }); return { profile: null, errors };
    }
    profile.apiKeyEnv = raw.apiKeyEnv.trim();
  }
  if (raw.compat !== undefined) {
    if (!isPlainObject(raw.compat)) { errors.push({ field: 'compat', message: 'compat 必须是对象。' }); return { profile: null, errors }; }
    const unknown = Object.keys(raw.compat).filter(key => key !== 'thinkingFormat');
    if (unknown.length > 0) { errors.push({ field: 'compat.' + String(unknown[0]), message: '本项目只代理 compat.thinkingFormat；其余 compat 开关请在 DSH 自己的设置里配置。' }); return { profile: null, errors }; }
    if (raw.compat.thinkingFormat !== undefined) {
      if (typeof raw.compat.thinkingFormat !== 'string' || !(providerThinkingFormats as readonly string[]).includes(raw.compat.thinkingFormat)) {
        errors.push({ field: 'compat.thinkingFormat', message: '思考方言必须是 ' + providerThinkingFormats.join(' / ') + ' 之一。' }); return { profile: null, errors };
      }
      profile.compat = { thinkingFormat: raw.compat.thinkingFormat };
    }
  }
  if (!Array.isArray(raw.models) || raw.models.length === 0) { errors.push({ field: 'models', message: '至少要声明一个模型。' }); return { profile: null, errors }; }
  if (raw.models.length > maxModelsPerProvider) { errors.push({ field: 'models', message: '一个供应商最多声明 ' + String(maxModelsPerProvider) + ' 个模型。' }); return { profile: null, errors }; }
  const models: ProviderModelProfile[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of raw.models.entries()) {
    const model = validateModel(entry, index, errors);
    if (model === null) return { profile: null, errors };
    if (seen.has(model.id)) { errors.push({ field: 'models[' + String(index) + '].id', message: '模型 ID 重复：' + model.id }); return { profile: null, errors }; }
    seen.add(model.id);
    models.push(model);
  }
  profile.models = models;
  return { profile, errors };
}

export const emptyProviderStore = (): ProjectProviderStore => ({ version: 1, providers: {} });

/**
 * 读取并**投影**档案：只保留已知字段与已通过校验的条目，任何手改错误都降级为 issues，
 * 绝不抛出——一份写坏的档案不能让作答会话或目录接口整体失败。
 */
export function readProjectProviderStore(path: string): { store: ProjectProviderStore; issues: string[] } {
  const store = emptyProviderStore();
  const issues: string[] = [];
  if (!existsSync(path)) return { store, issues };
  let parsed: unknown;
  try { parsed = JSON.parse(readFileSync(path, 'utf8')); }
  catch { return { store, issues: ['档案不是合法 JSON，已按空档案处理（档案内容不回显）。'] }; }
  if (!isPlainObject(parsed) || parsed.version !== 1) return { store, issues: ['档案 version 不是 1；本版本不认识的档案不参与作答。'] };
  if (!isPlainObject(parsed.providers)) return { store, issues: ['档案缺少 providers 字典。'] };
  const entries = Object.entries(parsed.providers);
  if (entries.length > maxProviders) issues.push('档案声明了超过 ' + String(maxProviders) + ' 个供应商，多余的已忽略。');
  for (const [id, raw] of entries.slice(0, maxProviders)) {
    const { profile, errors } = validateProviderProfile(id, raw);
    if (profile === null) { issues.push('供应商 ' + id + ' 未通过校验：' + errors.map(issue => issue.field + ' ' + issue.message).join('；')); continue; }
    store.providers[id] = profile;
  }
  return { store, issues };
}

/** 原子写入（同目录 .tmp + rename）：半截文件不会被下一次读取当成有效档案。 */
export function writeProjectProviderStore(path: string, store: ProjectProviderStore): void {
  const absolute = resolve(path);
  const directory = dirname(absolute);
  mkdirSync(directory, { recursive: true });
  const temporary = join(directory, basename(absolute) + '.tmp-' + String(process.pid));
  writeFileSync(temporary, JSON.stringify({ version: 1, providers: store.providers }, null, 2) + String.fromCharCode(10), 'utf8');
  renameSync(temporary, absolute);
}

/**
 * 注入层的内容：项目档案的**每条路由各一行** `@deepseek-ai/dsh-llm-pi-ai/provider`，
 * 而不是改写 profile 补丁层里那条既有的 llm-pi-ai，也不是再挂一个适配器实例——
 * 补丁层的 config 是整块替换的，改写它会连用户手工声明的供应商（stepfun、mimo 等）
 * 一起抹掉；而适配器实例只能有一个：它把 `ctx.piAiProviders` 作为服务提供出去，
 * cordis 对同名服务直接报「has been registered at」，第二个实例根本挂不上
 * （0.2.3-alpha.3 起；表现是项目路由在 session/query 阶段报 `no adapter registered`）。
 *
 * provider 行按「声明在适配器行之后者生效」的规则叠加：适配器自己的 providers 字典
 * 保持原样、继续服务它声明的供应商，项目路由只覆盖同名路由。
 * 同一层里先 insert 再按 id 配置，语义是「没有就插入、已存在（例如之前导出过）就覆盖」。
 * 档案为空时返回 null，不产生任何层——未配置项目供应商的会话与改动前逐字节相同。
 */
export function providerPatchRows(store: ProjectProviderStore): unknown[] | null {
  const rows = Object.entries(store.providers).map(([id, profile]) => ({
    id: projectProviderRowPrefix + '-' + id,
    name: projectProviderPluginName,
    config: { provider: id, ...providerProfileValue(profile) },
  }));
  if (rows.length === 0) return null;
  // 先 insert 再按 id 配置，语义是「没有就插入、已存在（例如之前导出过）就覆盖」。
  return [{ insert: rows }, ...rows.map(row => ({ id: row.id, name: row.name, config: row.config }))];
}

export interface DshRunOptions {
  dshRoot: string;
  dshHome: string;
  workspace: string;
  profile?: string;
  provider: string;
  model: string;
  reasoningEffort: string;
  agentPreset?: DshPreset;
  /** DSH sandbox-policy file permission; defaults to workspace-write for coding tasks. */
  workspacePermission?: DshWorkspacePermission;
  /** 本次作答的运行资料目录；调用方只能在 SDK close 确认后清理。 */
  scratchDirectory?: string;
  /**
   * 项目供应商档案。省略时读取项目自己的 data/provider-profiles.json；
   * 测试注入以覆盖「档案声明了新供应商」与「档案为空」两条路径。
   */
  providerStore?: ProjectProviderStore;
  modelTrial?: ModelTrial;
  /** DSH 的每次模型请求输出上限，不是整题 Token 预算。 */
  maxTokens: number;
  sessionId: string;
  prompt: string;
  timeoutMs: number;
  /**
   * DSH 会话 initialize 的等待上限。
   *
   * 为什么需要：DSH 的默认值是 **10 秒**（sdk/client/src/launch.ts 的
   * DEFAULT_INITIALIZE_TIMEOUT_MS），那是按**单进程**启动估的。并行测评会同时拉起
   * N 个 DSH 进程，每个都要加载 profile、插件与适配器；实测 3 路并行时第 4 个会话
   * 在 10 秒处超时（「initialize timed out after 10000ms waiting for dsh profile "sdk"」），
   * 那一次整轮 55 题只跑完 4 题就 failed。
   */
  initializeTimeoutMs?: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  /**
   * 作答过程中的实时事件回调（思考/输出片段、工具调用等）。
   * 只用于给操作者看「正在发生什么」，不参与判定：判定仍然只依据落盘的最终结果，
   * 因此回调抛错或缺失都不改变作答语义。
   */
  onEvent?: (event: DshEvent) => void;
}

export interface DshInstallation {
  dshRoot: string;
  sdkPath: string;
  cliPath: string;
  version: string;
}

export interface DshRunResult {
  finishReason: string;
  durationMs: number;
  finalResponse: string;
  /** 当前 SDK 未公开完整计费汇总；不能把可见消息的 usage 当成总费用。 */
  usage: null;
  modelReceipt?: ModelReceipt;
  diagnostics?: ReturnType<typeof modelDiagnostics>;
  /** 从 assistant/message 的 reasoning 内容块统计；字符数不是 token 用量。 */
  reasoning: DshReasoningStats;
  /** null 表示未向 DSH 指定思考等级，沿用对应供应商/模型配置。 */
  requestedModel: { provider: string; model: string; reasoningEffort: string | null; maxTokens: number };
  requestedPreset: DshPreset;
  observedPresets: DshPreset[];
  presetFingerprint: string;
  /** SDK 消息归属的路由，不能当作供应商实际响应模型版本。 */
  observedRoutes: { provider: string; model: string }[];
  responseModels: string[];
  dshVersion: string;
  runtimeClosed: true;
  /** SDK close 只证明所拥有的运行时退出；强制退出不能证明脱离的工具进程均退出。 */
  cleanupScope: 'sdk-runtime';
}

/** 一次作答中 DSH 实际暴露给宿主的思考内容规模；只统计 reasoning 块。 */
export interface DshReasoningStats {
  /** Unicode 码点数，不是 UTF-16 长度，也不是 token 数。 */
  characters: number;
  blocks: number;
  /** 含至少一个 reasoning 块的 assistant 消息数。 */
  messages: number;
  /** 单个 reasoning 块的最大字符数。 */
  longestBlock: number;
}

export interface DshEvent { type: string; data: Record<string, unknown> }
export interface DshNotification { method: string; params: Record<string, unknown> }
export interface DshHarness {
  /** SDK 高层 run 会略过首条 prompt 收件前的配置事件；独立订阅保留实际预设事实。 */
  client?: { subscribe(filter: (notification: DshNotification) => boolean): { tryNext(): DshNotification | undefined; close(): void } };
  run(prompt: string, options: { sessionId: string; onNotification: (notification: DshNotification) => void }): Promise<{
    finalResponse: string;
    events: DshEvent[];
  }>;
  close(): Promise<void>;
}
export interface DshLaunchOptions {
  dshBin: string;
  dshHome: string;
  processCwd: string;
  cwd: string;
  profile: string;
  provider: string;
  model: string;
  reasoningEffort?: string;
  maxTokens: number;
  patches: string[];
  env: NodeJS.ProcessEnv;
}
export interface DshDependencies {
  createHarness?: (options: DshLaunchOptions) => DshHarness;
}

export class DshCleanupError extends AggregateError {
  constructor(errors: unknown[], readonly scratchDirectory: string) {
    super(errors, `DSH 运行时回收未确认；停止后续作答并保留 ${scratchDirectory}。`);
    this.name = 'DshCleanupError';
  }
}

/** 仅校验显式安装目录，不启动 DSH、不发现用户目录、不读取凭据。 */
export function checkDshInstallation(dshRoot: string): DshInstallation {
  const root = realpathSync(dshRoot);
  const file = (path: string): string => {
    const absolute = realpathSync(join(root, path));
    const suffix = relative(root, absolute);
    if (suffix === '..' || suffix.startsWith('..\\') || suffix.startsWith('../') || isAbsolute(suffix) || !statSync(absolute).isFile()) {
      throw new Error(`DSH 安装文件必须位于指定目录内：${path}`);
    }
    return absolute;
  };
  const sdk = JSON.parse(readFileSync(file('packages/sdk/client/package.json'), 'utf8')) as { name?: string; version?: string };
  const cli = JSON.parse(readFileSync(file('apps/cli/package.json'), 'utf8')) as { name?: string; version?: string };
  if (sdk.name !== '@deepseek-ai/dsh-sdk-client' || cli.name !== '@deepseek-ai/dsh'
    || typeof sdk.version !== 'string' || sdk.version.length === 0 || sdk.version !== cli.version) {
    throw new Error('DSH 的 SDK 与 CLI 包身份或版本不一致，请完成同一版本的构建。');
  }
  return { dshRoot: root, sdkPath: file('packages/sdk/client/lib/index.js'), cliPath: file('apps/cli/lib/bin.js'), version: sdk.version };
}

/**
 * 预设挂载的前置条件：只读文件与安装目录内的路径，不启动 DSH、不调用模型、不读凭据。
 * 若 --check 不校验这些，预设资产缺失时仍会报「本地预检通过」，掩盖真实作答的失败。
 */
export function checkDshPresetAssets(dshRoot: string, presets: readonly DshPreset[]): string[] {
  const installation = checkDshInstallation(dshRoot);
  const checked: string[] = [];
  for (const preset of presets) {
    // 订阅插件预设在 DSH 运行期注册，没有 web-app 补丁资产；是否可挂载由 runDsh 校验。
    if (!isShippedDshPreset(preset)) continue;
    const path = shippedPresetPatch(preset);
    const absolute = realpathSync(join(installation.dshRoot, path));
    const suffix = relative(installation.dshRoot, absolute);
    if (suffix === '' || suffix.startsWith('..') || isAbsolute(suffix) || !statSync(absolute).isFile()) throw new Error(`DSH 预设资产越出安装目录：${path}`);
    // 补丁层解不出来就无法用它替代已删除的 includeShippedRoot/roots 装载预设。
    checkPresetPatchText(readFileSync(absolute, 'utf8'), preset, path);
    checked.push(path);
  }
  realpathSync(join(installation.dshRoot, presetRegistryModule));
  return checked;
}

function childEnvironment(env: NodeJS.ProcessEnv, dshHome: string, workspacePermission: DshWorkspacePermission): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    const name = key.toUpperCase();
    if (!name.startsWith('BENCH_') && !['NODE_OPTIONS', 'NODE_PATH', 'DSH_HOME', 'DSH_SUBSCRIPTION_EXPERIMENT'].includes(name)) clean[key] = value;
  }
  clean.DSH_HOME = dshHome;
  clean.DSH_PERMISSION_MODE = workspacePermission;
  clean.DSH_TELEMETRY_DISABLED = '1';
  return clean;
}

/** 预设补丁层的相对路径；DSH 把它作为 web-app bundle 的 `dsh.bundle.patch` 第二层交付。 */
const shippedPresetPatch = (preset: DshPreset): string => `packages/bundle/web-app/presets/${preset}.patch.yml`;

/** DSH 在 web-app 补丁层里标记「agent 平面移到预设之后」的那句注释。 */
export const agentPlaneMarker = '# ── the agent plane moves behind agent presets';

/**
 * 迁移平面里被 web 面禁用的宿主行 id：SDK 会话据此把宿主平面让给预设。
 *
 * 按**结构**取，不按注释文本截断。旧写法用终点注释 `# The preset roster.` 收尾，
 * DSH 0.2.2-rc.1 把这句改名成 `# The preset selection registry …`，截断于是**静默**
 * 失效、平面一路延伸到文件末尾：那么一天谁在平面之后加一条 disabled 行，它就会被
 * 混进启动补丁。这里改为「顶层 `- id: X` 的下一行（跳过空行与注释）是不是
 * `disabled: true`」，增删注释不再改变解析结果。
 *
 * 扫描在第一条顶层 `- insert:` 处停止：注册表 insert 就是这段平面的终点，后面的行属于
 * 别的区块，不该被当成「预设缺席时要让出的宿主行」。
 *
 * 起点注释仍要求存在：它是「这段行属于 agent 平面」的意图声明。整段机制被移除时
 * 应当重新同步，而不是靠猜继续启动。
 */
export function agentPlaneDisabledRows(patchText: string): string[] {
  const start = patchText.indexOf(agentPlaneMarker);
  if (start < 0) throw new Error('DSH 未提供可识别的 Agent 预设迁移配置；拒绝把 SDK 默认工具标为指定模式。');
  const lines = patchText.slice(start).split(/\r?\n/);
  const rows: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    // 注册表 insert 是这段平面的终点；后面的行属于别的区块。
    if (lines[index]!.trimEnd() === '- insert:') break;
    const id = /^- id: ([a-z0-9-]+)$/.exec(lines[index]!.trimEnd());
    if (id === null) continue;
    let next = index + 1;
    while (next < lines.length && (lines[next]!.trim() === '' || lines[next]!.trimStart().startsWith('#'))) next += 1;
    if (lines[next]?.trim() === 'disabled: true') rows.push(id[1]!);
  }
  return rows;
}

/** 预设注册表插件：新机制下由插入行声明，不再从 preset 包源码路径读取。 */
const presetRegistryModule = 'packages/preset/agent-preset-registry/lib/index.js';

/** 预设声明的插件名；一条配置就是一个 PresetDefinition，注册表按 config.id 建行。 */
const presetDeclarationName = '@deepseek-ai/dsh-agent-preset';

/**
 * 校验一份预设补丁层的文本：顶层必须是补丁数组，且插入项里有一条
 * `@deepseek-ai/dsh-agent-preset` 声明，`config.id` 正是本次请求的预设。
 * 只认声明块自身的写法；拿不到声明就不能假装预设已挂载。
 */
function checkPresetPatchText(text: string, preset: DshPreset, path: string): void {
  const lines = text.split(/\r?\n/).filter(line => line.trim() !== '' && !line.trimStart().startsWith('#'));
  if (lines[0] !== '- insert:') throw new Error(`DSH 预设补丁层顶层必须是插入项数组：${path}`);
  const declared = lines.some(line => line.trim() === `name: '${presetDeclarationName}'`);
  const keyed = lines.some(line => line.trim() === `id: ${preset}`);
  if (!declared || !keyed) throw new Error(`DSH 预设补丁层没有声明 ${preset}：${path}`);
}

/** SDK 公开支持 launch patches；其 initialize 没有 agentPreset 参数。 */
function preparePreset(
  installation: DshInstallation, preset: DshPreset, scratch: string,
  providerStore: ProjectProviderStore = emptyProviderStore(),
  runtimeDigest?: string,
  experiment?: { sessionId: string; trial: ModelTrial; provider: string; model: string },
): { patch: string; presets: string[]; fingerprint: string } {
  // 资产必须在安装目录内：越界或缺失一律拒绝，不用未校验的路径继续启动。
  const readAsset = (path: string): string => {
    const absolute = realpathSync(join(installation.dshRoot, path));
    const suffix = relative(installation.dshRoot, absolute);
    if (suffix === '' || suffix.startsWith('..') || isAbsolute(suffix) || !statSync(absolute).isFile()) throw new Error(`DSH 预设资产越出安装目录：${path}`);
    return absolute;
  };
  const scopeModule = readAsset('packages/core/scope/lib/index.js');
  const registryModule = readAsset(presetRegistryModule);
  // 预设资产来自随发行版的补丁层：整份文本原样作为第二层补丁交给 DSH 的 --patch，
  // 与 DSH 自己装载它的方式一致，因此不需要（也不能）把它塞回 JSON 补丁。
  let presetText: string | undefined;
  if (isShippedDshPreset(preset)) {
    const presetAsset = readAsset(shippedPresetPatch(preset));
    presetText = readFileSync(presetAsset, 'utf8');
    checkPresetPatchText(presetText, preset, presetAsset);
  } else if (runtimeDigest === undefined) {
    throw new Error('DSH 运行期预设 ' + preset + ' 缺少已安装插件的内容身份。');
  }
  const web = readFileSync(readAsset('packages/bundle/web-app/cordis.patch.yml'), 'utf8');
  const disabled = agentPlaneDisabledRows(web);
  if (disabled.length === 0) throw new Error('DSH 未提供可识别的 Agent 预设迁移配置；拒绝把 SDK 默认工具标为指定模式。');
  mkdirSync(scratch, { recursive: true });
  const bridge = join(scratch, 'preset-bridge.mjs');
  // 预装失败阻止 SDK readiness。注册表按声明注册预设行，声明在宿主树里可能晚于本插件激活，
  // 因此在首个 prompt 前按 list() 轮询等待，再挂载父作用域；子 Agent 由 composeFrom 继承同一修订。
  writeFileSync(bridge, `import { createScope } from ${JSON.stringify(pathToFileURL(scopeModule).href)};
export const name = 'fsa-preset-bridge';
import { writeFileSync } from 'node:fs';
export const inject = ['agentPresets', 'subagentModelSelection', 'dynamicCordisRunner'${experiment ? ", 'subscriptionModelExperiment', 'llm'" : ''}];
const experiment = ${JSON.stringify(experiment ?? null)};
const presetId = ${JSON.stringify(preset)};
export async function apply(ctx) {
  if (experiment) {
    const { trial, provider, model } = experiment;
    const proof = ctx.subscriptionModelExperiment.snapshot(provider, model, presetId);
    if (proof.advisorEnabled !== false || proof.protocol !== 1 || proof.arm !== trial.arm || proof.family !== trial.family || proof.build !== trial.build || proof.execution !== (trial.arm === 'optimized')) {
      throw new Error('订阅插件专项实验分组或实现发生漂移，拒绝作答。');
    }
    if (trial.qoder) {
      if (provider !== 'qoder') throw new Error('Qoder limits require the Qoder route');
      const info = await ctx.llm.resolveModelInfo(provider, model);
      proof.qoder = { contextWindow: info?.context?.contextWindow, maxTokens: info?.defaultMaxTokens };
      if (proof.qoder.contextWindow !== trial.qoder.contextWindow || proof.qoder.maxTokens !== trial.qoder.maxTokens) {
        throw new Error('Qoder 实际预算与实验不一致，拒绝作答：' + JSON.stringify(proof.qoder));
      }
    }
    writeFileSync(new URL('./model-receipt.json', import.meta.url), JSON.stringify(proof), { flag: 'wx' });
    const totals = ctx.subscriptionModelExperiment.watch(experiment.sessionId);
    ctx.on('session/event', (session, event) => {
      if (event.type === 'turn/end' && (session.header?.id ?? session.id) === experiment.sessionId) {
        writeFileSync(new URL('./model-tools.json', import.meta.url), JSON.stringify(totals()), { flag: 'wx' });
      }
    }, { global: true });
  }
  const parent = createScope(ctx, {});
  ctx.effect(() => () => parent.dispose(), 'fsa.presetScope');
  const deadline = Date.now() + 30000;
  for (;;) {
    const declared = (await ctx.agentPresets.list()).find(row => row.id === presetId);
    if (declared !== undefined) {
      if (declared.broken !== undefined) throw new Error('DSH 预设 ' + presetId + ' 无法激活：' + declared.broken);
      break;
    }
    if (Date.now() >= deadline) throw new Error('DSH 预设 ' + presetId + ' 未在本进程中注册；拒绝以默认组合开始作答。');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  await ctx.agentPresets.mount(parent.ctx, presetId);
  // 0.4.0 起第三个参数只接受 EventOptions；布尔 true 不再表示 prepend。
  ctx.on('agent/created', ({ agent }) => {
    let actual = ctx.agentPresets.composedPreset(agent.ctx);
    if (actual === undefined) actual = ctx.agentPresets.composeFrom(agent.ctx, parent.ctx);
    if (actual !== presetId) throw new Error('DSH Agent preset differs from the requested benchmark preset');
    // 0.3.0 起 SDK server 在创建会话时自行挂载注册表默认预设并写 session header，日志里不再出现
    // 选择事件；作答确认读的是 agent-preset/selected 事件，因此这里总是补写一条，header 不一致则拒绝。
    const recorded = agent.session.header.agentPreset;
    if (recorded !== undefined && recorded !== actual) throw new Error('DSH Agent preset header differs from the requested benchmark preset');
    agent.session.append('agent-preset/selected', { agentPreset: actual });
  }, { prepend: true });
  ctx.provide('fsaPresetReady', true);
}
`, { encoding: 'utf8', flag: 'wx' });
  const presetPatch = presetText === undefined ? undefined : join(scratch, 'preset.patch.yml');
  if (presetPatch !== undefined && presetText !== undefined) writeFileSync(presetPatch, presetText, { encoding: 'utf8', flag: 'wx' });
  const patch = join(scratch, 'launch.patch.json');
  writeFileSync(patch, JSON.stringify([
    ...disabled.map(id => ({ id, disabled: true })),
    { id: 'session-persistence-jsonl', config: { root: join(scratch, 'sessions') } },
    { id: 'storage-json', config: { root: join(scratch, 'storages') } },
    { id: 'attachment-local', config: { dshHome: join(scratch, 'attachments-home') } },
    { id: 'sdk-jsonrpc-server', inject: ['sdkAppStartup', 'loader', 'fsaPresetReady'], config: { maxTokensAsSuccess: false } },
    { insert: [
      { id: 'subagent-model-selection-settings', name: '@deepseek-ai/dsh-tool-subagent/model-selection-settings' },
      { id: 'cordis-host-runner', name: '@deepseek-ai/dsh-cordis-host-runner' },
      // 注册表在新版只有 default 与 selectedDefault；includeShippedRoot/roots 已删除，由声明行承担预设资产。
      { id: 'agent-preset-registry', name: pathToFileURL(registryModule).href, config: { default: preset } },
      { id: 'fsa-preset-bridge', name: pathToFileURL(bridge).href },
    ] },
  ], null, 2), { encoding: 'utf8', flag: 'wx' });
  // 项目自己的 pi-ai 供应商档案作为**额外的 launch patch 层**注入：它与预设层并列，
  // 排在 --patch 顺序的最后，因此项目档案与 profile 补丁层冲突时以项目档案为准。
  // 档案为空时这一层根本不存在，会话挂载内容与改动前完全相同。
  const providerRows = providerPatchRows(providerStore);
  const providerPatch = providerRows === null ? undefined : (() => {
    const file = join(scratch, 'project-providers.patch.json');
    writeFileSync(file, JSON.stringify(providerRows, null, 2), { encoding: 'utf8', flag: 'wx' });
    return file;
  })();
  // 指纹代表本次实际挂载内容：预设声明文本 + 迁移平面让出的宿主行 + 项目供应商层。
  // 少了最后一项，改供应商档案不会改变指纹，两次配置不可比的作答会被当成同一条件。
  // 平面按行 id 计入而不是按注释原文：注释改写不影响会话内容，不该改变指纹。
  const digest = presetText === undefined
    ? createHash('sha256').update('runtime-preset:' + preset + '\0' + runtimeDigest).update(JSON.stringify(disabled))
    : createHash('sha256').update(presetText).update(JSON.stringify(disabled));
  if (providerRows !== null) digest.update(JSON.stringify(providerRows));
  return {
    patch, presets: [...(presetPatch === undefined ? [] : [presetPatch]), ...(providerPatch === undefined ? [] : [providerPatch])],
    fingerprint: digest.digest('hex'),
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 只读统计：assistant/message 的 reasoning 块是 DSH 已暴露的思考内容，不推断隐藏 token。 */
function reasoningStats(events: readonly DshEvent[]): DshReasoningStats {
  let characters = 0;
  let blocks = 0;
  let messages = 0;
  let longestBlock = 0;
  for (const event of events) {
    if (event.type !== 'assistant/message') continue;
    const message = event.data.message;
    if (!record(message) || !Array.isArray(message.content)) continue;
    let hasReasoning = false;
    for (const block of message.content) {
      if (!record(block) || block.type !== 'reasoning' || typeof block.text !== 'string') continue;
      const length = [...block.text].length;
      characters += length;
      blocks += 1;
      longestBlock = Math.max(longestBlock, length);
      hasReasoning = true;
    }
    if (hasReasoning) messages += 1;
  }
  return { characters, blocks, messages, longestBlock };
}

function cleanupOwnedScratch(scratch: string): void {
  const absolute = resolve(scratch);
  if (realpathSync(dirname(absolute)) !== realpathSync(tmpdir()) || !basename(absolute).startsWith('fsa-dsh-runtime-')
    || lstatSync(absolute).isSymbolicLink() || !lstatSync(absolute).isDirectory()) {
    throw new Error(`拒绝清理非本次 DSH 临时目录：${absolute}`);
  }
  rmSync(absolute, { recursive: true, force: true });
}

/** 一个独立会话的收题到 idle 区间；只认明确 completed，不将空闲误认作完成。 */
export async function runDsh(options: DshRunOptions, dependencies: DshDependencies = {}): Promise<DshRunResult> {
  for (const name of ['dshRoot', 'dshHome', 'workspace', 'provider', 'model', 'reasoningEffort', 'sessionId', 'prompt'] as const) {
    if (options[name].trim() === '') throw new Error(`DSH ${name} 不能为空。`);
  }
  if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 0 || (options.timeoutMs === 0 && !options.modelTrial) || options.timeoutMs > 2_147_483_647
    || !Number.isSafeInteger(options.maxTokens) || options.maxTokens <= 0) throw new Error('DSH 超时与每请求输出 Token 上限必须是有效正整数。');
  // DSH 0.2.2 起 SDK 的 run 走 session/query 原生路由：以 / 开头的文本先按命令名在
  // 当前 Agent 的命令表里解析，命中 compact/permission/plan/goal 就作为原生命令执行，
  // 提示词根本送不到模型。题库提示词一律是普通文本，命中即说明提示词被改坏；
  // 静默当命令执行等于静默误判，因此在启动运行时之前直接拒绝。
  if (options.prompt.trimStart().startsWith('/')) {
    throw new Error('DSH 提示词不能以 / 开头：新版 SDK 会把 compact/permission/plan/goal 命令当作原生命令执行，提示词不会送达模型。');
  }
  options.signal?.throwIfAborted();
  const installation = checkDshInstallation(options.dshRoot);
  const workspace = realpathSync(options.workspace);
  if (!statSync(workspace).isDirectory()) throw new Error('DSH workspace 必须是目录。');
  const dshHome = resolve(options.dshHome);
  const preset = resolveDshPreset(options.agentPreset ?? 'standard');
  const workspacePermission = resolveDshWorkspacePermission(options.workspacePermission ?? options.env?.BENCH_DSH_WORKSPACE_PERMISSION ?? options.env?.DSH_PERMISSION_MODE ?? 'workspace-write');
  const ownScratch = options.scratchDirectory === undefined;
  const scratch = options.scratchDirectory === undefined ? mkdtempSync(join(tmpdir(), 'fsa-dsh-runtime-')) : resolve(options.scratchDirectory);
  // 项目供应商档案：作答会话从这里拿到项目声明的 pi-ai 路由。档案读不出
  // 内容时只降级为不带该层（并留下 issue），绝不因为一个手改错误就拒绝启动会话。
  const providerStore = options.providerStore ?? readProjectProviderStore(projectProviderStorePath).store;
  let runtimeDigest: string | undefined;
  if (!isShippedDshPreset(preset)) {
    const { subscriptionPresetDigest } = await import('./dsh-catalog.ts');
    runtimeDigest = subscriptionPresetDigest({ dshRoot: installation.dshRoot, dshHome, profile: options.profile ?? 'sdk' }, preset) ?? undefined;
    if (runtimeDigest === undefined) throw new Error('DSH 运行期预设 ' + preset + ' 未由当前 profile 已安装的 dsh-chatgpt-subscription 声明。');
  }
  let prepared: ReturnType<typeof preparePreset>;
  const experiment = options.modelTrial ? { sessionId: options.sessionId, trial: options.modelTrial, provider: options.provider, model: options.model } : undefined;
  try { prepared = preparePreset(installation, preset, scratch, providerStore, runtimeDigest, experiment); }
  catch (error) { if (ownScratch) cleanupOwnedScratch(scratch); throw error; }
  const launch: DshLaunchOptions = {
    dshBin: installation.cliPath, dshHome, processCwd: workspace, cwd: workspace,
    profile: options.profile ?? 'sdk', provider: options.provider, model: options.model,
    ...(options.reasoningEffort === 'default' ? {} : { reasoningEffort: options.reasoningEffort }), maxTokens: options.maxTokens,
    patches: [prepared.patch, ...prepared.presets],
    // 不传就沿用 DSH 默认 10 秒；并行测评由调用方按并行度放大。
    ...(options.initializeTimeoutMs === undefined ? {} : { initializeTimeoutMs: options.initializeTimeoutMs }),
    env: childEnvironment(options.env ?? process.env, dshHome, workspacePermission),
  };
  if (options.modelTrial) launch.env.DSH_SUBSCRIPTION_EXPERIMENT = options.modelTrial.arm;
  if (options.modelTrial?.qoder) {
    launch.env.DSH_QODER_CONTEXT_WINDOW_CAP = String(options.modelTrial.qoder.contextWindow);
    launch.env.QODER_MAX_OUTPUT_TOKENS = String(options.modelTrial.qoder.maxTokens);
  }
  // 显式工厂用于不调用模型的协议/生命周期测试；生产只加载上述已验证的构建产物。
  let harness: DshHarness;
  try {
    const sdk = dependencies.createHarness ? undefined : await import(pathToFileURL(installation.sdkPath).href) as {
      DeepSeekHarness: new (options: DshLaunchOptions) => DshHarness;
    };
    harness = dependencies.createHarness ? dependencies.createHarness(launch) : new sdk!.DeepSeekHarness(launch);
  } catch (error) {
    if (ownScratch) cleanupOwnedScratch(scratch);
    throw error;
  }
  const started = performance.now();
  const events: DshEvent[] = [];
  const presetEvents: DshEvent[] = [];
  const presetSubscription = harness.client?.subscribe(notification => notification.method === 'session.event'
    && notification.params.sessionId === options.sessionId && record(notification.params.event) && notification.params.event.type === 'agent-preset/selected');
  let result: { finalResponse: string; events: DshEvent[] } | undefined;
  let interruption: 'timeout' | 'cancelled' | undefined;
  let failure: unknown;
  let modelReceipt: ModelReceipt | undefined;
  let toolCounts: ReturnType<typeof readToolCounts> = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  try {
    const stop = new Promise<void>(resolveStop => {
      cancel = () => { interruption = 'cancelled'; resolveStop(); };
      options.signal?.addEventListener('abort', cancel, { once: true });
      if (options.signal?.aborted) cancel();
      // A/B may opt out of the whole-answer deadline, never of abort handling or SDK startup limits.
      if (options.timeoutMs !== 0) timer = setTimeout(() => { interruption = 'timeout'; resolveStop(); }, options.timeoutMs);
    });
    const work = Promise.resolve().then(async () => {
      if (interruption) return;
      result = await harness.run(options.prompt, {
        sessionId: options.sessionId,
        onNotification(notification) {
          if (notification.method !== 'session.event' || notification.params.sessionId !== options.sessionId) return;
          const event = notification.params.event;
          if (record(event) && typeof event.type === 'string' && record(event.data)) {
            const captured = { type: event.type, data: event.data };
            events.push(captured);
            // 实时面板用；回调出错不能影响作答本身，因此在这里吞掉异常。
            try { options.onEvent?.(captured); } catch { /* 展示失败不影响作答 */ }
          }
        },
      });
    });
    await Promise.race([work, stop]);
  } catch (error) { failure = error; }
  finally {
    clearTimeout(timer);
    if (cancel) options.signal?.removeEventListener('abort', cancel);
    try { await harness.close(); }
    catch (error) {
      throw new DshCleanupError(failure === undefined ? [error] : [failure, error], scratch);
    }
    if (presetSubscription) {
      for (let notification = presetSubscription.tryNext(); notification; notification = presetSubscription.tryNext()) {
        const event = notification.params.event;
        if (record(event) && typeof event.type === 'string' && record(event.data)) presetEvents.push({ type: event.type, data: event.data });
      }
      presetSubscription.close();
    }
    if (options.modelTrial && failure === undefined && !interruption) {
      toolCounts = readToolCounts(join(scratch, 'model-tools.json'));
      try { modelReceipt = readReceipt(join(scratch, 'model-receipt.json'), options.modelTrial, preset, options.provider, options.model); }
      catch (error) { failure = error; }
    }
    if (ownScratch) cleanupOwnedScratch(scratch);
  }
  if (failure !== undefined) throw failure;
  const settledEvents = result?.events ?? events;
  const end = settledEvents.filter(event => event.type === 'turn/end').at(-1);
  const reason = end?.data.reason;
  const observedPresets = [...new Set([...presetEvents, ...settledEvents].filter(event => event.type === 'agent-preset/selected')
    .map(event => event.data.agentPreset).filter((value): value is DshPreset => typeof value === 'string' && Object.hasOwn(dshPresetLabels, value)))];
  const confirmed = observedPresets.length === 1 && observedPresets[0] === preset;
  const observedRoutes = new Map<string, { provider: string; model: string }>();
  for (const event of settledEvents) {
    const message = event.type === 'assistant/message' ? event.data.message : undefined;
    const source = record(message) ? message.source : undefined;
    if (record(source) && typeof source.provider === 'string' && typeof source.model === 'string') {
      observedRoutes.set(JSON.stringify([source.provider, source.model]), { provider: source.provider, model: source.model });
    }
  }
  return {
    finishReason: interruption ?? (!confirmed ? 'preset-not-confirmed' : record(reason) && typeof reason.kind === 'string' ? reason.kind : 'missing-turn-end'),
    durationMs: Math.round(performance.now() - started), finalResponse: result?.finalResponse ?? '', usage: null,
    ...(modelReceipt ? { modelReceipt, diagnostics: modelDiagnostics(settledEvents, toolCounts) } : {}),
    reasoning: reasoningStats(settledEvents),
    requestedModel: { provider: options.provider, model: options.model, reasoningEffort: launch.reasoningEffort ?? null, maxTokens: options.maxTokens },
    requestedPreset: preset, observedPresets, presetFingerprint: prepared.fingerprint,
    observedRoutes: [...observedRoutes.values()], responseModels: [], dshVersion: installation.version,
    runtimeClosed: true, cleanupScope: 'sdk-runtime',
  };
}
