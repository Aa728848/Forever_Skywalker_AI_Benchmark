import { readSync, writeSync } from 'node:fs';
import { DurableQueue } from '../starter/src/queue.ts';
import { QueueError } from '../starter/src/model.ts';

const config = JSON.parse(process.argv[2]!) as { path: string; key: string; payload: string; hold?: string; wait?: boolean };
const queue = new DurableQueue(config.path, {
  busyTimeoutMs: 5000,
  onCheckpoint(phase) {
    if (config.hold === phase) {
      writeSync(1, JSON.stringify({ checkpoint: phase }) + '\n');
      readSync(0, Buffer.alloc(1), 0, 1, null);
    }
  },
});
if (config.wait === true) { writeSync(1, JSON.stringify({ ready: true }) + '\n'); readSync(0, Buffer.alloc(1), 0, 1, null); }
let output: unknown;
try { output = { value: queue.submit(config.key, config.payload) }; }
catch (error) { output = error instanceof QueueError ? { code: error.code } : { unexpected: String(error) }; }
queue.close();
writeSync(1, JSON.stringify(output) + '\n');
