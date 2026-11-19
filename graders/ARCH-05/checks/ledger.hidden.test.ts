import test from 'node:test';
import assert from 'node:assert/strict';
import { DispatchLedger, foldLedger } from '../starter/src/ledger.ts';
import { DispatchGuard } from '../starter/src/guard.ts';
import { namespaceKey, type LedgerEvent, type LedgerSnapshot } from '../starter/src/events.ts';
import { oracleFold, random, seededEvents } from './oracle.ts';

let seq = 0;
const at = () => ++seq * 10;
const dispatch = (callId: string, brief = 'b', run = 'r', idem = 'i', body = 'body'): LedgerEvent => ({ type: 'dispatch', seq: ++seq, at: at(), callId, brief, run, idem, body });
const result = (callId: string, outcome: 'succeeded' | 'tool_error' | 'guard_denied'): LedgerEvent => ({ type: 'result', seq: ++seq, at: at(), callId, outcome });
const report = (status: string, brief = 'b', run = 'r', idem = 'i'): LedgerEvent => ({ type: 'report', seq: ++seq, at: at(), brief, run, idem, status });
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const ns = namespaceKey('b', 'r', 'i');

test('hidden/aggregation-priority-table', () => {
  const cases: [string[], string][] = [
    [['succeeded', 'tool_error'], 'booked'],
    [['tool_error', 'unknown'], 'booked'],
    [['tool_error', 'guard_denied'], 'released'],
    [['guard_denied', 'guard_denied'], 'denied'],
    [['guard_denied', 'unknown'], 'booked'],
    [['tool_error'], 'released'],
  ];
  for (const [outcomes, expected] of cases) {
    const events: LedgerEvent[] = [];
    outcomes.forEach((outcome, index) => {
      events.push(dispatch('call-' + seq + '-' + index));
      if (outcome !== 'unknown') events.push(result((events.at(-1) as { callId: string }).callId, outcome as 'succeeded'));
    });
    const run = foldLedger(events).runs[ns]!;
    assert.equal(run.state, expected, outcomes.join('+'));
    if (expected === 'released') assert.equal(run.release, 'dispatch_failed');
    else assert.equal(run.release, undefined);
  }
});

test('hidden/denied-retry-reclaims-namespace', () => {
  const ledger = new DispatchLedger([dispatch('first', 'b', 'r', 'i', 'wrong shape'), result('first', 'guard_denied')]);
  assert.equal(ledger.snapshot().runs[ns]!.state, 'denied');
  ledger.apply([dispatch('second', 'b', 'r', 'i', 'fixed shape')]);
  const run = ledger.snapshot().runs[ns]!;
  assert.equal(ledger.snapshot().counters.duplicates, 0, '在被拒的运行上重试不算重复');
  assert.equal(run.body, 'fixed shape');
  assert.equal(run.createdByCallId, 'second');
  assert.equal(run.state, 'booked');
  ledger.apply([dispatch('third', 'b', 'r', 'i', 'again')]);
  assert.equal(ledger.snapshot().counters.duplicates, 1, '已占用的命名空间再派发计为重复');
  assert.equal(ledger.snapshot().runs[ns]!.body, 'fixed shape');
});

test('hidden/report-transitions-and-history', () => {
  const ledger = new DispatchLedger([dispatch('a'), result('a', 'succeeded')]);
  for (const [status, state, release] of [['blocked', 'blocked', undefined], ['hand_back', 'released', 'hand_back'], ['mystery', 'blocked', undefined], ['ready', 'completed', undefined], ['failed', 'released', 'failed']] as const) {
    ledger.apply([report(status)]);
    const run = ledger.snapshot().runs[ns]!;
    assert.equal(run.state, state, status);
    assert.equal(run.release, release, status);
    assert.equal(run.report?.status, status);
  }
  const history = ledger.snapshot().runs[ns]!.releasedHistory;
  assert.deepEqual(history.map(entry => [entry.state, entry.release]), [['blocked', undefined], ['completed', undefined]]);
  ledger.apply([result('a', 'tool_error'), dispatch('late')]);
  assert.equal(ledger.snapshot().runs[ns]!.state, 'released', '报告之后的尝试不改变报告给出的状态');
  ledger.apply([report('ready', 'nobody', 'r', 'i')]);
  assert.equal(ledger.snapshot().counters.orphanReports, 1);
});

