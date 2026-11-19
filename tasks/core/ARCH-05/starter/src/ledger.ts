import {
  MAX_ATTEMPTS_SHOWN, MAX_RELEASED_HISTORY, namespaceKey,
  type BriefState, type LedgerAttempt, type LedgerEvent, type LedgerRun, type LedgerSnapshot,
  type ReleasedEntry, type RunRelease, type RunState,
} from './events.ts';

interface Totals { total: number; succeeded: number; unknown: number; toolError: number; guardDenied: number }
interface Run {
  ns: string; brief: string; run: string; idem: string; body: string; seq: number;
  state: RunState; release: RunRelease | undefined; createdByCallId: string;
  attempts: LedgerAttempt[]; totals: Totals;
  report: { status: string; seq: number; at: number } | undefined;
  releasedHistory: ReleasedEntry[];
}

function aggregate(totals: Totals): RunState {
  if (totals.succeeded > 0) return 'booked';
  if (totals.toolError > 0) return 'released';
  if (totals.unknown > 0) return 'booked';
  if (totals.total > 0 && totals.guardDenied === totals.total) return 'denied';
  return 'booked';
}

function transition(status: string): { state: RunState; release?: RunRelease } {
  if (status === 'ready') return { state: 'completed' };
  if (status === 'hand_back' || status === 'failed' || status === 'dropped') return { state: 'released', release: status };
  return { state: 'blocked' };
}

export class DispatchLedger {
  #lastSeq = 0;
  readonly #runs = new Map<string, Run>();
  #briefs = new Map<string, BriefState>();
  readonly #pending = new Map<string, string>();
  readonly #counters = { duplicates: 0, briefBusy: 0, orphanReports: 0, evictedPending: 0 };

  constructor(events: readonly LedgerEvent[] = []) { this.apply(events); }

  apply(events: readonly LedgerEvent[]): void {
    for (const event of events) {
      this.#lastSeq = Math.max(this.#lastSeq, event.seq);
      if (event.type === 'dispatch') this.#dispatch(event);
      else if (event.type === 'result') this.#result(event);
      else this.#report(event);
      this.#rebuildBriefs();
    }
  }

  #rebuildBriefs(): void {
    const briefs = new Map<string, BriefState>();
    const latest = new Map<string, number>();
    for (const run of this.#runs.values()) {
      const current = briefs.get(run.brief);
      const occupied = run.state === 'booked' || run.state === 'blocked';
      const state = current?.state === 'occupied' || occupied ? 'occupied' : current?.state === 'closed' || run.state === 'completed' ? 'closed' : 'free';
      const newer = run.seq > (latest.get(run.brief) ?? 0);
      if (newer) latest.set(run.brief, run.seq);
      briefs.set(run.brief, { brief: run.brief, state, latestRun: newer ? run.ns : current!.latestRun, runs: (current?.runs ?? 0) + 1 });
    }
    this.#briefs = briefs;
  }

  #settle(run: Run): void {
    if (run.report !== undefined) return;
    const state = aggregate(run.totals);
    run.state = state;
    run.release = state === 'released' ? 'dispatch_failed' : undefined;
  }

  #dispatch(event: Extract<LedgerEvent, { type: 'dispatch' }>): void {
    const ns = namespaceKey(event.brief, event.run, event.idem);
    let run = this.#runs.get(ns);
    if (run === undefined) {
      if (this.#briefs.get(event.brief)?.state === 'occupied') this.#counters.briefBusy++;
      run = { ns, brief: event.brief, run: event.run, idem: event.idem, body: event.body, seq: event.seq, state: 'booked', release: undefined,
        createdByCallId: event.callId, attempts: [], totals: { total: 0, succeeded: 0, unknown: 0, toolError: 0, guardDenied: 0 },
        report: undefined, releasedHistory: [] };
      this.#runs.set(ns, run);
    } else this.#counters.duplicates++;
    run.attempts.push({ callId: event.callId, seq: event.seq, outcome: 'unknown' });
    if (run.attempts.length > MAX_ATTEMPTS_SHOWN) run.attempts.shift();
    run.totals.total++; run.totals.unknown++;
    this.#pending.set(event.callId, ns);
    this.#settle(run);
  }

  #result(event: Extract<LedgerEvent, { type: 'result' }>): void {
    const ns = this.#pending.get(event.callId);
    if (ns === undefined) return;
    this.#pending.delete(event.callId);
    const run = this.#runs.get(ns)!;
    run.totals.unknown--;
    if (event.outcome === 'succeeded') run.totals.succeeded++;
    else if (event.outcome === 'tool_error') run.totals.toolError++;
    else run.totals.guardDenied++;
    const attempt = run.attempts.find(item => item.callId === event.callId && item.outcome === 'unknown');
    if (attempt !== undefined) run.attempts[run.attempts.indexOf(attempt)] = { ...attempt, outcome: event.outcome };
    this.#settle(run);
  }

  #report(event: Extract<LedgerEvent, { type: 'report' }>): void {
    const run = this.#runs.get(namespaceKey(event.brief, event.run, event.idem));
    if (run === undefined) { this.#counters.orphanReports++; return; }
    const next = transition(event.status);
    if (next.state === 'released') {
      run.releasedHistory.push({ state: run.state, ...(run.release === undefined ? {} : { release: run.release }), seq: event.seq, at: event.at });
      if (run.releasedHistory.length > MAX_RELEASED_HISTORY) run.releasedHistory.shift();
    }
    run.report = { status: event.status, seq: event.seq, at: event.at };
    run.state = next.state;
    run.release = next.release;
  }

  snapshot(): LedgerSnapshot {
    const runs: Record<string, LedgerRun> = {};
    for (const [ns, run] of this.#runs) {
      const { release, report, ...rest } = run;
      runs[ns] = { ...rest, ...(release === undefined ? {} : { release }), ...(report === undefined ? {} : { report }) };
    }
    return {
      lastSeq: this.#lastSeq,
      runs,
      briefs: Object.fromEntries(this.#briefs),
      pending: Object.fromEntries(this.#pending),
      counters: { ...this.#counters },
    };
  }
}

export function foldLedger(events: readonly LedgerEvent[]): LedgerSnapshot {
  return new DispatchLedger(events).snapshot();
}
