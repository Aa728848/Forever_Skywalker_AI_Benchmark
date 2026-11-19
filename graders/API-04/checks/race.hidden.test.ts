import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DurableQueue } from '../starter/src/queue.ts';

const submitWorker = new URL('./submit-worker.ts', import.meta.url);
function start(config: object): { child: ChildProcessWithoutNullStreams; lines: Promise<string[]>; first: Promise<string>; checkpoint: Promise<void> } {
  const child = spawn(process.execPath, [submitWorker.pathname.replace(/^\/([A-Za-z]:)/, '$1'), JSON.stringify(config)], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let buffer = ''; let errors = ''; let firstResolve!: (line: string) => void; let checkpointResolve!: () => void;
  const first = new Promise<string>(resolve => { firstResolve = resolve; });
  const checkpoint = new Promise<void>(resolve => { checkpointResolve = resolve; });
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { buffer += chunk; const line = buffer.split('\n')[0]; if (buffer.includes('\n')) firstResolve(line!); if (buffer.includes('"checkpoint"')) checkpointResolve(); });
  child.stderr.on('data', chunk => { errors += chunk; });
  const lines = new Promise<string[]>((resolve, reject) => {
    const guard = setTimeout(() => { child.kill(); reject(new Error('submit worker timed out: ' + errors)); }, 20000);
    child.once('error', reject);
    child.once('close', code => { clearTimeout(guard); if (code !== 0) reject(new Error('submit worker exited ' + code + ': ' + errors)); else resolve(buffer.trim().split('\n')); });
  });
  return { child, lines, first, checkpoint };
}

test('hidden/durable-concurrent-same-key-submit', async () => {
  for (const [payload, conflict] of [['shared-payload', false], ['other-payload', true]] as const) {
    const directory = mkdtempSync(join(tmpdir(), 'fsa-queue-race-'));
    try {
      const path = join(directory, 'queue.sqlite');
      new DurableQueue(path).close();
      // 竞争者先完成打开（打开本身可能需要写锁），再让持有者停在提交确认之前。
      const racer = start({ path, key: 'shared', payload, wait: true });
      assert.deepEqual(JSON.parse(await racer.first), { ready: true });
      const holder = start({ path, key: 'shared', payload: 'shared-payload', hold: 'submit-written' });
      await holder.checkpoint;
      racer.child.stdin.write('x');
      await new Promise(resolve => setTimeout(resolve, 300));
      holder.child.stdin.write('x');
      const held = JSON.parse((await holder.lines).at(-1)!);
      const raced = JSON.parse((await racer.lines).at(-1)!);
      assert.equal(typeof held.value, 'string', JSON.stringify(held));
      if (conflict) assert.deepEqual(raced, { code: 'conflict' }, '并发的同键不同内容必须以 conflict 拒绝：' + JSON.stringify(raced));
      else assert.deepEqual(raced, { value: held.value }, '并发的同键同内容必须得到同一个任务：' + JSON.stringify(raced));
      const queue = new DurableQueue(path);
      const snapshot = queue.snapshot();
      queue.close();
      assert.equal(snapshot.tasks.length, 1);
      assert.equal(snapshot.revision, 1);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }
});
