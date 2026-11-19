import type { CachePort, CacheSnapshot, FileStat, FileSystemPort } from '../starter/src/ports.ts';

/** 内存文件系统：可计数、可在指定操作前挂起，用于构造确定的交错。 */
export class MemoryFs implements FileSystemPort {
  readonly files = new Map<string, { text: string; mtimeMs: number }>();
  readonly calls = { list: 0, stat: 0, read: 0 };
  readonly reads: string[] = [];
  gate: ((op: 'list' | 'stat' | 'read', path: string) => Promise<void> | void) | undefined;
  failList = 0;
  failRead: string | undefined;
  clock = 0;

  write(path: string, text: string, mtimeMs?: number): void {
    this.clock = mtimeMs ?? this.clock + 5000;
    this.files.set(path, { text, mtimeMs: this.clock });
  }
  remove(path: string): void { this.files.delete(path); }

  async list(): Promise<readonly string[]> {
    this.calls.list++;
    await this.gate?.('list', '');
    if (this.failList > 0) { this.failList--; throw new Error('list failed'); }
    return [...this.files.keys()].sort();
  }
  async stat(path: string): Promise<FileStat | null> {
    this.calls.stat++;
    await this.gate?.('stat', path);
    const file = this.files.get(path);
    return file ? { size: Buffer.byteLength(file.text), mtimeMs: file.mtimeMs } : null;
  }
  async read(path: string): Promise<string | null> {
    this.calls.read++;
    this.reads.push(path);
    await this.gate?.('read', path);
    if (this.failRead === path) throw new Error('read failed: ' + path);
    return this.files.get(path)?.text ?? null;
  }
}

export class MemoryCache implements CachePort {
  saved: CacheSnapshot | null = null;
  saves = 0;
  async load(): Promise<CacheSnapshot | null> { return this.saved === null ? null : structuredClone(this.saved); }
  async save(snapshot: CacheSnapshot): Promise<void> { this.saves++; this.saved = structuredClone(snapshot); }
}

export const parse = (_path: string, text: string): readonly string[] => [...text.matchAll(/^def (\w+)/gm)].map(match => match[1]!);

export function barrier() {
  let release!: () => void;
  const opened = new Promise<void>(resolve => { release = resolve; });
  let reached!: () => void;
  const arrived = new Promise<void>(resolve => { reached = resolve; });
  return { opened, release, arrived, reached };
}

export const tick = async (count = 20) => { for (let i = 0; i < count; i++) await new Promise<void>(resolve => setImmediate(resolve)); };
