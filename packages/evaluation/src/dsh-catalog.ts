import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ProviderProfile, ProjectProviderStore } from './dsh.ts';
import { checkDshInstallation, projectProviderStorePath, readProjectProviderStore } from './dsh.ts';

/** 目录里一条供应商的来源：项目自己的档案，还是 DSH profile 的补丁层。 */
export type DshCatalogSource = 'project' | 'dsh-patch';

export interface DshCatalogModel { id: string; name: string; reasoningEfforts: string[] }
export interface DshCatalogProvider {
  id: string;
  name: string;
  models: DshCatalogModel[];
  /**
   * 这条路由来自哪里。同名时项目档案胜出：它是本网页能编辑的那一份，
   * 而补丁层那一份按设计只读。缺省（外部调用方的既有期望）等同于 'dsh-patch'。
   */
  source?: DshCatalogSource;
  /** 项目档案里该模型声明的输入模态；用于「发起测评」前的多模态提示，不是能力保证。 */
  inputModalities?: Record<string, string[]>;
}
export interface DshCatalogOptions {
  dshRoot: string;
  dshHome: string;
  profile?: string;
  /** 项目供应商档案；省略时读取 data/provider-profiles.json。 */
  providerStore?: ProjectProviderStore;
}
export interface DshModelCatalog { providers: DshCatalogProvider[]; warning: string | null }

const fallback = '无法读取本地 DSH 模型目录，请手工填写供应商 ID 和模型 ID；不会自动探测远程端点。';
/**
 * 把 worker 的失败摘要压成「安全且可行动」的一句：只保留结构性事实
 * （缺失的资产路径、模块解析失败、插件标识），不回传异常原文——插件的错误消息
 * 可能包含本机绝对路径或凭据，直接进用户可见的 warning 就是泄漏。
 */
function describeWorkerFailure(text: string): string {
  const missing = /no such file or directory, lstat '([^']+)'/.exec(text);
  if (missing) return '；本机缺少 DSH 资产 ' + missing[1]!.split('\\').slice(-3).join('/') + '（DSH 可能已改名或移动该路径，需同步适配）';
  const statMissing = /ENOENT[^\n]*?open '([^']+)'/.exec(text);
  if (statMissing) return '；本机缺少 DSH 资产 ' + statMissing[1]!.split('\\').slice(-3).join('/') + '（DSH 可能已改名或移动该路径，需同步适配）';
  const resolve = /Cannot find (?:package|module) '([^']+)'/.exec(text);
  if (resolve) return '；DSH 依赖 ' + resolve[1] + ' 无法从本机安装解析（版本不匹配）';
  const plugin = /ds-agent-preset|dsh-llm|dsh-settings|dsh-plugin/i.exec(text);
  if (plugin) return '；DSH 插件 ' + plugin[0] + ' 装载失败（版本可能不兼容）';
  return '；DSH 目录查询失败（详情不输出，以免带出凭据或本机路径）';
}
const scopeNotice = '目录来自本地 DSH 配置、原生适配器与当前 profile 已安装的插件包（订阅渠道同样在此列为供应商）；列表不验证凭据、额度或远程可用性。';
const timeoutMs = 12_000;
const maxOutputBytes = 2 * 1024 * 1024;
const maxPlugins = 32;
const packageName = /^(?:@[a-z0-9-._~]+\/)?[a-z0-9-._~]+$/i;

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\x00-\x1f\x7f]/.test(value);
}

/** 白名单投影，父进程不接收或转发任意配置/错误对象。 */
function catalogOutput(output: string): DshModelCatalog {
  const raw: unknown = JSON.parse(output);
  if (typeof raw !== 'object' || raw === null || !('providers' in raw) || !Array.isArray(raw.providers) || raw.providers.length > 128) throw new Error('invalid catalog');
  const providers: DshCatalogProvider[] = [];
  const providerIds = new Set<string>();
  for (const provider of raw.providers as unknown[]) {
    if (typeof provider !== 'object' || provider === null) throw new Error('invalid provider');
    const item = provider as Record<string, unknown>;
    if (!text(item.id) || !text(item.name) || providerIds.has(item.id) || !Array.isArray(item.models) || item.models.length > 4096) throw new Error('invalid provider');
    providerIds.add(item.id);
    const models: DshCatalogModel[] = [];
    const modelIds = new Set<string>();
    for (const model of item.models as unknown[]) {
      if (typeof model !== 'object' || model === null) throw new Error('invalid model');
      const entry = model as Record<string, unknown>;
      if (!text(entry.id) || !text(entry.name) || modelIds.has(entry.id) || !Array.isArray(entry.reasoningEfforts)
        || entry.reasoningEfforts.length > 32 || !entry.reasoningEfforts.every(effort => typeof effort === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(effort))) throw new Error('invalid model');
      modelIds.add(entry.id);
      models.push({ id: entry.id, name: entry.name, reasoningEfforts: [...new Set(entry.reasoningEfforts as string[])] });
    }
    providers.push({ id: item.id, name: item.name, models, source: 'dsh-patch' });
  }
  // 插件装载失败只影响该插件自己的路由，父进程只把它作为提示，不影响已取得的目录。
  // 插件失败原因可能带着配置或凭据片段，不进入目录协议；这里只保留失败插件的标识，
  // 让向导能提示“该插件的模型请手工填写”，具体原因由插件自己在 DSH 内报告。
  const reported = (raw as { extraFailures?: unknown }).extraFailures;
  const failures = Array.isArray(reported)
    ? (reported as unknown[]).slice(0, maxPlugins).map(failure => typeof failure === 'string' ? failure.split('：')[0]!.trim() : '').filter(text)
    : [];
  const warning = providers.length === 0 ? fallback
    : failures.length === 0 ? scopeNotice
      : scopeNotice + ' 有 ' + failures.length + ' 个插件未能装载（' + failures.join('、') + '），其路由请手工填写；其余路由已按可读取结果列出。';
  return { providers, warning };
}

