import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkspaceIndex } from '../starter/src/workspace-index.ts';
import { MemoryCache, MemoryFs, parse } from './harness.ts';

test('public/build-and-query', async () => {
  const fs = new MemoryFs();
  fs.write('events/a.cw', 'def ship_event\ndef war_event');
  fs.write('events/b.cw', 'def ship_event');
  const index = new WorkspaceIndex({ fs, cache: new MemoryCache(), parse, now: () => 1e9 });
  await index.ensureReady();
  assert.deepEqual([...index.query('ship_event')], ['events/a.cw', 'events/b.cw']);
  assert.deepEqual([...index.query('missing')], []);
  assert.deepEqual({ ...index.stats() }, { ready: true, files: 2, pending: 0, parses: 2 });
});

test('public/incremental-change-updates-query', async () => {
  const fs = new MemoryFs();
  fs.write('a.cw', 'def alpha');
  const index = new WorkspaceIndex({ fs, cache: new MemoryCache(), parse, now: () => 1e9 });
  await index.ensureReady();
  fs.write('a.cw', 'def beta');
  index.notify('a.cw');
  await index.flush();
  assert.deepEqual([...index.query('alpha')], []);
  assert.deepEqual([...index.query('beta')], ['a.cw']);
});

test('public/warm-start-uses-cache', async () => {
  const fs = new MemoryFs();
  fs.write('a.cw', 'def alpha');
  fs.write('b.cw', 'def beta');
  const cache = new MemoryCache();
  await new WorkspaceIndex({ fs, cache, parse, now: () => 1e9 }).ensureReady();
  const warm = new WorkspaceIndex({ fs, cache, parse, now: () => 2e9 });
  await warm.ensureReady();
  assert.equal(warm.stats().parses, 0);
  assert.deepEqual([...warm.query('beta')], ['b.cw']);
});
