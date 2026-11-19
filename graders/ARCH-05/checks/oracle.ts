import type { LedgerEvent } from '../starter/src/events.ts';

/** 独立全量折叠：每次都从完整事件表重新推导，故意不复用增量结构，只用于差分。 */
type Attempt = { callId: string; seq: number; outcome: string };
type OracleRun = { ns: string; brief: string; run: string; idem: string; body: string; seq: number; owner: string; attempts: Attempt[]; report?: { status: string; seq: number; at: number }; history: Record<string, unknown>[] };

const key = (brief: string, run: string, idem: string) => JSON.stringify([brief, run, idem]);
function reportState(status: string): [string, string | undefined] {
  if (status === 'ready') return ['completed', undefined];
  if (['hand_back', 'failed', 'dropped'].includes(status)) return ['released', status];
  return ['blocked', undefined];
}
function stateOf(run: OracleRun): [string, string | undefined] {
  if (run.report) return reportState(run.report.status);
  const count = (outcome: string) => run.attempts.filter(item => item.outcome === outcome).length;
  if (count('succeeded') > 0 || count('unknown') > 0) return ['booked', undefined];
  if (count('tool_error') > 0) return ['released', 'dispatch_failed'];
  if (run.attempts.length > 0 && count('guard_denied') === run.attempts.length) return ['denied', undefined];
  return ['booked', undefined];
}

export function oracleFold(events: readonly LedgerEvent[]): unknown {
  let last = 0;
  const runs: OracleRun[] = [];
  const pending: [string, string][] = [];
  const counters = { duplicates: 0, briefBusy: 0, orphanReports: 0, evictedPending: 0 };
  const find = (ns: string) => runs.find(run => run.ns === ns);
  for (const event of events) {
    if (event.seq <= last) continue;
    last = event.seq;
    if (event.type === 'dispatch') {
      const ns = key(event.brief, event.run, event.idem);
      let run = find(ns);
      if (!run) {
        if (runs.some(other => other.brief === event.brief && ['booked', 'blocked'].includes(stateOf(other)[0]))) counters.briefBusy++;
        run = { ns, brief: event.brief, run: event.run, idem: event.idem, body: event.body, seq: event.seq, owner: event.callId, attempts: [], history: [] };
        runs.push(run);
      } else if (stateOf(run)[0] === 'denied') { run.body = event.body; run.owner = event.callId; } else counters.duplicates++;
      run.attempts.push({ callId: event.callId, seq: event.seq, outcome: 'unknown' });
      const existing = pending.findIndex(([callId]) => callId === event.callId);
      if (existing >= 0) pending.splice(existing, 1);
      pending.push([event.callId, ns]);
      while (pending.length > 512) { pending.shift(); counters.evictedPending++; }
    } else if (event.type === 'result') {
      const index = pending.findIndex(([callId]) => callId === event.callId);
      if (index < 0) continue;
      const [, ns] = pending.splice(index, 1)[0]!;
      const run = find(ns)!;
      const attempt = [...run.attempts].reverse().find(item => item.callId === event.callId && item.outcome === 'unknown')!;
      attempt.outcome = event.outcome;
    } else {
      const run = find(key(event.brief, event.run, event.idem));
      if (!run) { counters.orphanReports++; continue; }
      const [next] = reportState(event.status);
      if (next === 'released') {
        const [state, release] = stateOf(run);
        run.history.push(release === undefined ? { state, seq: event.seq, at: event.at } : { state, release, seq: event.seq, at: event.at });
        if (run.history.length > 4) run.history.shift();
      }
      run.report = { status: event.status, seq: event.seq, at: event.at };
    }
  }
  const outRuns: Record<string, unknown> = {};
  for (const run of runs) {
    const [state, release] = stateOf(run);
    const total = (outcome: string) => run.attempts.filter(item => item.outcome === outcome).length;
    outRuns[run.ns] = {
      ns: run.ns, brief: run.brief, run: run.run, idem: run.idem, body: run.body, seq: run.seq, state,
      ...(release === undefined ? {} : { release }), createdByCallId: run.owner,
      attempts: run.attempts.slice(-8),
      totals: { total: run.attempts.length, succeeded: total('succeeded'), unknown: total('unknown'), toolError: total('tool_error'), guardDenied: total('guard_denied') },
      ...(run.report ? { report: run.report } : {}),
      releasedHistory: run.history,
    };
  }
  const briefs: Record<string, unknown> = {};
  for (const brief of new Set(runs.map(run => run.brief))) {
    const members = runs.filter(run => run.brief === brief);
    const states = members.map(run => stateOf(run)[0]);
    const latest = members.reduce((best, run) => run.seq > best.seq ? run : best);
    briefs[brief] = { brief, state: states.some(state => state === 'booked' || state === 'blocked') ? 'occupied' : states.includes('completed') ? 'closed' : 'free', latestRun: latest.ns, runs: members.length };
  }
  return { lastSeq: last, runs: outRuns, briefs, pending: Object.fromEntries(pending), counters };
}

/** 固定种子的线性同余生成器。 */
export function random(seed: number): (limit: number) => number {
  let state = seed >>> 0;
  return limit => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state % limit; };
}

export function seededEvents(seed: number, count: number): LedgerEvent[] {
  const next = random(seed);
  const events: LedgerEvent[] = [];
  const statuses = ['ready', 'hand_back', 'failed', 'dropped', 'blocked', 'paused'];
  const outcomes = ['succeeded', 'tool_error', 'guard_denied', 'guard_denied'] as const;
  const calls: string[] = [];
  let seq = 0;
  for (let index = 0; index < count; index++) {
    seq += 1 + next(3);
    const roll = next(10);
    const brief = 'b' + next(4), run = 'r' + next(3), idem = 'i' + next(2);
    if (roll < 4) {
      const callId = next(6) === 0 && calls.length > 0 ? calls[next(calls.length)]! : 'c' + index;
      calls.push(callId);
      events.push({ type: 'dispatch', seq, at: seq * 10, callId, brief, run, idem, body: 'body-' + index });
    } else if (roll < 8) {
      const callId = calls.length > 0 && next(8) > 0 ? calls[next(calls.length)]! : 'ghost-' + index;
      events.push({ type: 'result', seq, at: seq * 10, callId, outcome: outcomes[next(outcomes.length)]! });
    } else {
      events.push({ type: 'report', seq, at: seq * 10, brief, run, idem, status: statuses[next(statuses.length)]! });
    }
    if (next(12) === 0 && events.length > 2) events.push({ ...events[next(events.length - 1)]! });
  }
  return events;
}