test('hidden/display-caps-keep-complete-totals', () => {
  const events: LedgerEvent[] = [];
  for (let index = 0; index < 12; index++) { events.push(dispatch('d' + index)); events.push(result('d' + index, index % 2 === 0 ? 'guard_denied' : 'succeeded')); }
  for (let index = 0; index < 6; index++) events.push(report(index % 2 === 0 ? 'blocked' : 'hand_back'));
  const run = foldLedger(events).runs[ns]!;
  assert.equal(run.attempts.length, 8);
  assert.deepEqual(run.attempts.map(item => item.callId), ['d4', 'd5', 'd6', 'd7', 'd8', 'd9', 'd10', 'd11']);
  assert.deepEqual(plain(run.totals), { total: 12, succeeded: 6, unknown: 0, toolError: 0, guardDenied: 6 });
  assert.equal(run.releasedHistory.length, 3);
  const more = new DispatchLedger(events);
  for (let index = 0; index < 4; index++) more.apply([report('blocked'), report('dropped')]);
  assert.equal(more.snapshot().runs[ns]!.releasedHistory.length, 4);
  assert.ok(more.snapshot().runs[ns]!.releasedHistory.every(entry => entry.state === 'blocked'));
});

test('hidden/pending-table-evicts-oldest-and-stays-unknown', () => {
  const events: LedgerEvent[] = [];
  for (let index = 0; index < 515; index++) events.push(dispatch('p' + index, 'brief-' + index));
  const ledger = new DispatchLedger(events);
  const snapshot = ledger.snapshot();
  assert.equal(Object.keys(snapshot.pending).length, 512);
  assert.equal(snapshot.counters.evictedPending, 3);
  for (const callId of ['p0', 'p1', 'p2']) assert.equal(snapshot.pending[callId], undefined);
  assert.ok(snapshot.pending.p3 !== undefined && snapshot.pending.p514 !== undefined);
  ledger.apply([result('p0', 'tool_error'), result('p3', 'tool_error')]);
  const after = ledger.snapshot();
  assert.equal(after.runs[namespaceKey('brief-0', 'r', 'i')]!.state, 'booked', '结局丢失的尝试保持未结算，不被迟到结果释放');
  assert.equal(after.runs[namespaceKey('brief-0', 'r', 'i')]!.totals.unknown, 1);
  assert.equal(after.runs[namespaceKey('brief-3', 'r', 'i')]!.state, 'released');
});

test('hidden/seeded-stream-matches-independent-fold', () => {
  for (const seed of [3, 17, 2026, 99991]) {
    const events = seededEvents(seed, 700);
    const expected = oracleFold(events);
    assert.deepEqual(plain(foldLedger(events)), expected, 'seed ' + seed);
    const next = random(seed + 1);
    const ledger = new DispatchLedger();
    let cursor = 0;
    while (cursor < events.length) {
      const size = 1 + next(40);
      const start = Math.max(0, cursor - next(5));
      ledger.apply(events.slice(start, cursor + size));
      cursor += size;
    }
    assert.deepEqual(plain(ledger.snapshot()), expected, 'chunked seed ' + seed);
  }
});

test('hidden/invalid-batch-is-atomic', () => {
  const ledger = new DispatchLedger([dispatch('ok')]);
  const before = plain(ledger.snapshot());
  const bad: unknown[] = [
    { type: 'dispatch', seq: 1.5, at: 1, callId: 'x', brief: 'b', run: 'r', idem: 'i', body: '' },
    { type: 'dispatch', seq: 999, at: 1, callId: '', brief: 'b', run: 'r', idem: 'i', body: '' },
    { type: 'result', seq: 999, at: 1, callId: 'ok', outcome: 'unknown' },
    { type: 'report', seq: 999, at: Number.NaN, brief: 'b', run: 'r', idem: 'i', status: 'ready' },
    { type: 'noise', seq: 999, at: 1 },
  ];
  for (const event of bad) {
    assert.throws(() => ledger.apply([dispatch('valid-before'), event as LedgerEvent]), TypeError);
    assert.deepEqual(plain(ledger.snapshot()), before, '失败的批次不得留下任何部分修改');
  }
});

