import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openBitsDatabase } from '../../server/db.ts';
import { backupIfDue } from '../../docker/backup.mjs';

const KEY_A = `${'a'.repeat(32)}.jpg`;
const KEY_B = `${'b'.repeat(32)}.mp4`;

describe('docker/backup.mjs daily backup', () => {
  let root: string;
  let dataDir: string;
  let backupDir: string;
  let db: DatabaseSync;

  const addMedia = (key: string) => {
    db.prepare(
      `INSERT INTO media_objects (media_key, owner_id, kind, mime_type, auth_source, size_bytes, created_at)
       VALUES (?, 'u1', 'photo', 'image/jpeg', 'bits-camera', 3, 1)`
    ).run(key);
    fs.mkdirSync(path.join(dataDir, 'media'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'media', key), `bytes of ${key}`);
  };
  const removeMedia = (key: string) => {
    db.prepare('DELETE FROM media_objects WHERE media_key = ?').run(key);
    fs.rmSync(path.join(dataDir, 'media', key));
  };
  const run = (day: number, keep = 14) =>
    backupIfDue({ dataDir, backupDir, keep, now: new Date(2026, 0, day, 4, 0) });

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-backup-test-'));
    dataDir = path.join(root, 'data');
    backupDir = path.join(root, 'backup');
    fs.mkdirSync(backupDir);
    db = openBitsDatabase(dataDir);
    db.prepare(
      `INSERT INTO users (id, handle, display_name, password_hash, recovery_code_hash, notif_prefs_json, created_at)
       VALUES ('u1', 'maya', 'Maya', 'x', 'x', '{}', 1)`
    ).run();
  });

  afterEach(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('writes a restorable database snapshot and media copy while the server has the database open', async () => {
    addMedia(KEY_A);

    expect(await run(1)).toBe(true);

    const restored = path.join(root, 'restored');
    fs.mkdirSync(restored);
    fs.copyFileSync(path.join(backupDir, 'bits-2026-01-01.db'), path.join(restored, 'bits.db'));
    const copy = openBitsDatabase(restored);
    expect(copy.prepare('SELECT handle FROM users').all()).toEqual([{ handle: 'maya' }]);
    copy.close();
    expect(fs.readFileSync(path.join(backupDir, 'media', KEY_A), 'utf8')).toBe(`bytes of ${KEY_A}`);
    expect(fs.readdirSync(backupDir).sort()).toEqual(['bits-2026-01-01.db', 'media']);
  });

  it('runs once per day', async () => {
    expect(await run(1)).toBe(true);
    expect(await run(1)).toBe(false);
    expect(await run(2)).toBe(true);
  });

  it('keeps deleted media only as long as a retained snapshot still refers to it', async () => {
    addMedia(KEY_A);
    addMedia(KEY_B);
    await run(1, 2);
    removeMedia(KEY_A);
    await run(2, 2);
    expect(fs.readdirSync(path.join(backupDir, 'media')).sort()).toEqual([KEY_A, KEY_B]);

    await run(3, 2);

    expect(fs.readdirSync(backupDir).sort()).toEqual(['bits-2026-01-02.db', 'bits-2026-01-03.db', 'media']);
    expect(fs.readdirSync(path.join(backupDir, 'media'))).toEqual([KEY_B]);
  });

  it('never removes the snapshot it just made, whatever the retention setting says', async () => {
    addMedia(KEY_A);

    await run(1, 0);

    expect(fs.readdirSync(backupDir).sort()).toEqual(['bits-2026-01-01.db', 'media']);
    expect(fs.readdirSync(path.join(backupDir, 'media'))).toEqual([KEY_A]);
  });
});