/**
 * 解析一个已初始化 profile 中可参与模型目录的本地插件包：只读取包名与入口路径，
 * 不读取包内配置、凭据或任何账户信息；DSH 安装目录自带的 bundle 由 worker 自行
 * 装载，注册表包无法定位入口时跳过并保留手工输入。
 */
export function profilePluginSpecifiers(dshRoot: string, dshHome: string, profile: string): { plugins: { id: string; specifier: string }[]; skipped: string[] } {
  const plugins: { id: string; specifier: string }[] = [];
  const skipped: string[] = [];
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(profile) || profile === '.' || profile === '..') return { plugins, skipped };
  const profileDir = join(dshHome, 'profiles', profile);
  const manifestPath = join(profileDir, 'package.json');
  if (!existsSync(manifestPath)) return { plugins, skipped };
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { dsh?: { profile?: { bundles?: unknown } } };
  const bundles = manifest.dsh?.profile?.bundles;
  if (!Array.isArray(bundles)) return { plugins, skipped };
  const installation = realpathSync(dshRoot);
  const paths = (anchor: string, name: string): string[] => {
    const candidates: string[] = [];
    let directory = anchor;
    while (true) {
      const parent = dirname(directory);
      if (parent === directory) break;
      if (basename(directory) !== 'node_modules') candidates.push(join(directory, 'node_modules', name));
      directory = parent;
    }
    return candidates;
  };
  for (const name of bundles) {
    if (plugins.length >= maxPlugins) break;
    if (!text(name) || !packageName.test(name)) { skipped.push(String(name).slice(0, 64)); continue; }
    const bundle = name;
    const location = paths(profileDir, bundle).find(candidate => existsSync(join(candidate, 'package.json')));
    if (location === undefined) { skipped.push(bundle); continue; }
    let directory: string;
    try { directory = realpathSync(location); } catch { skipped.push(bundle); continue; }
    // DSH 安装自带的 bundle 由 worker 按同一安装路径装载，此处不重复插入。
    if (directory === installation || directory.startsWith(installation + sep)) continue;
    try {
      const entry = pluginEntry(directory);
      if (entry === undefined) { skipped.push(bundle); continue; }
      plugins.push({ id: bundle, specifier: pathToFileURL(entry).href });
    } catch { skipped.push(bundle); }
  }
  return { plugins, skipped };
}

/** ESM 运行时条件的优先顺序；types/typings 是声明文件，不能作为运行时入口。 */
const runtimeConditions = ['default', 'import', 'module', 'node', 'require'];

/** 只接受包自己声明的构建产物入口，且必须位于包目录内。 */
function pluginEntry(directory: string): string | undefined {
  const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as { exports?: unknown; main?: unknown };
  const declared: string[] = [];
  const exported = manifest.exports;
  if (typeof exported === 'string') declared.push(exported);
  else if (typeof exported === 'object' && exported !== null && !Array.isArray(exported)) {
    const root = (exported as Record<string, unknown>)['.'];
    if (typeof root === 'string') declared.push(root);
    else if (typeof root === 'object' && root !== null && !Array.isArray(root)) {
      const conditions = root as Record<string, unknown>;
      for (const name of runtimeConditions) if (typeof conditions[name] === 'string') declared.push(conditions[name] as string);
      for (const [name, value] of Object.entries(conditions)) {
        if (name === 'types' || name === 'typings' || runtimeConditions.includes(name)) continue;
        if (typeof value === 'string') declared.push(value);
      }
    }
  }
  if (typeof manifest.main === 'string') declared.push(manifest.main);
  declared.push('lib/index.js', 'index.js');
  for (let index = declared.length - 1; index >= 0; index -= 1) if (/\.d\.(?:c|m)?ts$/.test(declared[index]!)) declared.splice(index, 1);
  for (const candidate of declared) {
    const absolute = resolve(directory, candidate);
    const suffix = relative(directory, absolute);
    if (suffix.startsWith('..') || isAbsolute(suffix) || !existsSync(absolute) || !statSync(absolute).isFile()) continue;
    return absolute;
  }
  return undefined;
}

