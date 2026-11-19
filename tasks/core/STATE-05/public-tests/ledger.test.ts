import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunLedger } from '../starter/src/run-ledger.ts';

async function temporary(work: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'fsa-run-ledger-public-'));
  try { await work(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

test('public/append-flush-and-read-back', () => temporary(async root => {
  const ledger = new RunLedger(root);
  ledger.createRun('run-1');
  await ledger.append('run-1', 'created', { prompt: 'hello' });
  await ledger.append('run-1', 'delta', 'a', { debounced: true });
  await ledger.append('run-1', 'delta', 'b', { debounced: true });
  await ledger.flush();
  const reopened = new RunLedger(root);
  assert.deepEqual((await reopened.events('run-1')).map(event => [event.sequence, event.type, event.payload]), [[1, 'created', { prompt: 'hello' }], [2, 'delta', 'a'], [3, 'delta', 'b']]);
}));

test('public/terminal-status-persists-immediately', () => temporary(async root => {
  const ledger = new RunLedger(root);
  ledger.createRun('run-1');
  await ledger.append('run-1', 'delta', 'x', { debounced: true });
  await ledger.append('run-1', 'finished', null, { status: 'done' });
  const reopened = new RunLedger(root);
  assert.deepEqual({ ...reopened.state('run-1') }, { runId: 'run-1', status: 'done', stableSequence: 2 });
}));

test('public/sequence-is-monotonic-per-run', () => temporary(async root => {
  const ledger = new RunLedger(root);
  ledger.createRun('a');
  ledger.createRun('b');
  const seen = await Promise.all([ledger.append('a', 't', 1), ledger.append('b', 't', 1), ledger.append('a', 't', 2), ledger.append('a', 't', 3)]);
  assert.deepEqual(seen, [1, 1, 2, 3]);
}));
