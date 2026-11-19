import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { DurableConflictError, DurableCoordinator } from '../starter/src/durable-coordinator.ts';

function temporary(work: (directory: string) => Promise<void>) { const directory = mkdtempSync(join(tmpdir(), 'fsa-durable-state-')); return work(directory).finally(() => rmSync(directory, { recursive: true, force: true })); }
function bytes(directory: string): number { let total = 0; for (const entry of readdirSync(directory, { withFileTypes: true })) { const path = join(directory, entry.name); total += entry.isDirectory() ? bytes(path) : statSync(path).size; } return total; }

test('hidden/concurrent-commits-keep-every-transaction', () => temporary(async directory => {
  const state = new DurableCoordinator(directory);
  const keys = Array.from({ length: 12 }, (_, index) => 'k' + index);
  const views = await Promise.all(keys.map((key, index) => state.commit(key, 'v' + index)));
  assert.deepEqual(views.map(view => view.revision), keys.map((_, index) => index + 1), '并发提交必须按调用顺序依次生效');
  const expected = { revision: 12, values: keys.map((_, index) => 'v' + index) };
  assert.deepEqual(state.snapshot(), { service: expected, cache: expected, ui: expected });
  const outcomes = await Promise.allSettled([state.commit('same', 'x'), state.commit('same', 'x'), state.commit('same', 'y')]);
  assert.equal(outcomes[0]!.status, 'fulfilled');
  assert.equal(outcomes[1]!.status, 'fulfilled');
  assert.ok(outcomes[2]!.status === 'rejected' && outcomes[2]!.reason instanceof DurableConflictError, '并发的同键不同值必须冲突');
  assert.equal(state.snapshot().service.revision, 13);
  const reopened = new DurableCoordinator(directory);
  assert.deepEqual(reopened.snapshot().service, { revision: 13, values: [...expected.values, 'x'] });
}));

test('hidden/arbitrary-keys-and-values-survive-restart', () => temporary(async directory => {
  const pairs: [string, string][] = [['a', 'line\nbreak'], ['a\tb', 'tab\tvalue'], ['a\n', '{"json":"value"}'], ['quote"\\', '值\u2028分隔'], ['emoji😀', 'a\tb\nc']];
  const moduleUrl = new URL('../starter/src/durable-coordinator.ts', import.meta.url).href;
  const script = 'const {DurableCoordinator}=await import(' + JSON.stringify(moduleUrl) + ');const state=new DurableCoordinator(' + JSON.stringify(directory) + ');for(const [key,value] of ' + JSON.stringify(pairs) + ')await state.commit(key,value);';
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 10000, windowsHide: true });
  assert.equal(child.status, 0, child.stderr);
  const state = new DurableCoordinator(directory);
  const expected = { revision: pairs.length, values: pairs.map(pair => pair[1]) };
  assert.deepEqual(state.snapshot(), { service: expected, cache: expected, ui: expected });
  for (const [key, value] of pairs) assert.deepEqual(await state.commit(key, value), expected, '重启后同键同值重试不能新增事务：' + JSON.stringify(key));
  for (const [key] of pairs) await assert.rejects(state.commit(key, 'other'), DurableConflictError, '重启后同键不同值必须冲突：' + JSON.stringify(key));
  assert.deepEqual(state.snapshot().service, expected);
}));

test('hidden/retries-and-notifications-do-not-grow-storage', () => temporary(async directory => {
  const state = new DurableCoordinator(directory);
  await state.commit('a', 'one'); await state.commit('b', 'two'); await state.commit('c', 'three');
  const before = bytes(directory);
  for (let round = 0; round < 200; round++) {
    const current = round % 2 === 0 ? state : new DurableCoordinator(directory);
    await current.commit('b', 'two');
    current.notify(round % 4);
    current.notify(3);
  }
  const after = bytes(directory);
  assert.ok(after <= before + 256, '幂等重试与重复通知不得让存储持续增长：' + before + ' -> ' + after);
  assert.deepEqual(new DurableCoordinator(directory).snapshot().ui, { revision: 3, values: ['one', 'two', 'three'] });
}));