/**
 * 把项目自己的供应商档案并入目录：这是**网页能编辑的那一份**，因此与补丁层同名时
 * 项目档案胜出（补丁层那一份按设计只读，两者同时列出只会让人分不清哪个在生效）。
 * 项目供应商的模型来自档案本身；思考等级由档案的 reasoningEfforts 的等级名给出，
 * 没有声明时为 []，与 DSH 目录对「未声明能力」的表达一致。
 */
export function mergeProjectProviders(
  catalog: DshModelCatalog,
  store: ProjectProviderStore,
  issues: readonly string[] = [],
): DshModelCatalog {
  const projectIds = Object.keys(store.providers);
  if (projectIds.length === 0) {
    // 没有项目供应商时目录逐字节不变；档案里的手改错误仍然如实带出。
    return issues.length === 0 ? catalog : { providers: catalog.providers, warning: catalog.warning === null ? null : catalog.warning + ' 项目供应商档案有 ' + String(issues.length) + ' 处未参与目录：' + issues.join('；') + '。' };
  }
  const project = projectIds.map(id => {
    const profile: ProviderProfile = store.providers[id]!;
    const inputModalities: Record<string, string[]> = {};
    const models = profile.models.map(model => {
      if (model.input !== undefined && model.input.length > 0) inputModalities[model.id] = [...model.input];
      // reasoningEfforts === false 表示「不支持推理」，与「未声明」一样不给等级；
      // 表里的键就是 DSH 会列出并接受的等级名（值只是发给端点的拼写）。
      const table = model.reasoningEfforts === undefined || model.reasoningEfforts === false ? {} : model.reasoningEfforts;
      return { id: model.id, name: model.name ?? model.id, reasoningEfforts: Object.keys(table) };
    });
    return {
      id, name: profile.displayName ?? id, models, source: 'project' as const,
      ...(Object.keys(inputModalities).length === 0 ? {} : { inputModalities }),
    };
  });
  const declared = new Set(projectIds);
  const notice = '目录含 ' + String(projectIds.length) + ' 个来自本项目供应商页签的档案'
    + (catalog.providers.some(provider => declared.has(provider.id)) ? '（与 DSH 补丁层同名的以项目档案为准）' : '')
    + (issues.length === 0 ? '' : '；档案有 ' + String(issues.length) + ' 处未参与目录：' + issues.join('；'))
    + '。';
  return { providers: [...catalog.providers.filter(provider => !declared.has(provider.id)), ...project],
    warning: catalog.warning === null ? notice : catalog.warning + ' ' + notice };
}

/**
 * 只加载受支持的本地目录模块；不启动CLI/profile、代理会话或凭据提供方。
 * 这不含项目自己的供应商档案——对外入口是 discoverDshModels，它在这一份之上并入档案。
 */
