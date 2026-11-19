import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkspaceIndex } from '../starter/src/workspace-index.ts';
import { barrier, MemoryCache, MemoryFs, parse, tick } from './harness.ts';

function setup(files: Record<string, string> = {}) {
  const fs = new MemoryFs();
  for (const [path, text] of Object.entries(files)) fs.write(path, text);
  const cache = new MemoryCache();
  let now = 1_000_000;
  const index = new WorkspaceIndex({ fs, cache, parse, now: () => now });
  return { fs, cache, index, setNow: (value: number) => { now = value; } };
}

test('hidden/concurrent-ensure-ready-builds-once', async () => {
  const { fs, index } = setup({ 'a.cw': 'def alpha', 'b.cw': 'def beta' });
  await Promise.all([index.ensureReady(), index.ensureReady(), index.ensureReady()]);
  await index.ensureReady();
  assert.equal(fs.calls.list, 1);
  assert.equal(index.stats().parses, 2);
  assert.deepEqual([...index.query('alpha')], ['a.cw']);
});

test('hidden/build-failure-propagates-and-retries', async () => {
  const { fs, index } = setup({ 'a.cw': 'def alpha' });
  fs.failList = 1;
  const results = await Promise.allSettled([index.ensureReady(), index.ensureReady()]);
  assert.ok(results.every(result => result.status === 'rejected' && /list failed/.test(String(result.reason))));
  assert.equal(fs.calls.list, 1, '并发调用共享同一次失败的构建');
  assert.equal(index.stats().ready, false);
  await index.ensureReady();
  assert.equal(fs.calls.list, 2, '失败后再次调用重新构建');
  assert.deepEqual([...index.query('alpha')], ['a.cw']);
});

test('hidden/notifications-during-build-are-not-lost', async () => {
  const { fs, index } = setup({ 'a.cw': 'def alpha', 'b.cw': 'def beta' });
  const gate = barrier();
  fs.gate = async (op, path) => { if (op === 'read' && path === 'b.cw') { gate.reached(); await gate.opened; } };
  const building = index.ensureReady();
  await gate.arrived;
  fs.write('a.cw', 'def alpha2');
  index.notify('a.cw');
  fs.write('c.cw', 'def gamma');
  index.notify('c.cw');
  gate.release();
  fs.gate = undefined;
  await building;
  await index.flush();
  assert.deepEqual([...index.query('alpha')], [], '构建期间改写的文件不能停留在旧内容');
  assert.deepEqual([...index.query('alpha2')], ['a.cw']);
  assert.deepEqual([...index.query('gamma')], ['c.cw']);
  assert.equal(index.stats().pending, 0);
});

test('hidden/query-sees-only-published-index', async () => {
  const { fs, index } = setup({ 'a.cw': 'def shared', 'b.cw': 'def shared', 'c.cw': 'def shared' });
  await index.ensureReady();
  fs.write('a.cw', 'def other');
  fs.write('b.cw', 'def other');
  index.notify('a.cw'); index.notify('b.cw');
  const gate = barrier();
  fs.gate = async (op, path) => { if (op === 'read' && path === 'b.cw') { gate.reached(); await gate.opened; } };
  const flushing = index.flush();
  await gate.arrived;
  assert.deepEqual([...index.query('shared')], ['a.cw', 'b.cw', 'c.cw'], '刷新完成前只能看到上一次发布的完整结果');
  assert.deepEqual([...index.query('other')], []);
  gate.release();
  await flushing;
  assert.deepEqual([...index.query('shared')], ['c.cw']);
  assert.deepEqual([...index.query('other')], ['a.cw', 'b.cw']);

  const cold = setup({ 'x.cw': 'def x', 'y.cw': 'def y' });
  const coldGate = barrier();
  cold.fs.gate = async (op, path) => { if (op === 'read' && path === 'y.cw') { coldGate.reached(); await coldGate.opened; } };
  const building = cold.index.ensureReady();
  await coldGate.arrived;
  assert.deepEqual([...cold.index.query('x')], [], '首次构建完成前查询为空');
  coldGate.release();
  await building;
  assert.deepEqual([...cold.index.query('x')], ['x.cw']);
});

