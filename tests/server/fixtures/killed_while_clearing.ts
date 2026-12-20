/**
 * Runs as a process of its own: starts bits on an older database and dies, like in a power cut, while what was
 * deleted before this version is being cleared away.
 * Arguments: data folder, moment
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isMainThread, Worker, workerData } from 'node:worker_threads';

const die = () => process.kill(process.pid, 'SIGKILL');

if (isMainThread) {
  const [dataDir, moment] = process.argv.slice(2);
  const { createBitsServer } = await import('../../../server/app.ts');
  const begun = new Int32Array(new SharedArrayBuffer(4));
  const exec = DatabaseSync.prototype.exec;
  if (moment !== 'just before it is noted as done') {
    // SQLite keeps this thread busy, so another one has to watch
    new Worker(new URL(import.meta.url), { workerData: { dataDir, moment, begun } });
    await new Promise((ready) => setTimeout(ready, 500));
  }
  DatabaseSync.prototype.exec = function (sql: string) {
    if (sql === 'VACUUM') Atomics.store(begun, 0, 1), Atomics.notify(begun, 0);
    exec.call(this, sql);
    if (sql === 'VACUUM') die();
  };
  createBitsServer({ dataDir, pushOffline: true });
  console.log('Still alive');
  process.exit(1);
} else {
  const { dataDir, moment, begun } = workerData;
  const wal = path.join(dataDir, 'bits.db-wal');
  Atomics.wait(begun, 0, 0);
  const before = fs.statSync(wal).size;
  while (moment === 'while it writes' && fs.statSync(wal).size < before + 500_000);
  die();
}
