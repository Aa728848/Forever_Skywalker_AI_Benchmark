import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncPluginHost, type SetupContext } from '../starter/src/async-plugins.ts';
const turn = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

test('hidden/dispose-waits-for-replaced-plugin-cleanup', async () => {
  const host = new AsyncPluginHost();
  const gate = Promise.withResolvers<void>();
  let started = false; let cleaned = 0;
  await host.replace({ id: 'a', setup(context: SetupContext) { context.defer(async () => { started = true; await gate.promise; cleaned++; }); } });
  const switching = host.replace({ id: 'b', setup() {} });
  await turn();
  const disposal = host.dispose(); let settled = false; void disposal.then(() => { settled = true; }, () => { settled = true; });
  await turn();
  assert.equal(started, true, '被替换插件的清理应已开始');
  assert.equal(settled, false, 'dispose 必须等待被替换插件仍在进行的清理');
  gate.resolve();
  await disposal; await switching;
  assert.equal(cleaned, 1, '每个资源只清理一次');
  assert.equal(host.active, null);
  assert.equal(host.dispose(), disposal, '重复 dispose 共用结果');
});

test('hidden/cleanup-may-start-a-new-replace-without-waiting', async () => {
  const host = new AsyncPluginHost();
  const log: string[] = []; let inner: Promise<unknown> | undefined;
  await host.replace({ id: 'a', setup(context: SetupContext) { context.defer(() => { log.push('clean:a'); inner = host.replace({ id: 'c', setup(next: SetupContext) { log.push('setup:c'); next.defer(() => { log.push('clean:c'); }); } }); }); } });
  await host.replace({ id: 'b', setup(context: SetupContext) { log.push('setup:b'); context.defer(() => { log.push('clean:b'); }); } });
  assert.ok(inner, '清理函数内发起的 replace 应已开始');
  assert.deepEqual(await inner, { id: 'c', status: 'active' }, '清理中发起的新选择是最新意图');
  await turn();
  assert.equal(host.active, 'c');
  assert.deepEqual(log, ['setup:b', 'clean:a', 'setup:c', 'clean:b'], '新插件启动成功后才清理旧插件，每个插件只清理一次：' + log.join(','));
  await host.dispose();
  assert.deepEqual(log.filter(entry => entry.startsWith('clean:')), ['clean:a', 'clean:b', 'clean:c']);
});