async function discoverDshPatchModels(options: DshCatalogOptions): Promise<DshModelCatalog> {
  let scratch: string | undefined;
  try {
    if (options.profile !== undefined && (options.profile === '' || /[\\/]/.test(options.profile) || options.profile === '.' || options.profile === '..')) {
      return { providers: [], warning: '自动目录需要一个 DSH profile 名称；当前 profile 请手工填写供应商 ID 和模型 ID。' };
    }
    const { dshRoot } = checkDshInstallation(options.dshRoot);
    const dshHome = realpathSync(options.dshHome);
    if (!statSync(dshHome).isDirectory()) throw new Error('missing home');
    const profile = options.profile ?? 'sdk';
    if (!existsSync(join(dshHome, 'profiles', profile, 'package.json'))) {
      return { providers: [], warning: '当前 profile 尚未在 ' + join(dshHome, 'profiles', profile) + ' 初始化；请手工填写供应商 ID 和模型 ID，或先用 dsh 初始化该 profile。' };
    }
    // 无法定位入口的包（注册表包不在本地）保留手工输入入口，不写入目录协议。
    const plugins = profilePluginSpecifiers(dshRoot, dshHome, profile);
    // 适配器入口按 DSH 当前布局给出：DeepSeek 原生适配器已从 llm-deepseek
    // 拆到 llm-deepseek-api-key，且两者都改为具名导出模块（见 worker 的装载说明）。
    // settings 不再参与：它现在是需要 profileContext/configEditor 的宿主插件，
    // 而本查询不启动 profile；适配器不需要它即可注册路由。
    const modules = Object.fromEntries(Object.entries({
      llm: 'packages/llm/llm/lib/index.js',
      deepseek: 'packages/llm/llm-deepseek-api-key/lib/index.js',
      pi: 'packages/llm/llm-pi-ai/lib/index.js',
    }).map(([key, path]) => {
      const location = realpathSync(join(dshRoot, path));
      const suffix = relative(dshRoot, location);
      if (suffix.startsWith('..') || isAbsolute(suffix) || !statSync(location).isFile()) throw new Error('invalid installation');
      return [key, location];
    }));
    scratch = mkdtempSync(join(tmpdir(), 'fsa-dsh-catalog-'));
    // 插件把凭据与模型设置物化在 $DSH_HOME 下：给本次查询一个临时 home，
    // 任何写入都留在临时目录并与父进程一起回收。
    //
    // 只复制「决定枚举结果」的非机密状态，凭据一律不复制（.dpapi 等由凭据库加密，
    // 查询也不读它）：
    // - settings.yaml：DSH ≤0.1.6 承载 provider 声明，0.1.7 起只作为一次性导入来源；
    // - storages/：订阅渠道把「用户勾选过哪些模型」存在 <provider>-models.json 里。
    //   这些适配器的 listModels 在 enabled=false 或勾选集为空时返回空数组，
    //   缺这一份状态会让已登录的订阅渠道全部显示 0 个模型。
    const catalogHome = join(scratch, 'home');
    mkdirSync(catalogHome, { recursive: true });
    const settingsPath = join(dshHome, 'settings.yaml');
    if (existsSync(settingsPath)) cpSync(settingsPath, join(catalogHome, 'settings.yaml'));
    const storageSource = join(dshHome, 'storages');
    if (existsSync(storageSource)) {
      const storageTarget = join(catalogHome, 'storages');
      mkdirSync(storageTarget, { recursive: true });
      for (const entry of readdirSync(storageSource, { withFileTypes: true })) {
        // 只取模型设置文件；凭据与账户池不在枚举所需范围内，也不应进入临时目录。
        if (!entry.isFile() || !/-models\.json$/.test(entry.name)) continue;
        cpSync(join(storageSource, entry.name), join(storageTarget, entry.name));
      }
    }
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(process.env)) if (['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP'].includes(key.toUpperCase())) env[key] = value;
    env.DSH_TELEMETRY_DISABLED = '1';
    env.DSH_HOME = catalogHome;
    const result = await new Promise<string>((resolveOutput, reject) => {
      // pi-ai 的 provider 档案可能在两层补丁里；把**路径**交给 worker 自行解析——
      // 它本就在 DSH 的模块解析上下文里（另有 createRequire 锚点），
      // 这样 YAML 解析只有一处实现，不引入第二套语义，也不新增项目依赖。
      //
      // 两层都要传：DSH 自己把 `$DSH_HOME/cordis.patch.yml`（home 层）应用在**每个**
      // profile 之上，而本目录此前只读 profile 层，于是「只写在 home 层」的声明在真实
      // 作答里生效、在这里却不可见——两份读数不一致，比读不到更难排查。
      // home 层的文件名常量来自 DSH（app-boot/src/profile.ts 的
      // PROFILE_PATCH_FILENAME），与 profile 层同名，因此这里按位置区分而不是按名字。
      const patchPaths = [
        join(dshHome, 'profiles', profile, 'cordis.patch.yml'),
        join(dshHome, 'cordis.patch.yml'),
      ];
      const child = spawn(process.execPath, [fileURLToPath(new URL('./dsh-catalog-worker.mjs', import.meta.url)), JSON.stringify({ modules, dshHome: catalogHome, extraPlugins: plugins.plugins, patchPaths })], {
        cwd: scratch, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      });
      const chunks: Buffer[] = [];
      // 子进程 stderr 保留一小段：DSH 改名或移动资产时，worker 的失败原因只出现在这里。
      // 丢弃它会让界面只能显示「没探测到」，正是本轮反复踩到的版本漂移盲区。
      const errors: Buffer[] = [];
      let errorBytes = 0;
      let bytes = 0, failure: Error | undefined;
      const stop = (message: string) => { failure ??= new Error(message); child.kill('SIGKILL'); };
      const timer = setTimeout(() => stop('catalog timeout'), timeoutMs);
      child.once('error', () => { failure = new Error('catalog process failed'); });
      child.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > maxOutputBytes) stop('catalog output limit');
        else chunks.push(chunk);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (errorBytes >= 4096) return;
        errorBytes += chunk.length;
        errors.push(chunk);
      });
      child.once('close', code => {
        clearTimeout(timer);
        if (failure || code !== 0) {
          // 只回传「失败类别 + 缺失的资产路径」，不回传子进程原文：
          // 插件抛出的异常消息可能带着凭据或本机绝对路径，直接进 warning 会泄漏。
          reject(failure ?? new Error('catalog unavailable' + describeWorkerFailure(Buffer.concat(errors).toString('utf8'))));
        } else resolveOutput(Buffer.concat(chunks).toString('utf8'));
      });
    });
    return catalogOutput(result);
  } catch (error) {
    // 这里**不能**只回落到「请手工填写」：DSH 改名/移动资产时，真正的失败原因
    // （缺失的模块路径、插件装载异常）会被这句话吞掉，于是界面看起来只是「没探测到」，
    // 而实际是版本漂移。把原因如实带回，调用方才能在界面上区分「没装」与「不兼容」。
    const reason = error instanceof Error ? error.message : String(error);
    return { providers: [], warning: fallback + '（本机失败原因：' + reason.slice(0, 300) + '）' };
  } finally {
    if (scratch) {
      const location = resolve(scratch);
      if (dirname(location) !== resolve(tmpdir()) || !basename(location).startsWith('fsa-dsh-catalog-')) throw new Error('目录查询临时路径越界。');
      rmSync(location, { recursive: true, force: true });
    }
  }
}