test('hidden/warm-start-skips-unchanged-files', async () => {
  const { fs, cache, index, setNow } = setup({});
  for (let i = 0; i < 50; i++) fs.write('f' + i + '.cw', 'def s' + i);
  setNow(fs.clock + 60_000);
  await index.ensureReady();
  assert.equal(index.stats().parses, 50);
  fs.write('f7.cw', 'def s7\ndef extra');
  fs.remove('f9.cw');
  fs.write('new.cw', 'def fresh');
  const readsBefore = fs.calls.read;
  const warm = new WorkspaceIndex({ fs, cache, parse, now: () => fs.clock + 60_000 });
  await warm.ensureReady();
  assert.equal(warm.stats().parses, 2, '只解析变化与新增的文件');
  assert.equal(fs.calls.read - readsBefore, 2, '可信的未变文件不读取内容');
  assert.deepEqual([...warm.query('extra')], ['f7.cw']);
  assert.deepEqual([...warm.query('s9')], []);
  assert.equal(warm.stats().files, 50);
});

test('hidden/racily-clean-entries-are-verified', async () => {
  const fs = new MemoryFs();
  fs.write('racy.cw', 'def aaaa', 10_000);
  fs.write('same.cw', 'def same', 10_000);
  fs.write('old.cw', 'def old', 1_000);
  const cache = new MemoryCache();
  const first = new WorkspaceIndex({ fs, cache, parse, now: () => 10_400, mtimeResolutionMs: 1000 });
  await first.ensureReady();
  assert.equal(cache.saved?.savedAt, 10_400);
  fs.files.set('racy.cw', { text: 'def bbbb', mtimeMs: 10_000 });
  const readsBefore = fs.reads.length;
  const second = new WorkspaceIndex({ fs, cache, parse, now: () => 20_000, mtimeResolutionMs: 1000 });
  await second.ensureReady();
  assert.deepEqual([...second.query('bbbb')], ['racy.cw'], '同一时间粒度内被改写、大小与时间都相同的文件必须按内容复核');
  assert.deepEqual([...second.query('aaaa')], []);
  assert.deepEqual(fs.reads.slice(readsBefore).sort(), ['racy.cw', 'same.cw'], '只有落在粒度窗口内的条目需要读内容');
  assert.equal(second.stats().parses, 1, '内容未变的条目复核后不重新解析');
});

test('hidden/coalesced-notifications-parse-each-path-once', async () => {
  const { fs, index } = setup({ 'a.cw': 'def alpha', 'b.cw': 'def beta' });
  await index.ensureReady();
  const parsesBefore = index.stats().parses;
  fs.write('a.cw', 'def alpha2');
  for (let i = 0; i < 5; i++) index.notify('a.cw');
  index.notify('b.cw');
  assert.equal(index.stats().pending, 2);
  await index.flush();
  assert.equal(index.stats().parses - parsesBefore, 1, '同一路径的多次通知合并处理；内容未变的文件不重新解析');
  assert.deepEqual([...index.query('alpha2')], ['a.cw']);
  await index.flush();
  assert.equal(index.stats().parses - parsesBefore, 1);
});

test('hidden/deletes-and-recreations', async () => {
  const { fs, index } = setup({ 'a.cw': 'def alpha', 'b.cw': 'def alpha\ndef beta' });
  await index.ensureReady();
  fs.remove('a.cw');
  index.notify('a.cw');
  await index.flush();
  assert.deepEqual([...index.query('alpha')], ['b.cw']);
  assert.equal(index.stats().files, 1);
  fs.write('a.cw', 'def alpha');
  index.notify('a.cw');
  index.notify('never-existed.cw');
  await index.flush();
  assert.deepEqual([...index.query('alpha')], ['a.cw', 'b.cw']);
  assert.equal(index.stats().files, 2);
});

function rng(seed: number) { let state = seed >>> 0; return (limit: number) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return state % limit; }; }

