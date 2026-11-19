import {
  MAX_ATTEMPTS_SHOWN, MAX_PENDING, MAX_RELEASED_HISTORY, namespaceKey,
  type AttemptOutcome, type BriefState, type LedgerEvent, type LedgerRun, type LedgerSnapshot, type ReleasedEntry, type RunRelease, type RunState,
} from './events.ts';

const ORDER = ['succeeded', 'unknown', 'tool_error', 'guard_denied'] as const;
type Counts = [number, number, number, number];

class Entry {
  state: RunState = 'booked';
  release: RunRelease | undefined;
  readonly counts: Counts = [0, 0, 0, 0];
  readonly log: { callId: string; seq: number; outcome: AttemptOutcome }[] = [];
  report: { status: string; seq: number; at: number } | undefined;
  readonly history: ReleasedEntry[] = [];
  readonly ns: string; readonly brief: string; readonly run: string; readonly idem: string; readonly seq: number;
  body: string; owner: string;
  constructor(ns: string, brief: string, run: string, idem: string, body: string, seq: number, owner: string) {
    this.ns = ns; this.brief = brief; this.run = run; this.idem = idem; this.body = body; this.seq = seq; this.owner = owner;
  }
  derived(): RunState {
    const [succeeded, unknown, toolError, denied] = this.counts;
    const total = succeeded + unknown + toolError + denied;
    if (succeeded + unknown > 0) return 'booked';
    if (toolError > 0) return 'released';
    return total > 0 && denied === total ? 'denied' : 'booked';
  }
}

function check(event: LedgerEvent): void {
  const ok = (v: unknown) => typeof v === 'string' && v.length > 0;
  const fail = (): never => { throw new TypeError('invalid ledger event'); };
  if (!event || !Number.isSafeInteger(event.seq) || event.seq <= 0 || typeof event.at !== 'number' || !Number.isFinite(event.at)) fail();
  switch (event.type) {
    case 'dispatch': if (!ok(event.callId) || !ok(event.brief) || !ok(event.run) || !ok(event.idem) || typeof event.body !== 'string') fail(); break;
    case 'result': if (!ok(event.callId) || !(ORDER as readonly string[]).includes(event.outcome) || event.outcome === ('unknown' as string)) fail(); break;
    case 'report': if (!ok(event.brief) || !ok(event.run) || !ok(event.idem) || !ok(event.status)) fail(); break;
    default: fail();
  }
}

/** 运行表 + 按工作项的占用/完成集合；待结算表用插入队列与懒删除维护淘汰顺序。 */
export class DispatchLedger {
  #last = 0;
  readonly #entries = new Map<string, Entry>();
  readonly #occupied = new Map<string, Set<string>>();
  readonly #completed = new Map<string, Set<string>>();
  readonly #briefRuns = new Map<string, { count: number; latest: Entry }>();
  readonly #pending = new Map<string, { ns: string; ticket: number }>();
  readonly #queue: { callId: string; ticket: number }[] = [];
  #head = 0;
  #ticket = 0;
  #duplicates = 0; #briefBusy = 0; #orphans = 0; #evicted = 0;

  constructor(events: readonly LedgerEvent[] = []) { this.apply(events); }

  apply(events: readonly LedgerEvent[]): void {
    events.forEach(check);
    for (const event of events) {
      if (event.seq <= this.#last) continue;
      this.#last = event.seq;
      switch (event.type) {
        case 'dispatch': this.#onDispatch(event); break;
        case 'result': this.#onResult(event.callId, event.outcome); break;
        case 'report': this.#onReport(event); break;
      }
    }
  }

  #set(map: Map<string, Set<string>>, brief: string): Set<string> {
    let set = map.get(brief);
    if (!set) map.set(brief, set = new Set());
    return set;
  }

