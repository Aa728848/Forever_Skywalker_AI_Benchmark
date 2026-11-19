import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  EVENTS_FILE, STATE_FILE, runDirectoryName,
  type AppendOptions, type LedgerOptions, type LedgerStats, type RunEvent, type RunState, type RunStatus,
} from './types.ts';

interface Run {
  runId: string;
  directory: string;
  status: RunStatus;
  next: number;
  stable: number;
  events: RunEvent[] | null;
  queue: Promise<void>;
}

export class RunLedger {
  readonly #root: string;
  readonly #retain: number;
  readonly #checkpoint: LedgerOptions['onCheckpoint'];
  readonly #runs = new Map<string, Run>();
  readonly #terminalOrder: string[] = [];
  #writes = 0;

  constructor(root: string, options: LedgerOptions = {}) {
    this.#root = root;
    this.#retain = options.retainTerminal ?? 20;
    this.#checkpoint = options.onCheckpoint;
    mkdirSync(root, { recursive: true });
    for (const name of readdirSync(root)) {
      const directory = join(root, name);
      if (!statSync(directory).isDirectory()) continue;
      const runId = decodeURIComponent(name);
      const eventsPath = join(directory, EVENTS_FILE);
      const events = existsSync(eventsPath)
        ? readFileSync(eventsPath, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as RunEvent)
        : [];
      let state: RunState = { runId, status: 'running', stableSequence: 0 };
      if (existsSync(join(directory, STATE_FILE))) state = JSON.parse(readFileSync(join(directory, STATE_FILE), 'utf8')) as RunState;
      const status = events.findLast(event => event.status !== undefined)?.status ?? 'running';
      this.#runs.set(runId, { runId, directory, status, next: state.stableSequence + 1, stable: state.stableSequence, events: status === 'running' ? events : null, queue: Promise.resolve() });
      if (status !== 'running') this.#terminalOrder.push(runId);
    }
  }

  #run(runId: string): Run {
    const run = this.#runs.get(runId);
    if (!run) throw new Error('unknown run: ' + runId);
    return run;
  }

  createRun(runId: string): void {
    if (this.#runs.has(runId)) throw new Error('run already exists: ' + runId);
    const directory = join(this.#root, runDirectoryName(runId));
    mkdirSync(directory, { recursive: true });
    this.#runs.set(runId, { runId, directory, status: 'running', next: 1, stable: 0, events: [], queue: Promise.resolve() });
  }

  async append(runId: string, type: string, payload: unknown, options: AppendOptions = {}): Promise<number> {
    const run = this.#run(runId);
    if (run.status !== 'running') throw new Error('run is terminal: ' + runId);
    const event: RunEvent = { runId, sequence: run.next++, type, payload, ...(options.status ? { status: options.status } : {}) };
    run.events?.push(event);
    if (options.status) {
      run.status = options.status;
      this.#terminalOrder.push(runId);
      this.#evict();
    }
    const write = run.queue.then(() => this.#write(run, [event]));
    run.queue = write;
    if (!options.debounced || options.status) await write;
    return event.sequence;
  }

  #evict(): void {
    const resident = this.#terminalOrder.filter(id => this.#runs.get(id)!.events !== null);
    while (resident.length > this.#retain) this.#runs.get(resident.shift()!)!.events = null;
  }

  async #write(run: Run, batch: RunEvent[]): Promise<void> {
    const stableSequence = batch[batch.length - 1]!.sequence;
    await writeFile(join(run.directory, STATE_FILE), JSON.stringify({ runId: run.runId, status: run.status, stableSequence }));
    this.#checkpoint?.('state-written', run.runId);
    await appendFile(join(run.directory, EVENTS_FILE), batch.map(event => JSON.stringify(event) + '\n').join(''));
    this.#writes++;
    run.stable = stableSequence;
    this.#checkpoint?.('events-written', run.runId);
  }

  async flush(runId?: string): Promise<void> {
    const runs = runId === undefined ? [...this.#runs.values()] : [this.#run(runId)];
    await Promise.all(runs.map(run => run.queue));
  }

  async events(runId: string): Promise<readonly RunEvent[]> {
    const run = this.#run(runId);
    if (run.events) return [...run.events];
    const path = join(run.directory, EVENTS_FILE);
    return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as RunEvent) : [];
  }

  state(runId: string): RunState {
    const run = this.#run(runId);
    return { runId, status: run.status, stableSequence: run.stable };
  }

  stats(): LedgerStats {
    return { writes: this.#writes, memoryRuns: [...this.#runs.values()].filter(run => run.events !== null).length };
  }

  close(): Promise<void> { return this.flush(); }
}
