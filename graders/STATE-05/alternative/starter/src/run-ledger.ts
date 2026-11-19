import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { open, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  EVENTS_FILE, STATE_FILE, runDirectoryName,
  type AppendOptions, type LedgerOptions, type LedgerStats, type RunEvent, type RunState, type RunStatus, type TerminalStatus,
} from './types.ts';

type Record_ = { runId: string; dir: string; status: RunStatus; issued: number; durable: number; log: RunEvent[]; written: number; resident: boolean };
const STATUSES: readonly TerminalStatus[] = ['done', 'failed', 'cancelled'];

function parseLog(text: string): { events: RunEvent[]; complete: string } {
  const cut = text.lastIndexOf('\n') + 1;
  const complete = text.slice(0, cut);
  return { events: complete.split('\n').filter(line => line.length > 0).map(line => JSON.parse(line) as RunEvent), complete };
}

/** 全部运行共用一条串行写队列；每个运行记录已落盘的事件条数，未落盘部分就是待写批次。 */
export class RunLedger {
  readonly #root: string;
  readonly #keep: number;
  readonly #hook: LedgerOptions['onCheckpoint'];
  readonly #records = new Map<string, Record_>();
  readonly #finished = new Map<string, true>();
  #chain: Promise<void> = Promise.resolve();
  #batches = 0;

  constructor(root: string, options: LedgerOptions = {}) {
    if (options.retainTerminal !== undefined && (!Number.isSafeInteger(options.retainTerminal) || options.retainTerminal < 0)) throw new RangeError('invalid retainTerminal');
    this.#root = root;
    this.#keep = options.retainTerminal ?? 20;
    this.#hook = options.onCheckpoint;
    mkdirSync(root, { recursive: true });
    for (const entry of readdirSync(root)) {
      const dir = join(root, entry);
      if (!statSync(dir).isDirectory()) continue;
      const file = join(dir, EVENTS_FILE);
      const raw = existsSync(file) ? readFileSync(file, 'utf8') : '';
      const { events, complete } = parseLog(raw);
      if (complete.length !== raw.length) { writeFileSync(file + '.repair', complete); renameSync(file + '.repair', file); }
      let recorded = 0;
      try { recorded = (JSON.parse(readFileSync(join(dir, STATE_FILE), 'utf8')) as RunState).stableSequence; } catch { recorded = 0; }
      const top = events.length === 0 ? 0 : Math.max(...events.map(event => event.sequence));
      let status: RunStatus = 'running';
      for (const event of events) if (event.status) status = event.status;
      const runId = decodeURIComponent(entry);
      const record: Record_ = { runId, dir, status, issued: Math.max(top, recorded), durable: top, log: status === 'running' ? events : [], written: events.length, resident: status === 'running' };
      if (status !== 'running') { record.written = 0; this.#finished.set(runId, true); }
      this.#records.set(runId, record);
    }
  }

  #get(runId: string): Record_ {
    const record = this.#records.get(runId);
    if (!record) throw new Error('unknown run: ' + runId);
    return record;
  }

  createRun(runId: string): void {
    if (typeof runId !== 'string' || runId.length === 0) throw new TypeError('runId must be a non-empty string');
    if (this.#records.has(runId)) throw new Error('run already exists: ' + runId);
    const dir = join(this.#root, runDirectoryName(runId));
    mkdirSync(dir, { recursive: true });
    this.#records.set(runId, { runId, dir, status: 'running', issued: 0, durable: 0, log: [], written: 0, resident: true });
  }

  append(runId: string, type: string, payload: unknown, options: AppendOptions = {}): Promise<number> {
    let record: Record_;
    try {
      record = this.#get(runId);
      if (record.status !== 'running') throw new Error('run is terminal: ' + runId);
      if (typeof type !== 'string' || type.length === 0) throw new TypeError('type must be a non-empty string');
      if (options.status !== undefined && !STATUSES.includes(options.status)) throw new TypeError('invalid terminal status');
    } catch (error) { return Promise.reject(error); }
    record.issued += 1;
    const event: RunEvent = Object.freeze(options.status ? { runId, sequence: record.issued, type, payload: structuredClone(payload), status: options.status } : { runId, sequence: record.issued, type, payload: structuredClone(payload) });
    record.log.push(event);
    const sequence = event.sequence;
    if (options.status) {
      record.status = options.status;
      this.#finished.set(runId, true);
      const resident = [...this.#finished.keys()].filter(id => this.#records.get(id)!.resident);
      while (resident.length > this.#keep) this.#records.get(resident.shift()!)!.resident = false;
    }
    if (options.debounced && !options.status) return Promise.resolve(sequence);
    return this.#schedule(record).then(() => sequence);
  }

  #schedule(record: Record_): Promise<void> {
    const job = this.#chain.then(async () => {
      if (record.written >= record.log.length) return;
      const batch = record.log.slice(record.written);
      const status = record.status;
      const handle = await open(join(record.dir, EVENTS_FILE), 'a');
      try { await handle.write(batch.map(event => JSON.stringify(event)).join('\n') + '\n'); await handle.sync(); } finally { await handle.close(); }
      record.written += batch.length;
      record.durable = batch[batch.length - 1]!.sequence;
      this.#batches += 1;
      this.#hook?.('events-written', record.runId);
      const target = join(record.dir, STATE_FILE);
      const state: RunState = { runId: record.runId, status, stableSequence: record.durable };
      await writeFile(target + '.next', JSON.stringify(state));
      await rename(target + '.next', target);
      this.#hook?.('state-written', record.runId);
      if (!record.resident && record.written === record.log.length) { record.log = []; record.written = 0; }
    });
    this.#chain = job.catch(() => undefined);
    return job;
  }

  async flush(runId?: string): Promise<void> {
    const targets = runId === undefined ? [...this.#records.values()] : [this.#get(runId)];
    await Promise.all(targets.map(record => this.#schedule(record)));
  }

  async events(runId: string): Promise<readonly RunEvent[]> {
    const record = this.#get(runId);
    if (record.resident) return Object.freeze(record.log.slice());
    await this.#schedule(record);
    const file = join(record.dir, EVENTS_FILE);
    return Object.freeze(existsSync(file) ? parseLog(readFileSync(file, 'utf8')).events : []);
  }

  state(runId: string): RunState {
    const record = this.#get(runId);
    return Object.freeze({ runId, status: record.status, stableSequence: record.durable });
  }

  stats(): LedgerStats {
    let memoryRuns = 0;
    for (const record of this.#records.values()) if (record.resident) memoryRuns += 1;
    return Object.freeze({ writes: this.#batches, memoryRuns });
  }

  close(): Promise<void> { return this.flush(); }
}
