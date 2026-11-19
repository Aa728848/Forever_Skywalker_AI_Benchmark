import test from 'node:test';
import assert from 'node:assert/strict';
import { SubmitError, TaskSubmitter, type TaskStore } from '../starter/src/submit.ts';

function memoryStore(initial: Record<string, string> = {}) {
  const entries = new Map<string, string>(Object.entries(initial));
  const writes: string[] = [];
  let failNextWrite = false;
  const store: TaskStore = {
    read(key) { return entries.get(key) ?? null; },
    write(key, value) {
      if (failNextWrite) { failNextWrite = false; throw new Error('磁盘满'); }
      writes.push(key + '=' + value);
      entries.set(key, value);
    },
  };
  return {
    store,
    entries,
    writes,
    failNextWrite() { failNextWrite = true; },
  };
}

test('hidden/restart-new-key-has-unique-id', async () => {
  const memory = memoryStore();
  const first = await new TaskSubmitter(memory.store).submit('before-restart', 'a');
  const restarted = new TaskSubmitter(memory.store);
  const second = await restarted.submit('after-restart', 'b');
  assert.notEqual(first, second, '不同键跨进程实例仍必须得到不同 taskId');
  assert.equal(await restarted.submit('before-restart', 'a'), first);
  assert.equal(memory.entries.size, 2);
});

test('hidden/resource-retries-do-not-accumulate', async () => {
  const memory = memoryStore();
  const submitter = new TaskSubmitter(memory.store);
  const id = await submitter.submit('retried', 'payload');
  for (let index = 0; index < 2000; index += 1) await submitter.submit('retried', 'payload');
  assert.equal(memory.writes.length, 1, '重复提交不得累积写入或提交记录');
  assert.deepEqual(submitter.committed, [id]);
  assert.equal(memory.entries.size, 1);
});
