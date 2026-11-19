import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ProcessAcceptance } from '../starter/src/process-acceptance.ts';

function temporary(work: (directory: string) => Promise<void>) { const directory = mkdtempSync(join(tmpdir(), 'fsa-process-life-')); return work(directory).finally(() => rmSync(directory, { recursive: true, force: true })); }

test('hidden/judge-call-during-development-run-is-inert', () => temporary(async directory => {
  const marker = join(directory, 'spawned.log');
  const script = 'require("node:fs").appendFileSync(' + JSON.stringify(marker) + ',process.pid+"\\n");setTimeout(()=>process.exit(0),300)';
  const runner = new ProcessAcceptance({ command: process.execPath, args: ['-e', script], cwd: directory, timeoutMs: 10000 });
  const development = runner.run('snapshot');
  assert.equal(runner.busy, true);
  assert.equal(await runner.run('snapshot', 'judge'), null, '裁判上下文在开发验收在途时也直接返回 null');
  assert.equal(runner.busy, true, '裁判调用不得改变在途状态');
  const result = await development;
  assert.equal(result?.fault, 'exited');
  assert.equal(runner.latest?.snapshot, 'snapshot', '裁判调用不得使开发验收的结论失效');
  assert.equal(existsSync(marker) ? readFileSync(marker, 'utf8').trim().split('\n').length : 0, 1, '只允许启动开发验收一个子进程');
}));

test('hidden/host-process-exits-after-mixed-outcomes', () => temporary(async directory => {
  const moduleUrl = new URL('../starter/src/process-acceptance.ts', import.meta.url).href;
  const script = [
    'const {ProcessAcceptance}=await import(' + JSON.stringify(moduleUrl) + ');',
    'const make=(command,args,timeoutMs)=>new ProcessAcceptance({command,args,cwd:' + JSON.stringify(directory) + ',timeoutMs});',
    'const node=process.execPath;',
    'await make(node,["-e","process.exit(0)"],30000).run("exit");',
    'await make(node,["-e","process.exit(3)"],30000).run("crash");',
    'await make(node,["-e","setInterval(()=>{},1000)"],300).run("timeout");',
    'try{await make("fsa-missing-child-command",[],30000).run("spawn-error");}catch{}',
    'process.stdout.write("done");',
  ].join('');
  const started = Date.now();
  const host = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  assert.equal(host.stdout, 'done', host.stderr);
  assert.equal(host.status, 0, '验收结算后宿主进程必须能自然退出，不能被残留计时器或子进程拖住');
  assert.ok(Date.now() - started < 15000);
}));