  #move(entry: Entry, state: RunState, release: RunRelease | undefined): void {
    entry.state = state; entry.release = release;
    const occupied = this.#set(this.#occupied, entry.brief);
    const completed = this.#set(this.#completed, entry.brief);
    if (state === 'booked' || state === 'blocked') occupied.add(entry.ns); else occupied.delete(entry.ns);
    if (state === 'completed') completed.add(entry.ns); else completed.delete(entry.ns);
  }

  #refresh(entry: Entry): void {
    if (entry.report) return;
    const state = entry.derived();
    this.#move(entry, state, state === 'released' ? 'dispatch_failed' : undefined);
  }

  #onDispatch(event: Extract<LedgerEvent, { type: 'dispatch' }>): void {
    const ns = namespaceKey(event.brief, event.run, event.idem);
    let entry = this.#entries.get(ns);
    if (!entry) {
      if (this.#set(this.#occupied, event.brief).size > 0) this.#briefBusy++;
      entry = new Entry(ns, event.brief, event.run, event.idem, event.body, event.seq, event.callId);
      this.#entries.set(ns, entry);
      const info = this.#briefRuns.get(event.brief);
      if (!info) this.#briefRuns.set(event.brief, { count: 1, latest: entry });
      else { info.count++; if (entry.seq > info.latest.seq) info.latest = entry; }
    } else if (entry.state === 'denied') {
      entry.body = event.body; entry.owner = event.callId;
    } else this.#duplicates++;
    entry.log.push({ callId: event.callId, seq: event.seq, outcome: 'unknown' });
    if (entry.log.length > MAX_ATTEMPTS_SHOWN * 4) entry.log.splice(0, entry.log.length - MAX_ATTEMPTS_SHOWN);
    entry.counts[1]++;
    const ticket = ++this.#ticket;
    this.#pending.set(event.callId, { ns, ticket });
    this.#queue.push({ callId: event.callId, ticket });
    while (this.#pending.size > MAX_PENDING) {
      const head = this.#queue[this.#head++]!;
      if (this.#pending.get(head.callId)?.ticket === head.ticket) { this.#pending.delete(head.callId); this.#evicted++; }
    }
    if (this.#head > 4096 && this.#head * 2 > this.#queue.length) { this.#queue.splice(0, this.#head); this.#head = 0; }
    this.#refresh(entry);
  }

  #onResult(callId: string, outcome: Exclude<AttemptOutcome, 'unknown'>): void {
    const pending = this.#pending.get(callId);
    if (!pending) return;
    this.#pending.delete(callId);
    const entry = this.#entries.get(pending.ns)!;
    entry.counts[1]--;
    entry.counts[ORDER.indexOf(outcome)]++;
    for (let index = entry.log.length - 1; index >= 0; index--) {
      const item = entry.log[index]!;
      if (item.callId === callId && item.outcome === 'unknown') { item.outcome = outcome; break; }
    }
    if (entry.log.length > MAX_ATTEMPTS_SHOWN * 4) entry.log.splice(0, entry.log.length - MAX_ATTEMPTS_SHOWN);
    this.#refresh(entry);
  }

  #onReport(event: Extract<LedgerEvent, { type: 'report' }>): void {
    const entry = this.#entries.get(namespaceKey(event.brief, event.run, event.idem));
    if (!entry) { this.#orphans++; return; }
    const map: Record<string, [RunState, RunRelease?]> = { ready: ['completed'], hand_back: ['released', 'hand_back'], failed: ['released', 'failed'], dropped: ['released', 'dropped'] };
    const [state, release] = map[event.status] ?? ['blocked'];
    if (state === 'released') {
      entry.history.push(entry.release === undefined ? { state: entry.state, seq: event.seq, at: event.at } : { state: entry.state, release: entry.release, seq: event.seq, at: event.at });
      while (entry.history.length > MAX_RELEASED_HISTORY) entry.history.shift();
    }
    entry.report = { status: event.status, seq: event.seq, at: event.at };
    this.#move(entry, state, release);
  }

  snapshot(): LedgerSnapshot {
    const runs: Record<string, LedgerRun> = {};
    for (const entry of this.#entries.values()) {
      const [succeeded, unknown, toolError, guardDenied] = entry.counts;
      const run: LedgerRun = {
        ns: entry.ns, brief: entry.brief, run: entry.run, idem: entry.idem, body: entry.body, seq: entry.seq, state: entry.state,
        ...(entry.release ? { release: entry.release } : {}),
        createdByCallId: entry.owner,
        attempts: Object.freeze(entry.log.slice(-MAX_ATTEMPTS_SHOWN).map(item => Object.freeze({ ...item }))),
        totals: Object.freeze({ total: succeeded + unknown + toolError + guardDenied, succeeded, unknown, toolError, guardDenied }),
        ...(entry.report ? { report: Object.freeze({ ...entry.report }) } : {}),
        releasedHistory: Object.freeze(entry.history.map(item => Object.freeze({ ...item }))),
      };
      runs[entry.ns] = Object.freeze(run);
    }
    const briefs: Record<string, BriefState> = {};
    for (const [brief, info] of this.#briefRuns) {
      const state = (this.#occupied.get(brief)?.size ?? 0) > 0 ? 'occupied' : (this.#completed.get(brief)?.size ?? 0) > 0 ? 'closed' : 'free';
      briefs[brief] = Object.freeze({ brief, state, latestRun: info.latest.ns, runs: info.count });
    }
    const pending: Record<string, string> = {};
    for (let index = this.#head; index < this.#queue.length; index++) {
      const item = this.#queue[index]!;
      const current = this.#pending.get(item.callId);
      if (current?.ticket === item.ticket) pending[item.callId] = current.ns;
    }
    return Object.freeze({
      lastSeq: this.#last, runs: Object.freeze(runs), briefs: Object.freeze(briefs), pending: Object.freeze(pending),
      counters: Object.freeze({ duplicates: this.#duplicates, briefBusy: this.#briefBusy, orphanReports: this.#orphans, evictedPending: this.#evicted }),
    });
  }
}

export function foldLedger(events: readonly LedgerEvent[]): LedgerSnapshot {
  return new DispatchLedger(events).snapshot();
}
