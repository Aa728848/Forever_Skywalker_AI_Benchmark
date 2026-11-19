import { hashText, type CacheSnapshot, type IndexOptions, type IndexStats } from './ports.ts';

type Record_ = { size: number; mtimeMs: number; hash: string; symbols: readonly string[] };
type View = { readonly records: Map<string, Record_>; readonly symbols: Map<string, readonly string[]> };

/** 已发布视图不可变；变更在副本上按符号差量更新，最后整体替换。待处理通知按路径记代际。 */
export class WorkspaceIndex {
  readonly #deps: IndexOptions;
  readonly #window: number;
  #phase: 'cold' | 'building' | 'ready' = 'cold';
  #building: Promise<void> | null = null;
  #view: View = { records: new Map(), symbols: new Map() };
  readonly #dirty = new Map<string, number>();
  #generation = 0;
  #tail: Promise<unknown> = Promise.resolve();
  #parseCount = 0;

  constructor(deps: IndexOptions) {
    const window = deps.mtimeResolutionMs === undefined ? 1000 : deps.mtimeResolutionMs;
    if (!Number.isSafeInteger(window) || window < 0) throw new RangeError('invalid mtime resolution');
    this.#deps = deps;
    this.#window = window;
  }

  #analyze(path: string, text: string): readonly string[] {
    this.#parseCount += 1;
    return Object.freeze(Array.from(new Set(this.#deps.parse(path, text))));
  }

  #commit(records: Map<string, Record_>, touched: Iterable<[string, readonly string[], readonly string[]]>, full: boolean): View {
    let symbols: Map<string, readonly string[]>;
    if (full) {
      const buckets = new Map<string, string[]>();
      for (const [path, record] of records) for (const name of record.symbols) (buckets.get(name) ?? buckets.set(name, []).get(name)!).push(path);
      symbols = new Map([...buckets].map(([name, paths]) => [name, Object.freeze(paths.sort())]));
    } else {
      symbols = new Map(this.#view.symbols);
      const changed = new Map<string, Set<string>>();
      const bucket = (name: string) => changed.get(name) ?? changed.set(name, new Set(symbols.get(name) ?? [])).get(name)!;
      for (const [path, before, after] of touched) {
        for (const name of before) bucket(name).delete(path);
        for (const name of after) bucket(name).add(path);
      }
      for (const [name, paths] of changed) {
        if (paths.size === 0) symbols.delete(name); else symbols.set(name, Object.freeze([...paths].sort()));
      }
    }
    return { records, symbols };
  }

  async #persist(): Promise<void> {
    const snapshot: CacheSnapshot = {
      savedAt: this.#deps.now(),
      files: Array.from(this.#view.records, ([path, record]) => ({ path, size: record.size, mtimeMs: record.mtimeMs, hash: record.hash, symbols: record.symbols })),
    };
    await this.#deps.cache.save(snapshot).catch(() => undefined);
  }

  ensureReady(): Promise<void> {
    if (this.#phase === 'ready') return Promise.resolve();
    if (this.#phase === 'building') return this.#building!;
    this.#phase = 'building';
    this.#building = (async () => {
      try {
        const saved = await this.#deps.cache.load();
        const prior = new Map<string, Record_>();
        for (const file of saved?.files ?? []) prior.set(file.path, file);
        const records = new Map<string, Record_>();
        const paths = await this.#deps.fs.list();
        for (const path of paths) {
          const stat = await this.#deps.fs.stat(path);
          if (!stat) continue;
          const old = prior.get(path);
          const reliable = !!old && !!saved && old.size === stat.size && old.mtimeMs === stat.mtimeMs && old.mtimeMs + this.#window <= saved.savedAt;
          if (reliable) { records.set(path, { size: stat.size, mtimeMs: stat.mtimeMs, hash: old!.hash, symbols: Object.freeze(old!.symbols.slice()) }); continue; }
          const text = await this.#deps.fs.read(path);
          if (text === null) continue;
          const hash = hashText(text);
          records.set(path, { size: stat.size, mtimeMs: stat.mtimeMs, hash, symbols: old && old.hash === hash ? Object.freeze(old.symbols.slice()) : this.#analyze(path, text) });
        }
        this.#view = this.#commit(records, [], true);
        this.#phase = 'ready';
        await this.#persist();
      } catch (error) {
        this.#phase = 'cold';
        throw error;
      } finally {
        this.#building = null;
      }
    })();
    return this.#building;
  }

  notify(path: string): void {
    if (typeof path !== 'string' || path.length === 0) throw new TypeError('notify needs a non-empty path');
    this.#dirty.set(path, ++this.#generation);
  }

  flush(): Promise<void> {
    const job = this.#tail.then(async () => {
      await this.ensureReady();
      const taken = [...this.#dirty];
      if (taken.length === 0) return;
      const records = new Map(this.#view.records);
      const touched: [string, readonly string[], readonly string[]][] = [];
      for (const [path] of taken) {
        const before = records.get(path)?.symbols ?? [];
        const stat = await this.#deps.fs.stat(path);
        const text = stat ? await this.#deps.fs.read(path) : null;
        if (!stat || text === null) { records.delete(path); touched.push([path, before, []]); continue; }
        const hash = hashText(text);
        const existing = records.get(path);
        const symbols = existing && existing.hash === hash ? existing.symbols : this.#analyze(path, text);
        records.set(path, { size: stat.size, mtimeMs: stat.mtimeMs, hash, symbols });
        touched.push([path, before, symbols]);
      }
      this.#view = this.#commit(records, touched, false);
      for (const [path, generation] of taken) if (this.#dirty.get(path) === generation) this.#dirty.delete(path);
      await this.#persist();
    });
    this.#tail = job.then(() => undefined, () => undefined);
    return job;
  }

  query(name: string): readonly string[] {
    return this.#view.symbols.get(name) ?? Object.freeze([] as string[]);
  }

  stats(): IndexStats {
    return Object.freeze({ ready: this.#phase === 'ready', files: this.#view.records.size, pending: this.#dirty.size, parses: this.#parseCount });
  }
}
