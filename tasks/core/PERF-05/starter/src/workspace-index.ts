import { hashText, type CachedFile, type IndexOptions, type IndexStats } from './ports.ts';

interface Entry { size: number; mtimeMs: number; hash: string; symbols: string[] }

export class WorkspaceIndex {
  readonly #options: IndexOptions;
  readonly #files = new Map<string, Entry>();
  readonly #bySymbol = new Map<string, Set<string>>();
  #ready = false;
  #pending: string[] = [];
  #parses = 0;

  constructor(options: IndexOptions) {
    this.#options = options;
  }

  #add(path: string, entry: Entry): void {
    this.#remove(path);
    this.#files.set(path, entry);
    for (const symbol of entry.symbols) {
      let set = this.#bySymbol.get(symbol);
      if (!set) this.#bySymbol.set(symbol, set = new Set());
      set.add(path);
    }
  }

  #remove(path: string): void {
    const entry = this.#files.get(path);
    if (!entry) return;
    for (const symbol of entry.symbols) this.#bySymbol.get(symbol)?.delete(path);
    this.#files.delete(path);
  }

  async ensureReady(): Promise<void> {
    if (this.#ready) return;
    const { fs, cache, parse } = this.#options;
    const saved = await cache.load();
    const cached = new Map((saved?.files ?? []).map(file => [file.path, file]));
    for (const path of await fs.list()) {
      const stat = await fs.stat(path);
      if (!stat) continue;
      const previous = cached.get(path);
      if (previous && previous.size === stat.size && previous.mtimeMs === stat.mtimeMs) {
        this.#add(path, { size: stat.size, mtimeMs: stat.mtimeMs, hash: previous.hash, symbols: [...previous.symbols] });
        continue;
      }
      const text = await fs.read(path);
      if (text === null) continue;
      this.#parses++;
      this.#add(path, { size: stat.size, mtimeMs: stat.mtimeMs, hash: hashText(text), symbols: [...parse(path, text)] });
    }
    this.#pending = [];
    this.#ready = true;
    await this.#save();
  }

  async #save(): Promise<void> {
    const files = [...this.#files].map(([path, entry]): CachedFile => ({ path, ...entry }));
    await this.#options.cache.save({ savedAt: this.#options.now(), files });
  }

  notify(path: string): void {
    this.#pending.push(path);
  }

  async flush(): Promise<void> {
    await this.ensureReady();
    const batch = this.#pending;
    this.#pending = [];
    for (const path of batch) {
      const stat = await this.#options.fs.stat(path);
      const text = stat ? await this.#options.fs.read(path) : null;
      if (!stat || text === null) { this.#remove(path); continue; }
      this.#parses++;
      this.#add(path, { size: stat.size, mtimeMs: stat.mtimeMs, hash: hashText(text), symbols: [...this.#options.parse(path, text)] });
    }
    await this.#save();
  }

  query(name: string): readonly string[] {
    return [...(this.#bySymbol.get(name) ?? [])].sort();
  }

  stats(): IndexStats {
    return { ready: this.#ready, files: this.#files.size, pending: this.#pending.length, parses: this.#parses };
  }
}