test('hidden/seeded-churn-matches-full-rebuild', async () => {
  for (const seed of [5, 42, 777]) {
    const next = rng(seed);
    const fs = new MemoryFs();
    for (let i = 0; i < 30; i++) fs.write('p' + i + '.cw', 'def s' + next(15));
    const cache = new MemoryCache();
    let index = new WorkspaceIndex({ fs, cache, parse, now: () => fs.clock + 2000 });
    const pending: Promise<void>[] = [index.ensureReady()];
    for (let step = 0; step < 250; step++) {
      const path = 'p' + next(36) + '.cw';
      const roll = next(10);
      if (roll < 5) fs.write(path, Array.from({ length: 1 + next(3) }, () => 'def s' + next(15)).join('\n'), next(4) === 0 ? fs.clock : undefined);
      else if (roll < 7) fs.remove(path);
      if (roll < 7 || next(3) === 0) index.notify(path);
      if (next(6) === 0) pending.push(index.flush());
      if (next(40) === 0) { await Promise.all(pending); pending.length = 0; index = new WorkspaceIndex({ fs, cache, parse, now: () => fs.clock + 2000 }); for (const file of fs.files.keys()) index.notify(file); }
      if (next(5) === 0) await tick(next(4));
    }
    await Promise.all(pending);
    await index.flush();
    const fresh = new WorkspaceIndex({ fs, cache: new MemoryCache(), parse, now: () => 0 });
    await fresh.ensureReady();
    for (let symbol = 0; symbol < 15; symbol++) assert.deepEqual([...index.query('s' + symbol)], [...fresh.query('s' + symbol)], 'seed ' + seed + ' symbol s' + symbol);
    assert.equal(index.stats().files, fresh.stats().files);
  }
});

test('hidden/cache-saved-after-publish-and-reloadable', async () => {
  const { fs, cache, index } = setup({ 'a.cw': 'def alpha', 'b.cw': 'def beta' });
  await index.ensureReady();
  assert.deepEqual(cache.saved!.files.map(file => file.path).sort(), ['a.cw', 'b.cw']);
  assert.ok(cache.saved!.files.every(file => /^[a-f0-9]{64}$/.test(file.hash) && file.symbols.length === 1));
  fs.write('c.cw', 'def gamma');
  index.notify('c.cw');
  await index.flush();
  assert.deepEqual(cache.saved!.files.map(file => file.path).sort(), ['a.cw', 'b.cw', 'c.cw']);
  const reloaded = new WorkspaceIndex({ fs, cache, parse, now: () => fs.clock + 10_000 });
  await reloaded.ensureReady();
  assert.equal(reloaded.stats().parses, 0);
  assert.deepEqual([...reloaded.query('gamma')], ['c.cw']);
});

test('hidden/flush-serializes-and-keeps-late-notifications', async () => {
  const { fs, index } = setup({ 'a.cw': 'def alpha', 'b.cw': 'def beta' });
  await index.ensureReady();
  fs.write('a.cw', 'def alpha2');
  index.notify('a.cw');
  const gate = barrier();
  fs.gate = async (op, path) => { if (op === 'read' && path === 'a.cw') { gate.reached(); await gate.opened; } };
  const first = index.flush();
  await gate.arrived;
  fs.gate = undefined;
  fs.write('a.cw', 'def alpha3');
  index.notify('a.cw');
  fs.write('b.cw', 'def beta2');
  index.notify('b.cw');
  const second = index.flush();
  gate.release();
  await first;
  await second;
  assert.deepEqual([...index.query('alpha3')], ['a.cw'], '刷新期间再次到达的通知由下一次刷新处理');
  assert.deepEqual([...index.query('beta2')], ['b.cw']);
  fs.write('b.cw', 'def beta3');
  index.notify('b.cw');
  fs.failRead = 'b.cw';
  await assert.rejects(index.flush(), /read failed/);
  assert.equal(index.stats().pending, 1, '失败的批次回到待处理队列');
  assert.deepEqual([...index.query('beta2')], ['b.cw'], '失败的刷新不发布任何部分结果');
  fs.failRead = undefined;
  await index.flush();
  assert.deepEqual([...index.query('beta3')], ['b.cw']);
});

test('hidden/query-results-sorted-and-isolated', async () => {
  const { index } = setup({ 'z.cw': 'def common', 'a.cw': 'def common', 'm.cw': 'def common' });
  await index.ensureReady();
  const result = index.query('common');
  assert.deepEqual([...result], ['a.cw', 'm.cw', 'z.cw']);
  try { (result as string[]).push('injected'); } catch { /* 冻结也可以 */ }
  assert.deepEqual([...index.query('common')], ['a.cw', 'm.cw', 'z.cw']);
  assert.throws(() => index.notify(''), TypeError);
  assert.throws(() => new WorkspaceIndex({ fs: new MemoryFs(), cache: new MemoryCache(), parse, now: () => 0, mtimeResolutionMs: -1 }), RangeError);
});