test('hidden/snapshot-is-frozen-and-isolated', () => {
  const ledger = new DispatchLedger([dispatch('a'), result('a', 'succeeded')]);
  const first = ledger.snapshot();
  assert.ok(Object.isFrozen(first) && Object.isFrozen(first.runs) && Object.isFrozen(first.runs[ns]) && Object.isFrozen(first.runs[ns]!.attempts));
  const copy = plain(first);
  ledger.apply([dispatch('b'), report('ready')]);
  assert.deepEqual(plain(first), copy, '旧快照不随后续折叠变化');
  assert.throws(() => { (first.runs[ns]!.attempts as unknown as unknown[]).push({}); });
});

function fullSnapshot(runs: number, briefs: number, extra: () => LedgerEvent[] = () => []): LedgerSnapshot {
  const events: LedgerEvent[] = [];
  for (let index = 0; index < runs; index++) {
    events.push(dispatch('cap-' + index, 'cap-brief-' + (index % briefs), 'run-' + index));
    events.push(result('cap-' + index, 'succeeded'));
    events.push(report('ready', 'cap-brief-' + (index % briefs), 'run-' + index));
  }
  return foldLedger([...events, ...extra()]);
}

test('hidden/guard-capacity-excludes-own-call', () => {
  const ask = (maxRuns: number, maxBriefs: number, runs: number, briefs: number, callId: string, brief: string, run: string) =>
    new DispatchGuard({ maxRuns, maxBriefs, now: () => 0 }).check(fullSnapshot(runs, briefs, () => [dispatch(callId, brief, run)]), { issuer: 'p', callId, brief, run, idem: 'i' });
  assert.deepEqual(ask(5, 3, 4, 3, 'own', 'cap-brief-0', 'new-run'), { allow: true }, '恰好第 5 条运行应放行');
  assert.deepEqual(ask(9, 3, 4, 2, 'own-2', 'brief-extra', 'x'), { allow: true }, '恰好第 3 个工作项应放行');
  assert.deepEqual(ask(5, 3, 5, 3, 'over', 'cap-brief-1', 'over-run'), { allow: false, code: 'LEDGER_FULL' });
  assert.deepEqual(ask(99, 3, 6, 3, 'nb', 'brand-new', 'x'), { allow: false, code: 'LEDGER_FULL' });
  assert.deepEqual(ask(99, 3, 6, 3, 'sb', 'cap-brief-2', 'y'), { allow: true }, '同一工作项再开运行不占新的工作项名额');
});

test('hidden/guard-reservations-per-issuer-ttl-and-idempotent', () => {
  let now = 1000;
  const guard = new DispatchGuard({ reservationTtlMs: 500, now: () => now });
  const empty = foldLedger([]);
  const request = { issuer: 'parent-a', callId: 'call-1', brief: 'b', run: 'r', idem: 'i' };
  assert.deepEqual(guard.check(empty, request), { allow: true });
  assert.deepEqual(guard.check(empty, request), { allow: true }, '同一调用重复检查是幂等的');
  assert.deepEqual(guard.check(empty, { ...request, callId: 'call-2' }), { allow: false, code: 'RESERVED' });
  assert.deepEqual(guard.check(empty, { ...request, issuer: 'parent-b', callId: 'call-3' }), { allow: true }, '不同签发方的预约互不影响');
  assert.equal(guard.reservations(), 2);
  now += 499;
  assert.deepEqual(guard.check(empty, { ...request, callId: 'call-2' }), { allow: false, code: 'RESERVED' });
  now += 1;
  assert.deepEqual(guard.check(empty, { ...request, callId: 'call-2' }), { allow: true }, '过期预约不再阻挡');
  const small = new DispatchGuard({ maxReservations: 2, now: () => 0 });
  for (const run of ['r1', 'r2', 'r3']) assert.deepEqual(small.check(empty, { issuer: 'p', callId: 'c-' + run, brief: 'b-' + run, run, idem: 'i' }), { allow: true });
  assert.equal(small.reservations(), 2);
  assert.deepEqual(small.check(empty, { issuer: 'p', callId: 'other', brief: 'b-r1', run: 'r1', idem: 'i' }), { allow: true }, '表满时淘汰最早的预约');
  assert.deepEqual(small.check(empty, { issuer: 'p', callId: 'other', brief: 'b-r3', run: 'r3', idem: 'i' }), { allow: false, code: 'RESERVED' });
});