/**
 * 模型目录的对外入口：DSH 补丁层的目录 + 本项目自己的供应商档案。
 * 档案读取与校验在父进程完成（纯 JSON），任何手改错误都只降级为 warning 里的
 * issues，不会让整条目录查询失败——那正是「静默变空」最难排查的形态。
 */
export async function discoverDshModels(options: DshCatalogOptions): Promise<DshModelCatalog> {
  const catalog = await discoverDshPatchModels(options);
  if (options.providerStore !== undefined) return mergeProjectProviders(catalog, options.providerStore);
  const { store, issues } = readProjectProviderStore(projectProviderStorePath);
  return mergeProjectProviders(catalog, store, issues);
}

/* ── 预设枚举 ───────────────────────────────────────────────────────────────
 * DSH 把 Agent 预设写成声明式 YAML：web-app bundle 的补丁层在安装目录内，
 * 每个文件插入一条 name='@deepseek-ai/dsh-agent-preset' 的声明。枚举它们只需要
 * 读取本地文件，因此这里不启动 DSH 运行时、不调用模型、不联网，与
 * discoverDshModels 的边界一致；任何失败都返回空列表与可读原因而不是抛异常。
 */

export interface DshCatalogPreset {
  id: string;
  /** 声明里的展示名；声明未写时为 null，由调用方回退到内置中文标签。 */
  name: string | null;
  order: number;
  /** 相对 DSH 安装目录或插件包的声明文件；不回传绝对路径。 */
  source: { kind: 'bundle'; file: string } | { kind: 'plugin'; package: string; file: string };
}

export interface DshPresetCatalog { presets: DshCatalogPreset[]; warning: string | null }
export interface DshPresetOptions { dshRoot: string; dshHome?: string; profile?: string }

const presetFallback = '无法读取本地 DSH 预设目录；请沿用内置的 standard、ptc、minimal、cordis。';
const presetScopeNotice = '预设来自本地 DSH 安装自带的声明式 YAML（web-app bundle 的 presets/*.patch.yml），按声明顺序排列；只读取文件，不启动 DSH、不联网、不调用模型，也不验证该预设在本机能否装载。';
const presetDeclarationName = '@deepseek-ai/dsh-agent-preset';
const maxPresetFiles = 64;
const maxPresetBytes = 512 * 1024;

/** YAML 结构不符合预设声明时抛出；调用方按文件跳过并记原因，不让一个坏文件拖垮整个目录。 */
class PresetParseError extends Error {}

interface PatchRow { indent: number; content: string }

/** 去掉行尾注释，但保留引号内的 #；# 只在行首或空白之后才开启注释（与 YAML 一致）。 */
function withoutComment(line: string): string {
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index]!;
    if (quote !== null) { if (character === quote) quote = null; continue; }
    if (character === '"' || character === "'") { quote = character; continue; }
    if (character === '#' && (index === 0 || line[index - 1] === ' ' || line[index - 1] === '\t')) return line.slice(0, index);
  }
  return line;
}

function patchRows(text: string): PatchRow[] {
  const rows: PatchRow[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const content = withoutComment(raw);
    if (content.trim() === '') continue;
    rows.push({ indent: content.length - content.trimStart().length, content: content.trim() });
  }
  return rows;
}

/** 找到「键: 值」的分隔冒号：冒号后必须是空白或行尾，避免把 URL 或 !!js 表达式误当分隔符。 */
function keySeparator(content: string): number {
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < content.length; index += 1) {
    const character = content[index]!;
    if (quote !== null) { if (character === quote) quote = null; continue; }
    if (character === '"' || character === "'") { quote = character; continue; }
    if (character === ':' && (index === content.length - 1 || content[index + 1] === ' ')) return index;
  }
  return -1;
}

function scalar(raw: string): unknown {
  // 自定义标签（!!js 等）与行内流式集合都不参与预设身份，按字面量保留即可。
  if (raw.startsWith('!!') || raw.startsWith('[') || raw.startsWith('{')) return raw;
  if (raw.startsWith('"') || raw.startsWith("'")) {
    const quote = raw[0]!;
    if (raw.length < 2 || !raw.endsWith(quote)) throw new PresetParseError('引号未闭合');
    const body = raw.slice(1, -1);
    return quote === '"'
      ? body.replace(/\\(.)/g, (_match, escaped: string) => escaped === 'n' ? '\n' : escaped === 't' ? '\t' : escaped)
      : body.replace(/''/g, "'");
  }
  if (raw === 'null' || raw === '~') return null;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (/^-?\d+$/.test(raw)) return Number(raw);
  return raw;
}

