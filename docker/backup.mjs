// Daily copy of the Bits data volume to a folder on another disk (the `backup` service in
// docker-compose.yml). Restore steps: docker/README.md
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const SNAPSHOT_RE = /^bits-\d{4}-\d{2}-\d{2}\.db$/;

function localDate(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Copy under a temporary name first, so a half-written file never looks like a finished one. */
function copyWhole(from, to) {
  fs.copyFileSync(from, `${to}.tmp`);
  const fd = fs.openSync(`${to}.tmp`, 'r+');
  fs.fsyncSync(fd); // on disk before it gets its final name, in case of a power cut
  fs.closeSync(fd);
  fs.renameSync(`${to}.tmp`, to);
}

/** SQLite's online backup is safe while the server is writing. Verified before it is stored. */
async function writeSnapshot(dbPath, target) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-snapshot-'));
  try {
    const local = path.join(work, 'bits.db');
    const live = new DatabaseSync(dbPath);
    try {
      await backup(live, local);
    } finally {
      live.close();
    }
    const copy = new DatabaseSync(local);
    try {
      // A single self-contained file: no -wal/-shm needed next to it on the Windows disk.
      copy.exec('PRAGMA journal_mode = DELETE;');
      const { integrity_check: result } = copy.prepare('PRAGMA integrity_check').get();
      if (result !== 'ok') throw new Error(`snapshot failed its integrity check: ${result}`);
    } finally {
      copy.close();
    }
    copyWhole(local, target);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function copyNewMedia(from, to) {
  fs.mkdirSync(to, { recursive: true });
  if (!fs.existsSync(from)) return;
  const have = new Set(fs.readdirSync(to));
  for (const name of fs.readdirSync(from)) {
    if (have.has(name) || name.endsWith('.tmp')) continue;
    try {
      copyWhole(path.join(from, name), path.join(to, name));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err; // deleted in the app since the directory was listed
    }
  }
}

function mediaKeysIn(snapshot) {
  const url = pathToFileURL(snapshot);
  url.searchParams.set('immutable', '1'); // plain read, no lock files on the Windows disk
  const db = new DatabaseSync(url, { readOnly: true });
  try {
    return db.prepare('SELECT media_key FROM media_objects').all().map((r) => r.media_key);
  } finally {
    db.close();
  }
}

/** @returns {Promise<boolean>} false when today's backup already exists */
export async function backupIfDue({ dataDir, backupDir, keep, now }) {
  const dbPath = path.join(dataDir, 'bits.db');
  const target = path.join(backupDir, `bits-${localDate(now)}.db`);
  if (fs.existsSync(target) || !fs.existsSync(dbPath)) return false;

  const mediaBackup = path.join(backupDir, 'media');
  // Snapshot first so all media it refers to is copied; named last so a failed copy is retried.
  await writeSnapshot(dbPath, `${target}.pending`);
  copyNewMedia(path.join(dataDir, 'media'), mediaBackup);
  fs.renameSync(`${target}.pending`, target);

  const snapshots = fs.readdirSync(backupDir).filter((n) => SNAPSHOT_RE.test(n)).sort();
  for (const old of snapshots.splice(0, Math.max(0, snapshots.length - Math.max(1, keep)))) {
    fs.rmSync(path.join(backupDir, old));
  }
  // Bits deletes daily-prompt replies by design, so backups forget them too once no kept
  // snapshot refers to them. Media is never removed just because the live folder lost it.
  const referenced = new Set(snapshots.flatMap((n) => mediaKeysIn(path.join(backupDir, n))));
  for (const name of fs.readdirSync(mediaBackup)) {
    if (!referenced.has(name)) fs.rmSync(path.join(mediaBackup, name));
  }
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const keep = Number.parseInt(process.env.BITS_BACKUP_KEEP ?? '', 10) || 14;
  for (;;) {
    try {
      if (await backupIfDue({ dataDir: '/data', backupDir: '/backup', keep, now: new Date() })) {
        console.log(`[backup] ${new Date().toLocaleString()} done`);
      }
    } catch (err) {
      console.error(`[backup] ${new Date().toLocaleString()} FAILED: ${err.message}`);
    }
    await new Promise((r) => setTimeout(r, 60 * 60_000));
  }
}
