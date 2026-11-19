import test from 'node:test';
import assert from 'node:assert/strict';
import { DispatchLedger, foldLedger } from '../starter/src/ledger.ts';
import { DispatchGuard } from '../starter/src/guard.ts';
import { namespaceKey, type LedgerEvent } from '../starter/src/events.ts';

const ns = namespaceKey('brief', 'run', 'idem');
const dispatch = (seq: number, callId: string): LedgerEvent => ({ type: 'dispatch', seq, at: seq, callId, brief: 'brief', run: 'run', idem: 'idem', body: 'task body' });

test('public/dispatch-success-report-ready', () => {
  const snapshot = foldLedger([
    dispatch(1, 'call-1'),
    { type: 'result', seq: 2, at: 2, callId: 'call-1', outcome: 'succeeded' },
    { type: 'report', seq: 3, at: 3, brief: 'brief', run: 'run', idem: 'idem', status: 'ready' },
  ]);
  const run = snapshot.runs[ns]!;
  assert.equal(run.state, 'completed');
  assert.equal(run.createdByCallId, 'call-1');
  assert.deepEqual({ ...run.totals }, { total: 1, succeeded: 1, unknown: 0, toolError: 0, guardDenied: 0 });
  assert.equal(snapshot.briefs.brief!.state, 'closed');
  assert.deepEqual({ ...snapshot.pending }, {});
});

test('public/tool-error-releases-run', () => {
  const run = foldLedger([dispatch(1, 'call-1'), { type: 'result', seq: 2, at: 2, callId: 'call-1', outcome: 'tool_error' }]).runs[ns]!;
  assert.equal(run.state, 'released');
  assert.equal(run.release, 'dispatch_failed');
});

test('public/guard-rejects-duplicate-namespace', () => {
  const snapshot = foldLedger([dispatch(1, 'call-1'), { type: 'result', seq: 2, at: 2, callId: 'call-1', outcome: 'succeeded' }, dispatch(3, 'call-2')]);
  const guard = new DispatchGuard({ now: () => 0 });
  assert.deepEqual(guard.check(snapshot, { issuer: 'parent', callId: 'call-2', brief: 'brief', run: 'run', idem: 'idem' }), { allow: false, code: 'MANDATE_DUPLICATE' });
});

test('public/incremental-matches-full-fold', () => {
  const events: LedgerEvent[] = [
    dispatch(1, 'call-1'),
    { type: 'result', seq: 2, at: 2, callId: 'call-1', outcome: 'guard_denied' },
    dispatch(4, 'call-2'),
    { type: 'result', seq: 5, at: 5, callId: 'call-2', outcome: 'succeeded' },
  ];
  const ledger = new DispatchLedger();
  ledger.apply(events.slice(0, 3));
  ledger.apply(events.slice(1));
  assert.deepEqual(JSON.parse(JSON.stringify(ledger.snapshot())), JSON.parse(JSON.stringify(foldLedger(events))));
});