/** 字面量（|）与折叠（>）块标量：内容不属于预设身份，整体跳过。 */
const blockScalar = (raw: string): boolean => /^[|>][+-]?\d*$/.test(raw);

function skipBlockScalar(rows: PatchRow[], index: number, indent: number): number {
  let next = index;
  while (next < rows.length && rows[next]!.indent > indent) next += 1;
  return next;
}

function parseMapping(rows: PatchRow[], start: number, indent: number, inline?: string): { value: Record<string, unknown>; next: number } {
  const value: Record<string, unknown> = {};
  let index = inline === undefined ? start : start + 1;
  let content = inline;
  while (true) {
    if (content === undefined) {
      const row = rows[index];
      if (row === undefined || row.indent !== indent || row.content === '-' || row.content.startsWith('- ')) break;
      content = row.content;
      index += 1;
    }
    const separator = keySeparator(content);
    if (separator <= 0) throw new PresetParseError('不是「键: 值」形式：' + content.slice(0, 40));
    const key = content.slice(0, separator).trim();
    const raw = content.slice(separator + 1).trim();
    if (blockScalar(raw)) { value[key] = null; index = skipBlockScalar(rows, index, indent); }
    else if (raw === '') {
      const row = rows[index];
      if (row !== undefined && row.indent > indent) {
        const nested = parseBlock(rows, index, row.indent);
        value[key] = nested.value;
        index = nested.next;
      } else value[key] = null;
    } else value[key] = scalar(raw);
    content = undefined;
  }
  return { value, next: index };
}

function parseSequence(rows: PatchRow[], start: number, indent: number): { value: unknown[]; next: number } {
  const items: unknown[] = [];
  let index = start;
  while (index < rows.length) {
    const row = rows[index]!;
    if (row.indent !== indent || !(row.content === '-' || row.content.startsWith('- '))) break;
    const inline = row.content === '-' ? '' : row.content.slice(2).trim();
    if (inline === '') {
      index += 1;
      if (index < rows.length && rows[index]!.indent > indent) {
        const nested = parseBlock(rows, index, rows[index]!.indent);
        items.push(nested.value);
        index = nested.next;
      } else items.push(null);
      continue;
    }
    // 行内起始的映射项：'- id: x' 与紧随其后同缩进的键属于同一项。
    // 也接受 '- !!js ...' 这类行内标量项（嵌套数组里可出现），此时整行只是一个值。
    if (keySeparator(inline) === -1) { items.push(scalar(inline)); index += 1; continue; }
    const nested = parseMapping(rows, index, indent + 2, inline);
    items.push(nested.value);
    index = nested.next;
  }
  return { value: items, next: index };
}

function parseBlock(rows: PatchRow[], start: number, indent: number): { value: unknown; next: number } {
  const row = rows[start];
  if (row === undefined || row.indent !== indent) throw new PresetParseError('缩进与结构不一致');
  return row.content === '-' || row.content.startsWith('- ')
    ? parseSequence(rows, start, indent)
    : parseMapping(rows, start, indent);
}

interface PresetDeclaration { id: string; name: string | null; order: number | null }

/** 一条 name='@deepseek-ai/dsh-agent-preset' 的声明同时接受 insert 内与按行 id 覆写两种写法。 */
function presetDeclaration(row: unknown): PresetDeclaration | null {
  if (typeof row !== 'object' || row === null || Array.isArray(row)) return null;
  const record = row as Record<string, unknown>;
  if (record.name !== presetDeclarationName) return null;
  const raw = record.config;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const config = raw as Record<string, unknown>;
  // id 取声明自己写的 config.id：DSH 的注册表就是按它建行的，缺 id 的声明在 DSH 里根本激活不了，
  // 这里也不能凭行 id 替它编一个出来。
  const id = typeof config.id === 'string' ? config.id.trim() : '';
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) return null;
  const order = typeof config.order === 'number' && Number.isSafeInteger(config.order) ? config.order : null;
  const name = typeof config.name === 'string' && config.name.trim() !== '' ? config.name.trim().slice(0, 64) : null;
  return { id, name, order };
}

function declarationsIn(text: string): PresetDeclaration[] {
  const rows = patchRows(text);
  if (rows.length === 0) throw new PresetParseError('文件为空');
  const document = parseBlock(rows, 0, 0);
  if (!Array.isArray(document.value)) throw new PresetParseError('顶层不是补丁数组');
  // 只有整份文件都被解析才认结果：结构异常时宁可整份跳过，也不返回半份预设。
  if (document.next !== rows.length) throw new PresetParseError('存在无法解析的剩余结构');
  const found: PresetDeclaration[] = [];
  for (const entry of document.value) {
    const direct = presetDeclaration(entry);
    if (direct !== null) found.push(direct);
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
    const insert = (entry as Record<string, unknown>).insert;
    if (!Array.isArray(insert)) continue;
    for (const inserted of insert) {
      const nested = presetDeclaration(inserted);
      if (nested !== null) found.push(nested);
    }
  }
  return found;
}

