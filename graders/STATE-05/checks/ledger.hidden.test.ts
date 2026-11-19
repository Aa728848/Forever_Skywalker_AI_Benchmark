import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunLedger } from '../starter/src/run-ledger.ts';
import { EVENTS_FILE, STATE_FILE, runDirectoryName, type RunEvent } from '../starter/src/types.ts';

async function temporary(work: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'fsa-run-ledger-'));
  try { await work(root); } finally { rmSync(root, { recursive: true, force: true }); }
}
const diskEvents = (root: string, runId: string): RunEvent[] =>
  readFileSync(join(root, runDirectoryName(runId), EVENTS_FILE), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
const sequences = (events: readonly RunEvent[]) => events.map(event => event.sequence);

function crashAt(root: string, point: string): number | null {
  const moduleUrl = new URL('../starter/src/run-ledger.ts', import.meta.url).href;
  const script = [
    'const { RunLedger } = await import(' + JSON.stringify(moduleUrl) + ');',
    'let armed = false;',
    'const ledger = new RunLedger(' + JSON.stringify(root) + ', { onCheckpoint(point) { if (armed && point === ' + JSON.stringify(point) + ') process.exit(37); } });',
    "ledger.createRun('crash/run');",
    "await ledger.append('crash/run', 'a', { n: 1 });",
    "await ledger.append('crash/run', 'b', { n: 2 });",
    'armed = true;',
    "void ledger.append('crash/run', 'c', { n: 3 }, { debounced: true });",
    "await ledger.append('crash/run', 'd', { n: 4 });",
    'process.exit(0);',
  ].join('\n');
  return spawnSync(process.execPath, ['--input-type=module', '-e', script], { stdio: 'pipe', timeout: 20_000, windowsHide: true }).status;
}

test('hidden/recovery-after-exit-at-each-checkpoint', () => temporary(async root => {
  for (const point of ['events-written', 'state-written']) {
    const dir = join(root, point);
    assert.equal(crashAt(dir, point), 37, point);
    const ledger = new RunLedger(dir);
    assert.deepEqual(sequences(await ledger.events('crash/run')), [1, 2, 3, 4], point + '：已落盘的事件全部恢复');
    assert.deepEqual((await ledger.events('crash/run')).map(event => event.payload), [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }]);
    assert.equal(ledger.state('crash/run').stableSequence, 4);
    assert.equal(ledger.state('crash/run').status, 'running');
    assert.equal(await ledger.append('crash/run', 'e', {}), 5, point + '：恢复后的序号接在磁盘上已有事件之后');
  }
}));

test('hidden/sequences-never-reused-after-restart', () => temporary(async root => {
  const first = new RunLedger(root);
  first.createRun('r');
  for (let i = 0; i < 3; i++) await first.append('r', 'step', i);
  void first.append('r', 'late', 'debounced-one', { debounced: true });
  await first.append('r', 'flush', null);
  const runDir = join(root, runDirectoryName('r'));
  const stale = JSON.parse(readFileSync(join(runDir, STATE_FILE), 'utf8'));
  // 模拟“事件已落盘、状态文件停在旧批次”的现场。
  writeFileSync(join(runDir, STATE_FILE), JSON.stringify({ ...stale, stableSequence: 2 }));
  const second = new RunLedger(root);
  assert.equal(await second.append('r', 'after', {}), 6);
  const all = sequences(diskEvents(root, 'r'));
  assert.deepEqual(all, [1, 2, 3, 4, 5, 6]);
  assert.equal(new Set(all).size, all.length, '序号在磁盘上不得重复');
}));

test('hidden/torn-trailing-line-is-repaired', () => temporary(async root => {
  const first = new RunLedger(root);
  first.createRun('torn');
  await first.append('torn', 'a', 1);
  await first.append('torn', 'b', 2);
  appendFileSync(join(root, runDirectoryName('torn'), EVENTS_FILE), '{"runId":"torn","sequence":3,"ty');
  const second = new RunLedger(root);
  assert.deepEqual(sequences(await second.events('torn')), [1, 2], '不完整的末尾行不是已落盘的事件');
  assert.equal(await second.append('torn', 'c', 3), 3);
  const third = new RunLedger(root);
  assert.deepEqual((await third.events('torn')).map(event => [event.sequence, event.type, event.payload]), [[1, 'a', 1], [2, 'b', 2], [3, 'c', 3]], '修复后的追加不能与残缺内容拼在同一行');
}));

test('hidden/invalid-arguments-rejected', () => temporary(async root => {
  const ledger = new RunLedger(root);
  assert.throws(() => ledger.createRun(''), TypeError);
  ledger.createRun('x');
  assert.throws(() => ledger.createRun('x'), /already exists/);
  await assert.rejects(ledger.append('missing', 't', 1), /unknown run/);
  await assert.rejects(ledger.append('x', '', 1), TypeError);
  await assert.rejects(ledger.append('x', 't', 1, { status: 'running' as never }), TypeError);
  await ledger.append('x', 'end', null, { status: 'done' });
  await assert.rejects(ledger.append('x', 'after', null), /terminal/);
  assert.throws(() => new RunLedger(join(root, 'other'), { retainTerminal: -1 }), RangeError);
  assert.deepEqual(sequences(await ledger.events('x')), [1], '被拒绝的追加不消耗序号');
}));

