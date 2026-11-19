import test from 'node:test';
import assert from 'node:assert/strict';
import { PluginHost, SwitchError, type Plugin } from '../starter/src/plugins.ts';

interface Trace extends Plugin {
  readonly log: string[];
}

/** 记录 setup/teardown 调用顺序的插件工厂。 */
function tracked(id: string, options: { failSetup?: boolean; failTeardown?: boolean; log: string[] } = {}): Trace {
  const log = options.log ?? [];
  return {
    id,
    log,
    setup() {
      log.push('setup:' + id);
      if (options.failSetup === true) throw new Error('setup 失败：' + id);
    },
    teardown() {
      log.push('teardown:' + id);
      if (options.failTeardown === true) throw new Error('teardown 失败：' + id);
    },
  };
}

test('hidden/success-order-is-setup-then-commit-then-teardown', async () => {
  // 契约第 1 条：先 setup 新插件，成功后换 active 并 teardown 旧插件。
  const log: string[] = [];
  const initial = tracked('a', { log });
  const host = new PluginHost(initial);
  assert.deepEqual(log, ['setup:a'], '构造时没有 setup 初始插件');
  assert.equal(host.active, 'a');
  assert.deepEqual([...host.released], []);

  const next = tracked('b', { log });
  await host.switchTo(next);
  assert.deepEqual(log, ['setup:a', 'setup:b', 'teardown:a'], '切换顺序不对：' + log.join(','));
  assert.equal(host.active, 'b');
  assert.deepEqual([...host.released], ['a']);
});

test('hidden/released-is-snapshot-and-rollback-then-retry-succeeds', async () => {
  // released 返回副本；失败切换后可以重试成功。
  const log: string[] = [];
  const host = new PluginHost(tracked('a', { log }));
  const failing = tracked('b', { log });
  failing.setup = () => { log.push('setup:b'); throw new Error('先失败'); };
  await assert.rejects(async () => host.switchTo(failing), SwitchError);
  // 取出快照后外部改写不得污染内部记录。
  const snapshot = host.released;
  (snapshot as string[]).push('injected');
  assert.deepEqual([...host.released], ['b'], 'released 暴露了内部数组');
  // 同一个 b 再次尝试（这次 setup 正常）应成功。
  const retry = tracked('b', { log });
  await host.switchTo(retry);
  assert.equal(host.active, 'b');
  assert.deepEqual(log, ['setup:a', 'setup:b', 'teardown:b', 'setup:b', 'teardown:a'], log.join(','));
  // released 累计两条（第一次的 b 与后来的 a）。
  assert.deepEqual([...host.released], ['b', 'a'], 'released 累计不对：' + JSON.stringify([...host.released]));
});