/** bundle 清单声明的补丁文件加上 presets 目录里的补丁文件；两者都必须落在安装目录内。 */
function presetPatchFiles(dshRoot: string, bundleDirectory: string): { file: string; relative: string }[] {
  const candidates: string[] = [];
  const manifestPath = join(bundleDirectory, 'package.json');
  if (existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { dsh?: { bundle?: { patch?: unknown } } };
      const declared = manifest.dsh?.bundle?.patch;
      for (const entry of typeof declared === 'string' ? [declared] : Array.isArray(declared) ? declared : []) {
        if (typeof entry !== 'string' || !entry.trim().endsWith('.patch.yml')) continue;
        candidates.push(resolve(bundleDirectory, entry.trim()));
      }
    } catch { /* 清单读不出来时按目录枚举，不因此判定预设不可用。 */ }
  }
  const presetsDirectory = join(bundleDirectory, 'presets');
  if (existsSync(presetsDirectory)) {
    for (const entry of readdirSync(presetsDirectory, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.patch.yml')) candidates.push(join(presetsDirectory, entry.name));
    }
  }
  const files: { file: string; relative: string }[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates.sort((left, right) => left.localeCompare(right))) {
    if (files.length >= maxPresetFiles) break;
    const suffix = relative(dshRoot, resolve(candidate));
    if (suffix === '' || suffix.startsWith('..') || isAbsolute(suffix) || seen.has(suffix)) continue;
    seen.add(suffix);
    if (!existsSync(candidate) || !statSync(candidate).isFile()) continue;
    // 符号链接必须仍然落在安装目录内，越界资产一律跳过。
    const real = realpathSync(candidate);
    const realSuffix = relative(dshRoot, real);
    if (realSuffix === '' || realSuffix.startsWith('..') || isAbsolute(realSuffix)) continue;
    files.push({ file: real, relative: suffix });
  }
  return files;
}

const subscriptionPresetPackage = '@eddyskywalker/dsh-chatgpt-subscription';

/** Locate the installed subscription plugin through the same profile bundles DSH loads. */
export function installedSubscriptionPackage(options: DshPresetOptions): { root: string; entry: string } | undefined {
  if (options.dshHome === undefined || options.dshHome.trim() === '') return undefined;
  try {
    const dshRoot = checkDshInstallation(options.dshRoot).dshRoot;
    const specifier = profilePluginSpecifiers(dshRoot, options.dshHome, options.profile ?? 'sdk').plugins
      .find(plugin => plugin.id === subscriptionPresetPackage)?.specifier;
    if (specifier === undefined) return undefined;
    const entry = realpathSync(fileURLToPath(specifier));
    let directory = dirname(entry);
    for (let depth = 0; depth < 12; depth += 1) {
      try {
        const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as { name?: unknown };
        if (manifest.name === subscriptionPresetPackage) return { root: realpathSync(directory), entry };
      } catch { /* keep walking to the package root */ }
      const parent = dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  } catch { /* an unreadable profile is simply not a usable preset source */ }
  return undefined;
}

function insideDirectory(root: string, candidate: string): boolean {
  const suffix = relative(root, candidate);
  return suffix !== '' && !suffix.startsWith('..') && !isAbsolute(suffix);
}

function pluginPresetMetadata(text: string): { name: string | null; order: number | null } {
  const rows = patchRows(text);
  if (rows.length === 0) throw new PresetParseError('文件为空');
  const parsed = parseBlock(rows, 0, 0);
  if (parsed.next !== rows.length || typeof parsed.value !== 'object' || parsed.value === null || Array.isArray(parsed.value)) {
    throw new PresetParseError('预设元数据不是完整映射');
  }
  const value = parsed.value as Record<string, unknown>;
  const name = typeof value.name === 'string' && value.name.trim() !== '' ? value.name.trim().slice(0, 64) : null;
  const order = typeof value.order === 'number' && Number.isSafeInteger(value.order) ? value.order : null;
  return { name, order };
}

/** Read the subscription plugin's bundled metadata; registration still belongs to the live DSH runtime. */
function installedPluginPresets(options: DshPresetOptions): { presets: DshCatalogPreset[]; skipped: string[] } {
  const presets: DshCatalogPreset[] = [];
  const skipped: string[] = [];
  const installed = installedSubscriptionPackage(options);
  if (installed === undefined) return { presets, skipped };
  const directory = join(installed.root, 'presets');
  if (!existsSync(directory) || !statSync(directory).isDirectory()) return { presets, skipped };
  let entries: string[];
  try { entries = readdirSync(directory).sort((left, right) => left.localeCompare(right)); } catch { return { presets, skipped }; }
  for (const id of entries) {
    if (presets.length >= maxPresetFiles) break;
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) continue;
    try {
      const file = realpathSync(join(directory, id, 'preset.yml'));
      if (!insideDirectory(installed.root, file) || !statSync(file).isFile()) throw new PresetParseError('预设元数据越出插件目录');
      if (statSync(file).size > maxPresetBytes) throw new PresetParseError('文件超过 ' + Math.round(maxPresetBytes / 1024) + ' KB 上限');
      const metadata = pluginPresetMetadata(readFileSync(file, 'utf8'));
      presets.push({ id, name: metadata.name, order: metadata.order ?? presets.length + 1, source: { kind: 'plugin', package: subscriptionPresetPackage, file: relative(installed.root, file) } });
    } catch (error) {
      skipped.push('presets/' + id + '/preset.yml（' + (error instanceof Error ? error.message : '未知原因') + '）');
    }
  }
  return { presets, skipped };
}

