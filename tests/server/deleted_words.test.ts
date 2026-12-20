import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backupIfDue } from '../../docker/backup.mjs';
import { createBitsServer } from '../../server/app.ts';
import { jpeg } from './helpers.ts';
import { PASSWORD, Person, World } from './world.ts';

/** SQLite only marks what was deleted as free: anybody who gets hold of the file, or of a backup, can still read it. */
describe('Words that were deleted', () => {
  let w: World;
  let folder: string;
  beforeEach(async () => {
    w = await World.create();
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-backup-'));
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await w.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  let made = 0;
  /** Words that are nowhere else */
  const secret = () => `secret-${++made}-${'qwertz'.repeat(5)}`;
  const inDatabase = (words: string) =>
    ['bits.db', 'bits.db-wal']
      .map((name) => path.join(w.dir, name))
      .some((file) => fs.existsSync(file) && fs.readFileSync(file).includes(words));
  /** A new backup, made by the code that the app's own backups are made with */
  const inBackup = async (...words: string[]) => {
    const backupDir = fs.mkdtempSync(path.join(folder, 'one-'));
    expect(await backupIfDue({ dataDir: w.dir, backupDir, keep: 1, now: new Date() })).toBe(true);
    const bytes = fs.readFileSync(path.join(backupDir, fs.readdirSync(backupDir).find((name) => name.endsWith('.db'))!));
    return words.filter((one) => bytes.includes(one));
  };
  const restart = async () => {
    await w.srv.close();
    w.srv = createBitsServer({ dataDir: w.dir, pushOffline: true });
  };

  const putPicture = async (who: Person, note: string): Promise<string> => {
    const res = await w.call(who, 'put', '/api/profile/avatar').set('Content-Type', 'image/jpeg').send(jpeg({ note })).expect(200);
    return res.body.user.avatarUrl.replace('/media/', '');
  };
  const DELETIONS: Array<[string, () => Promise<{ goes: string[]; stays: string[]; remove: () => Promise<unknown> }>]> = [
    [
      'a post, with the comments under it and the notifications about them',
      async () => {
        const [caption, onVideo, comment] = [secret(), secret(), secret()];
        const videoKey = await w.upload(w.ben, 'video');
        const id = await w.post(w.ben, { type: 'video', videoKey, caption, videoEdit: { overlayText: onVideo } });
        await w.comment(w.ana, id, comment);
        const other = secret();
        await w.post(w.ben, { type: 'discussion', text: other });
        return { goes: [caption, onVideo, comment, videoKey], stays: [other], remove: () => w.call(w.ben, 'delete', `/api/posts/${id}`).expect(200) };
      },
    ],
    [
      'a comment, with the notification that quotes it',
      async () => {
        const [words, other] = [secret(), secret()];
        const talk = await w.post(w.ana, { type: 'discussion', text: other });
        const id = await w.comment(w.ben, talk, words);
        expect((await w.activity(w.ana)).notifications[0].body).toContain(words.slice(0, 40));
        return { goes: [words.slice(0, 40)], stays: [other], remove: () => w.call(w.ben, 'delete', `/api/posts/${talk}/comments/${id}`).expect(200) };
      },
    ],
    [
      'an answer to the Daily Prompt, with the replies to it',
      async () => {
        const prompt = await w.startPrompt();
        const bens = await w.answer(w.ben, prompt);
        const anas = await w.answer(w.ana, prompt);
        const reply = await w.replyToAnswer(w.ana, bens.id);
        return {
          goes: [bens.mediaKey, bens.id, reply.id],
          stays: [anas.mediaKey],
          remove: () => w.call(w.ben, 'delete', `/api/prompt/responses/${bens.id}`).expect(200),
        };
      },
    ],
    [
      'a reply to an answer',
      async () => {
        const prompt = await w.startPrompt();
        const bens = await w.answer(w.ben, prompt);
        await w.answer(w.ana, prompt);
        const { id } = await w.replyToAnswer(w.ana, bens.id);
        return { goes: [id], stays: [bens.mediaKey], remove: () => w.call(w.ana, 'delete', `/api/prompt/replies/${id}`).expect(200) };
      },
    ],
    [
      'a profile picture that was replaced',
      async () => {
        const [bens, anas] = [await putPicture(w.ben, 'old'), await putPicture(w.ana, 'stays')];
        return { goes: [bens], stays: [anas], remove: () => putPicture(w.ben, 'new') };
      },
    ],
    [
      'a profile picture that was removed',
      async () => {
        const [bens, anas] = [await putPicture(w.ben, 'old'), await putPicture(w.ana, 'stays')];
        return { goes: [bens], stays: [anas], remove: () => w.call(w.ben, 'delete', '/api/profile/avatar').expect(200) };
      },
    ],
    [
      'an account, with everything in it',
      async () => {
        const [bio, label, talk, comment, kept] = [secret(), secret(), secret(), secret(), secret()];
        const rosa = await w.join('rosalinde', 'Rosalinde Hill');
        await w.befriend(rosa, w.ana);
        await w.call(rosa, 'patch', '/api/profile').send({ bio }).expect(200);
        await w.invite(rosa, label);
        const face = await putPicture(rosa, 'rosa');
        await w.post(rosa, { type: 'discussion', text: talk });
        const anas = await w.post(w.ana, { type: 'discussion', text: kept });
        await w.comment(rosa, anas, comment);
        await w.comment(w.ana, anas, 'So says @rosalinde');
        return {
          goes: [bio, label, face, talk, comment, 'rosalinde', 'Rosalinde Hill', rosa.id],
          stays: [kept],
          remove: () => w.call(rosa, 'post', '/api/account/delete').send({ password: PASSWORD }).expect(200),
        };
      },
    ],
  ];

  it.each(DELETIONS)('are nowhere on the disk any more, nor in a new backup: %s', async (_what, prepare) => {
    const { goes, stays, remove } = await prepare();
    for (const words of [...goes, ...stays]) expect([words, inDatabase(words)]).toEqual([words, true]);
    expect(await inBackup(...goes, ...stays)).toEqual([...goes, ...stays]);
    await remove();
    expect(goes.filter(inDatabase)).toEqual([]);
    expect(stays.filter(inDatabase)).toEqual(stays);
    expect(await inBackup(...goes, ...stays)).toEqual(stays);
  });

  it('nor the name of a picture that could not be saved', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const save = w.srv.storage.saveVerifiedMedia.bind(w.srv.storage);
    let key = '';
    vi.spyOn(w.srv.storage, 'saveVerifiedMedia').mockImplementation(async (...file) => {
      const saved = await save(...file);
      key = saved.mediaKey;
      return saved;
    });
    w.srv.db.exec("CREATE TRIGGER not_now BEFORE UPDATE OF avatar_key ON users BEGIN SELECT RAISE(ABORT, 'no'); END");
    await w.call(w.ben, 'put', '/api/profile/avatar').set('Content-Type', 'image/jpeg').send(jpeg()).expect(500);
    expect([key.length > 30, inDatabase(key), w.onDisk(key)]).toEqual([true, false, false]);
  });

  it('nor the name of a picture whose file was busy when deleted, once it is removed later', async () => {
    const old = await putPicture(w.ben, 'busy-old');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const unlink = vi.spyOn(fs.promises, 'unlink').mockRejectedValue(Object.assign(new Error('busy'), { code: 'EBUSY' }));
    await w.call(w.ben, 'delete', '/api/profile/avatar').expect(200);
    expect([inDatabase(old), w.onDisk(old)]).toEqual([true, true]);

    unlink.mockRestore();
    await restart();
    await vi.waitFor(() => expect([inDatabase(old), w.onDisk(old)]).toEqual([false, false]));
  });

  it('go also while a backup reads the database, then a little later, and nobody waits for it', async () => {
    const words = secret();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await restart();
    const id = await w.post(w.ben, { type: 'discussion', text: words });
    const reader = new DatabaseSync(path.join(w.dir, 'bits.db'));
    reader.exec('BEGIN');
    reader.prepare('SELECT COUNT(*) FROM posts').get();
    const started = performance.now();
    await w.call(w.ben, 'delete', `/api/posts/${id}`).expect(200);
    expect(performance.now() - started).toBeLessThan(2000); // a busy database is waited for 5 seconds
    expect(inDatabase(words)).toBe(true);
    reader.close();
    vi.advanceTimersByTime(15 * 60_000);
    expect(inDatabase(words)).toBe(false);
    // And the database waits for others again, as it did before
    expect(w.srv.db.prepare('PRAGMA busy_timeout').get()).toEqual({ timeout: 5000 });
  });

  it('go at the next start when bits was killed in the middle of the deletion', async () => {
    const words = secret();
    const id = await w.post(w.ben, { type: 'photo', mediaKey: await w.upload(w.ben, 'photo'), caption: words });
    await w.srv.close();
    const fixture = fileURLToPath(new URL('./fixtures/killed_while_deleting.ts', import.meta.url));
    const cookie = w.ben.cookies[0].split(';')[0];
    const killed = spawnSync(process.execPath, ['--import', 'tsx', fixture, w.dir, cookie, 'delete', `/api/posts/${id}`, '{}'], {
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect([killed.signal, inDatabase(words)]).toEqual(['SIGKILL', true]);
    w.srv = createBitsServer({ dataDir: w.dir, pushOffline: true });
    expect([w.count('posts', 'id = ?', id), inDatabase(words)]).toEqual([0, false]);
  });

  it('go within a quarter of an hour when they were only changed, and so does the name of a cancelled invite', async () => {
    const [before, after, label] = [secret(), secret(), secret()];
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await restart();
    const id = await w.post(w.ben, { type: 'discussion', text: before });
    const code = await w.invite(w.ben, label);
    await w.call(w.ben, 'patch', `/api/posts/${id}`).send({ text: after }).expect(200);
    await w.call(w.ben, 'delete', `/api/nfc/invites/${code}`).expect(200);
    expect(await inBackup(before, label, after)).toEqual([after]); // a backup never has them
    vi.advanceTimersByTime(15 * 60_000);
    expect([before, label, after].filter(inDatabase)).toEqual([after]);
  });

  describe('before this version', () => {
    const DONE = 'old_deletions_cleared';
    let old: string[];
    let kept: string[];
    /** A database as the version before leaves it: what was deleted is still in the file. */
    beforeEach(async () => {
      await w.srv.close();
      const db = new DatabaseSync(path.join(w.dir, 'bits.db'));
      db.exec('PRAGMA secure_delete = OFF');
      [old, kept] = [[1, 2, 3].map(secret), [1, 2, 3].map(secret)];
      const add = db.prepare("INSERT INTO posts (id, author_id, type, text, created_at) VALUES (?, ?, 'discussion', ?, 1)");
      db.exec('BEGIN');
      for (let i = 0; i < 3000; i++) add.run(`filler_${i}`, w.ben.id, `${i} ${'lorem '.repeat(300)}`);
      for (const words of [...old, ...kept]) add.run(words, w.ben.id, words);
      db.exec('COMMIT');
      for (const words of old) db.prepare('DELETE FROM posts WHERE id = ?').run(words);
      db.prepare('DELETE FROM settings_kv WHERE key = ?').run(DONE);
      db.close();
      expect(old.filter(inDatabase)).toEqual(old);
    });
    const open = () => void (w.srv = createBitsServer({ dataDir: w.dir, pushOffline: true }));
    const isDone = () => w.count('settings_kv', 'key = ?', DONE) === 1;
    const everything = (db = w.srv.db) =>
      (db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all() as { name: string }[])
        .filter(({ name }) => name !== 'settings_kv')
        .map(({ name }) => [name, db.prepare(`SELECT rowid, * FROM ${name} ORDER BY rowid`).all()]);
    const before = () => {
      const db = new DatabaseSync(path.join(w.dir, 'bits.db'), { readOnly: true });
      const all = everything(db);
      db.close();
      return all;
    };
    const spyOnVacuum = () => vi.spyOn(DatabaseSync.prototype, 'exec');
    const timesVacuumed = (spy: ReturnType<typeof spyOnVacuum>) => spy.mock.calls.filter(([sql]) => sql === 'VACUUM').length;

    it('go at its first start, once, and nothing else changes', async () => {
      const all = before();
      const spy = spyOnVacuum();
      open();
      expect(timesVacuumed(spy)).toBe(1);
      expect([old.filter(inDatabase), kept.filter(inDatabase), isDone()]).toEqual([[], kept, true]);
      expect(await inBackup(...old, ...kept)).toEqual(kept);
      expect(everything()).toEqual(all);
      await restart();
      expect(timesVacuumed(spy)).toBe(1);
    });

    it('stay until a start with enough free space, and bits runs all the same', async () => {
      const real = fs.statfsSync(w.dir);
      const { size } = fs.statSync(path.join(w.dir, 'bits.db'));
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const spy = spyOnVacuum();
      const space = vi.spyOn(fs, 'statfsSync').mockReturnValue({ ...real, bsize: 1, bavail: 2 * size } as never);
      open();
      expect([timesVacuumed(spy), isDone(), old.filter(inDatabase)]).toEqual([0, false, old]);
      expect((await w.call(w.ben, 'get', '/api/feed')).status).toBe(200);
      expect(log.mock.calls.flat().join()).toMatch(/free space/);
      space.mockReturnValue({ ...real, bsize: 1, bavail: 4 * size } as never);
      await restart();
      expect([timesVacuumed(spy), isDone(), old.filter(inDatabase)]).toEqual([1, true, []]);
    });

    it('stay when it fails, with the database as it was, and the next start tries again', async () => {
      const all = before();
      const real = DatabaseSync.prototype.exec;
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const spy = spyOnVacuum().mockImplementation(function (this: DatabaseSync, sql: string) {
        if (sql !== 'VACUUM') return real.call(this, sql);
        throw Object.assign(new Error(`database or disk is full near ${old[0]}`), { code: 'ERR_SQLITE_ERROR' });
      });
      open();
      expect([isDone(), old.filter(inDatabase)]).toEqual([false, old]);
      expect(everything()).toEqual(all);
      expect(log.mock.calls.flat().join()).not.toContain(old[0]);
      spy.mockRestore();
      await restart();
      expect([isDone(), old.filter(inDatabase)]).toEqual([true, []]);
      expect(everything()).toEqual(all);
    });

    it.each(['as it begins', 'while it writes', 'just before it is noted as done'])('and bits is killed %s', async (moment) => {
      const all = before();
      const fixture = fileURLToPath(new URL('./fixtures/killed_while_clearing.ts', import.meta.url));
      const killed = spawnSync(process.execPath, ['--import', 'tsx', fixture, w.dir, moment], { encoding: 'utf8', timeout: 60_000 });
      expect([killed.signal, killed.stdout]).toEqual(['SIGKILL', '']);

      const db = new DatabaseSync(path.join(w.dir, 'bits.db'));
      expect(db.prepare('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }]);
      expect(everything(db)).toEqual(all);
      expect(db.prepare('SELECT 1 FROM settings_kv WHERE key = ?').get(DONE)).toBeUndefined();
      db.close();
      open();
      expect([old.filter(inDatabase), kept.filter(inDatabase), isDone()]).toEqual([[], kept, true]);
      expect(everything()).toEqual(all);
    });
  });
});