test('hidden/guard-brief-busy-and-denied-retry-allowed', () => {
  const guard = new DispatchGuard({ now: () => 0 });
  const busy = foldLedger([dispatch('x1', 'shared', 'one'), result('x1', 'succeeded'), dispatch('x2', 'shared', 'two')]);
  assert.deepEqual(guard.check(busy, { issuer: 'p', callId: 'x2', brief: 'shared', run: 'two', idem: 'i' }), { allow: false, code: 'BRIEF_BUSY' });
  const done = foldLedger([dispatch('y1', 'shared', 'one'), result('y1', 'succeeded'), report('ready', 'shared', 'one'), dispatch('y2', 'shared', 'two')]);
  assert.deepEqual(guard.check(done, { issuer: 'p', callId: 'y2', brief: 'shared', run: 'two', idem: 'i' }), { allow: true });
  const denied = foldLedger([dispatch('z1'), result('z1', 'guard_denied'), dispatch('z2')]);
  assert.deepEqual(guard.check(denied, { issuer: 'p', callId: 'z2', brief: 'b', run: 'r', idem: 'i' }), { allow: true }, '被拒运行的修正重试应放行');
  const duplicate = foldLedger([dispatch('w1'), result('w1', 'succeeded'), dispatch('w2')]);
  assert.deepEqual(new DispatchGuard({ now: () => 0 }).check(duplicate, { issuer: 'p', callId: 'w2', brief: 'b', run: 'r', idem: 'i' }), { allow: false, code: 'MANDATE_DUPLICATE' });
});

test('hidden/brief-states-and-latest-run', () => {
  const snapshot = foldLedger([
    dispatch('k1', 'k', 'one'), result('k1', 'succeeded'), report('ready', 'k', 'one'),
    dispatch('k2', 'k', 'two'), result('k2', 'tool_error'),
    dispatch('m1', 'm', 'one'), result('m1', 'guard_denied'),
    dispatch('n1', 'n', 'one'), dispatch('n2', 'n', 'two'),
  ]);
  assert.deepEqual(plain(snapshot.briefs.k), { brief: 'k', state: 'closed', latestRun: namespaceKey('k', 'two', 'i'), runs: 2 });
  assert.deepEqual(plain(snapshot.briefs.m), { brief: 'm', state: 'free', latestRun: namespaceKey('m', 'one', 'i'), runs: 1 });
  assert.equal(snapshot.briefs.n!.state, 'occupied');
  assert.equal(snapshot.counters.briefBusy, 1);
});

function timed(runs: number): number {
  const events: LedgerEvent[] = [];
  for (let index = 0; index < runs; index++) {
    events.push({ type: 'dispatch', seq: index * 2 + 1, at: index, callId: 'perf-' + index, brief: 'perf-brief-' + index, run: 'r', idem: 'i', body: '' });
    events.push({ type: 'result', seq: index * 2 + 2, at: index, callId: 'perf-' + index, outcome: 'succeeded' });
  }
  let best = Number.POSITIVE_INFINITY;
  for (let round = 0; round < 5; round++) {
    const started = process.hrtime.bigint();
    const ledger = new DispatchLedger();
    for (let index = 0; index < events.length; index += 100) ledger.apply(events.slice(index, index + 100));
    ledger.snapshot();
    best = Math.min(best, Number(process.hrtime.bigint() - started) / 1e6);
  }
  return best;
}

test('hidden/fold-scales-linearly', () => {
  timed(500);
  const small = timed(1000);
  const large = timed(4000);
  assert.ok(large / Math.max(small, 0.5) < 8, '事件量扩大 4 倍时耗时增长 ' + (large / small).toFixed(1) + ' 倍（' + small.toFixed(1) + 'ms → ' + large.toFixed(1) + 'ms）');
});