/** Hash the installed plugin's shipped declaration plus its runtime entry; null means the plugin/preset is absent. */
export function subscriptionPresetDigest(options: DshPresetOptions, presetId: string): string | undefined {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(presetId)) return undefined;
  try {
    const installed = installedSubscriptionPackage(options);
    if (installed === undefined) return undefined;
    const files = [join(installed.root, 'package.json'), join(installed.root, 'presets', presetId, 'preset.yml'), join(installed.root, 'presets', presetId, 'agent.cordis.yml'), installed.entry];
    const digest = createHash('sha256');
    const seen = new Set<string>();
    for (const file of files) {
      const real = realpathSync(file);
      if (!insideDirectory(installed.root, real) || !statSync(real).isFile()) return undefined;
      if (seen.has(real)) continue;
      seen.add(real);
      digest.update(relative(installed.root, real).split(sep).join('/')).update('\0').update(readFileSync(real)).update('\0');
    }
    return digest.digest('hex');
  } catch { return undefined; }
}

/**
 * 枚举本地 DSH 安装的 Agent 预设：读取 web-app bundle 的声明式补丁层，并在给出
 * profile 位置时附带已安装订阅插件随包声明的运行期预设元数据；不启动 DSH CLI/profile、
 * 不联网、不调用模型。实际注册和可挂载性仍由 DSH 运行时决定。
 */
export function discoverDshPresets(options: DshPresetOptions): DshPresetCatalog {
  try {
    const { dshRoot } = checkDshInstallation(options.dshRoot);
    const files = presetPatchFiles(dshRoot, join(dshRoot, 'packages', 'bundle', 'web-app'));
    const installed = installedPluginPresets({ ...options, dshRoot });
    if (files.length === 0 && installed.presets.length === 0) {
      return { presets: [], warning: '当前 DSH 安装没有声明式预设补丁层（packages/bundle/web-app 下既无清单声明也无 presets/*.patch.yml）；请沿用内置的 standard、ptc、minimal、cordis。' };
    }
    const presets = new Map<string, DshCatalogPreset>();
    const skipped: string[] = [];
    for (const { file, relative: name } of files) {
      try {
        if (statSync(file).size > maxPresetBytes) throw new PresetParseError('文件超过 ' + Math.round(maxPresetBytes / 1024) + ' KB 上限');
        for (const declaration of declarationsIn(readFileSync(file, 'utf8'))) {
          if (presets.has(declaration.id)) continue;
          presets.set(declaration.id, {
            id: declaration.id, name: declaration.name, order: declaration.order ?? presets.size + 1,
            source: { kind: 'bundle', file: name },
          });
        }
      } catch (error) {
        skipped.push(name + '（' + (error instanceof Error ? error.message : '未知原因') + '）');
      }
    }
    // Bundle declarations are authoritative when an id exists in both places.
    for (const preset of installed.presets) if (!presets.has(preset.id)) presets.set(preset.id, preset);
    skipped.push(...installed.skipped);
    const listed = [...presets.values()].sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
    if (listed.length === 0) {
      const detail = skipped.length === 0 ? '补丁层里没有预设声明' : '有 ' + skipped.length + ' 个文件未能解析：' + skipped.join('；');
      return { presets: [], warning: '未能从本地 DSH 安装读出预设（' + detail + '）；请沿用内置的 standard、ptc、minimal、cordis。' };
    }
    const base = files.length === 0 ? '预设来自当前 profile 已安装的订阅插件随包声明的运行期预设。' : presetScopeNotice;
    const pluginNotice = installed.presets.length === 0 ? '' : ' 另含订阅插件随包声明的运行期预设；注册与挂载以实际 DSH 运行时为准。';
    const warning = base + pluginNotice + (skipped.length === 0 ? '' : ' 有 ' + skipped.length + ' 个文件未能解析：' + skipped.join('；') + '。');
    return { presets: listed, warning };
  } catch {
    return { presets: [], warning: presetFallback };
  }
}