test('hidden/state-never-ahead-of-events', () => temporary(async root => {
  const violations: string[] = [];
  const ledger = new RunLedger(root, { onCheckpoint(point, runId) {
    const dir = join(root, runDirectoryName(runId));
    let stable = 0;
    try { stable = JSON.parse(readFileSync(join(dir, STATE_FILE), 'utf8')).stableSequence; } catch { stable = 0; }
    let top = 0;
    try { top = Math.max(0, ...diskEvents(root, runId).map(event => event.sequence)); } catch { top = 0; }
    if (stable > top) violations.push(point + ': state ' + stable + ' > events ' + top);
  } });
  ledger.createRun('s');
  for (let i = 0; i < 5; i++) await ledger.append('s', 'step', i);
  for (let i = 0; i < 5; i++) void ledger.append('s', 'burst', i, { debounced: true });
  await ledger.append('s', 'end', null, { status: 'failed' });
  assert.deepEqual(violations, []);
  assert.deepEqual(JSON.parse(readFileSync(join(root, runDirectoryName('s'), STATE_FILE), 'utf8')), { runId: 's', status: 'failed', stableSequence: 11 });
}));

test('hidden/evicted-run-reads-back-complete-history', () => temporary(async root => {
  const ledger = new RunLedger(root, { retainTerminal: 1 });
  for (const id of ['a', 'b', 'c']) ledger.createRun(id);
  await ledger.append('a', 'start', 0);
  for (let i = 1; i <= 3; i++) void ledger.append('a', 'chunk', i, { debounced: true });
  const ending = ledger.append('a', 'end', null, { status: 'done' });
  void ledger.append('b', 'end', null, { status: 'done' });
  void ledger.append('c', 'end', null, { status: 'cancelled' });
  const history = await ledger.events('a');
  assert.deepEqual(sequences(history), [1, 2, 3, 4, 5], '被淘汰的运行回读时必须包含尚在写入队列中的批次');
  assert.equal(history.at(-1)!.status, 'done');
  await ending;
  await ledger.flush();
  assert.deepEqual(sequences(await ledger.events('b')), [1]);
  const reopened = new RunLedger(root, { retainTerminal: 1 });
  assert.deepEqual(sequences(await reopened.events('a')), [1, 2, 3, 4, 5]);
  assert.equal(reopened.state('c').status, 'cancelled');
}));

test('hidden/multiple-runs-are-isolated', () => temporary(async root => {
  const ledger = new RunLedger(root);
  const ids = ['alpha', 'beta/with slash', '中文 运行'];
  for (const id of ids) ledger.createRun(id);
  await Promise.all(ids.flatMap((id, index) => Array.from({ length: 4 + index }, (_, step) => ledger.append(id, 'step', { id, step }))));
  for (const [index, id] of ids.entries()) {
    const events = await ledger.events(id);
    assert.deepEqual(sequences(events), Array.from({ length: 4 + index }, (_, step) => step + 1));
    assert.ok(events.every(event => event.runId === id));
    assert.deepEqual(sequences(diskEvents(root, id)), sequences(events), '同一运行的批次按序号顺序落盘');
  }
  const reopened = new RunLedger(root);
  for (const id of ids) assert.equal(reopened.state(id).stableSequence, (await reopened.events(id)).length);
}));

test('hidden/debounced-burst-is-one-write', () => temporary(async root => {
  const ledger = new RunLedger(root);
  ledger.createRun('burst');
  await ledger.append('burst', 'start', null);
  const before = ledger.stats().writes;
  const sequencesSeen: number[] = [];
  for (let i = 0; i < 100; i++) sequencesSeen.push(await ledger.append('burst', 'delta', i, { debounced: true }));
  assert.deepEqual(sequencesSeen, Array.from({ length: 100 }, (_, i) => i + 2));
  assert.equal(ledger.stats().writes, before, '防抖追加在刷新前不写盘');
  await ledger.flush('burst');
  assert.equal(ledger.stats().writes, before + 1, '一次刷新把整批写成一次');
  for (let i = 0; i < 10; i++) void ledger.append('burst', 'delta', i, { debounced: true });
  await ledger.append('burst', 'end', null, { status: 'done' });
  assert.equal(ledger.stats().writes, before + 2, '终态追加连同之前缓冲的事件一次写入');
  assert.equal(diskEvents(root, 'burst').length, 112);
}));

test('hidden/memory-keeps-bounded-terminal-runs', () => temporary(async root => {
  const ledger = new RunLedger(root, { retainTerminal: 3 });
  for (let i = 0; i < 10; i++) {
    ledger.createRun('run-' + i);
    await ledger.append('run-' + i, 'step', i);
    await ledger.append('run-' + i, 'end', null, { status: 'done' });
  }
  ledger.createRun('active');
  await ledger.append('active', 'step', null);
  assert.equal(ledger.stats().memoryRuns, 4, '内存中只保留最近 3 个终态运行与所有进行中的运行');
  for (let i = 0; i < 10; i++) assert.deepEqual(sequences(await ledger.events('run-' + i)), [1, 2]);
  const reopened = new RunLedger(root, { retainTerminal: 3 });
  assert.ok(reopened.stats().memoryRuns <= 4);
}));
