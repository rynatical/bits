import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBitsServer } from '../../server/app.ts';
import { jpeg } from './helpers.ts';
import { PASSWORD, Person, World } from './world.ts';

/** One way to delete something, the files that have to go, and one that has to stay. */
interface Deletion {
  by: Person;
  method: 'delete' | 'post';
  url: string;
  body?: object;
  goes: string[];
  stays: string[];
}

describe('A file that was deleted', () => {
  let w: World;
  beforeEach(async () => {
    w = await World.create();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    return w.close();
  });

  const restart = async () => {
    await w.srv.close();
    w.srv = createBitsServer({ dataDir: w.dir, pushOffline: true });
  };
  const voice = (audioKey: string) => ({ voiceMemo: { audioKey, durationSec: 2 } });
  const spoken = (audioKey: string) => ({ type: 'audio', audioKey, audioDurationSec: 2 });
  /** To a prompt whose time is up: from then on everybody can reply. */
  const answerFromBen = async () => {
    const promptId = await w.startPrompt();
    const answer = await w.answer(w.ben, promptId);
    w.closePrompt(promptId);
    return answer;
  };
  const pictureOf = async (who: Person, note: string): Promise<string> =>
    (await w.call(who, 'put', '/api/profile/avatar').set('Content-Type', 'image/jpeg').send(jpeg({ note })).expect(200)).body
      .user.avatarUrl.replace('/media/', '');
  const inMedia = () => fs.readdirSync(path.join(w.dir, 'media')).sort();

  /** Every way something can be deleted. The file in `stays` is used in a second place each time. */
  const ways: Record<string, () => Promise<Deletion>> = {
    'a post': async () => {
      const [video, shared, under] = [await w.upload(w.ben, 'video'), await w.upload(w.ben, 'photo'), await w.upload(w.ana, 'audio')];
      const twice = await w.upload(w.ana, 'audio');
      const id = await w.post(w.ben, { type: 'video', mediaKey: shared, videoKey: video });
      await w.comment(w.ana, id, spoken(under));
      await w.comment(w.ana, id, spoken(twice));
      await w.post(w.ana, { type: 'discussion', ...voice(twice) });
      await w.post(w.ben, { type: 'photo', mediaKey: shared });
      return { by: w.ben, method: 'delete', url: `/api/posts/${id}`, goes: [video, under], stays: [shared, twice] };
    },
    'a comment': async () => {
      const talk = await w.post(w.ana, { type: 'discussion', text: 'Hi' });
      const [own, shared] = [await w.upload(w.ben, 'audio'), await w.upload(w.ben, 'audio')];
      const first = await w.comment(w.ben, talk, spoken(shared));
      await w.post(w.ben, { type: 'discussion', ...voice(shared) });
      await w.call(w.ben, 'delete', `/api/posts/${talk}/comments/${first}`).expect(200);
      const second = await w.comment(w.ben, talk, spoken(own));
      return { by: w.ben, method: 'delete', url: `/api/posts/${talk}/comments/${second}`, goes: [own], stays: [shared] };
    },
    'an answer to the Daily Prompt': async () => {
      const answer = await answerFromBen();
      const under = await w.replyToAnswer(w.ana, answer.id);
      await w.post(w.ben, { type: 'photo', mediaKey: answer.mediaKey });
      return {
        by: w.ben,
        method: 'delete',
        url: `/api/prompt/responses/${answer.id}`,
        goes: [under.mediaKey],
        stays: [answer.mediaKey],
      };
    },
    'a reply to an answer': async () => {
      const answer = await answerFromBen();
      const [own, shared] = [await w.replyToAnswer(w.ana, answer.id), await w.replyToAnswer(w.ana, answer.id)];
      await w.post(w.ana, { type: 'photo', mediaKey: shared.mediaKey });
      await w.call(w.ana, 'delete', `/api/prompt/replies/${shared.id}`).expect(200);
      return { by: w.ana, method: 'delete', url: `/api/prompt/replies/${own.id}`, goes: [own.mediaKey], stays: [shared.mediaKey, answer.mediaKey] };
    },
    'what was answered yesterday, when the next prompt starts': async () => {
      const answer = await answerFromBen();
      const [own, shared] = [await w.replyToAnswer(w.ana, answer.id), await w.replyToAnswer(w.ana, answer.id)];
      await w.post(w.ana, { type: 'photo', mediaKey: shared.mediaKey });
      return { by: w.ana, method: 'post', url: '/api/prompt/trigger', goes: [answer.mediaKey, own.mediaKey], stays: [shared.mediaKey] };
    },
    'a profile picture': async () => {
      const stays = [await pictureOf(w.ana, 'ana'), await w.upload(w.ben, 'photo')];
      return { by: w.ben, method: 'delete', url: '/api/profile/avatar', goes: [await pictureOf(w.ben, 'ben')], stays };
    },
    'an account': async () => {
      const [mine, face] = [await pictureOf(w.ana, 'ana'), await pictureOf(w.ben, 'ben')];
      const [draft, under, shared] = [await w.upload(w.ben, 'photo'), await w.upload(w.ana, 'audio'), await w.upload(w.ana, 'audio')];
      const photo = await w.upload(w.ben, 'photo');
      const id = await w.post(w.ben, { type: 'photo', mediaKey: photo });
      await w.comment(w.ana, id, spoken(under));
      await w.comment(w.ana, id, spoken(shared));
      await w.post(w.ana, { type: 'discussion', ...voice(shared) });
      return { by: w.ben, method: 'post', url: '/api/account/delete', body: { password: PASSWORD }, goes: [draft, photo, under, face], stays: [shared, mine] };
    },
  };
  const everyWay = Object.keys(ways);

  const run = ({ by, method, url, body = {} }: Deletion) => w.call(by, method, url).send(body);

  it.each(everyWay)('goes with %s, and one that is used somewhere else stays', async (what) => {
    const deletion = await ways[what]();
    const res = await run(deletion);
    expect([200, 201]).toContain(res.status);
    expect(deletion.goes.filter((key) => !w.isGone(key))).toEqual([]);
    expect(deletion.stays.filter((key) => w.isGone(key) || !w.onDisk(key))).toEqual([]);
    expect(w.count('media_removals')).toBe(0);
  });

  it.each(everyWay)('goes later when it cannot go at once, and nobody can open it until then: %s', async (what) => {
    const deletion = await ways[what]();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const real = fs.promises.unlink;
    vi.spyOn(fs.promises, 'unlink').mockImplementation(async () => {
      throw Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' });
    });
    const res = await run(deletion);
    expect([200, 201]).toContain(res.status);

    for (const key of deletion.goes) {
      expect(w.onDisk(key)).toBe(true);
      await w.call(w.ana, 'get', `/media/${key}`).expect(404);
    }
    const logged = log.mock.calls.flat().join(' ');
    expect(logged).toContain('[bits] Could not remove a deleted file, will try again: Error EBUSY');
    for (const key of deletion.goes) expect(logged).not.toContain(key);
    vi.mocked(fs.promises.unlink).mockImplementation(real);
    await restart();
    await vi.waitFor(() => expect(deletion.goes.filter((key) => w.onDisk(key))).toEqual([]));
    expect(deletion.stays.filter((key) => !w.onDisk(key))).toEqual([]);
    await vi.waitFor(() => expect(w.count('media_removals')).toBe(0));
  });

  it.each(everyWay)('goes at the next start when bits was killed in between: %s', async (what) => {
    const { by, method, url, body = {}, goes, stays } = await ways[what]();
    await w.srv.close();
    const script = fileURLToPath(new URL('./fixtures/killed_while_deleting.ts', import.meta.url));
    const cookie = by.cookies[0].split(';')[0];
    const child = spawnSync(process.execPath, ['--import', 'tsx', script, w.dir, cookie, method, url, JSON.stringify(body)], {
      encoding: 'utf8',
      env: { ...process.env, VITEST: '1' },
    });
    expect([child.signal, child.stdout]).toEqual(['SIGKILL', '']);
    expect(goes.filter((key) => !w.onDisk(key))).toEqual([]); // the files were still there

    w.srv = createBitsServer({ dataDir: w.dir, pushOffline: true });
    for (const key of goes) await w.call(w.ana, 'get', `/media/${key}`).expect(404);
    await vi.waitFor(() => expect(goes.filter((key) => !w.isGone(key))).toEqual([]));
    expect(stays.filter((key) => !w.onDisk(key))).toEqual([]);
  }, 60_000);

  it('is tried again from time to time, without a restart', async () => {
    await w.srv.close();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    w.srv = createBitsServer({ dataDir: w.dir, pushOffline: true });
    const key = await w.upload(w.ben, 'photo');
    const post = await w.post(w.ben, { type: 'photo', mediaKey: key });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(fs.promises, 'unlink').mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }));
    await w.call(w.ben, 'delete', `/api/posts/${post}`).expect(200);
    expect(w.onDisk(key)).toBe(true);
    vi.advanceTimersByTime(15 * 60_000);
    await vi.waitFor(() => expect(w.onDisk(key)).toBe(false));
  });

  it('is not missed when somebody removed it by hand', async () => {
    const key = await w.upload(w.ben, 'photo');
    const post = await w.post(w.ben, { type: 'photo', mediaKey: key });
    const log = vi.spyOn(console, 'error');
    fs.rmSync(path.join(w.dir, 'media', key));
    await w.call(w.ben, 'delete', `/api/posts/${post}`).expect(200);
    expect(w.count('media_removals')).toBe(0);
    expect(log).not.toHaveBeenCalled();
  });

  it('is never one that bits does not know: what else lies in the folder stays', async () => {
    const strange = 'ab'.repeat(16) + '.jpg';
    fs.writeFileSync(path.join(w.dir, 'media', strange), 'x');
    await run(await ways['an account']());
    await restart();
    await new Promise((done) => setTimeout(done, 50));
    expect(inMedia()).toContain(strange);
  });

  it('leaves nothing half done when deleting the rows goes wrong', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { by, method, url, goes } = await ways['a post']();
    w.srv.db.exec("CREATE TRIGGER no_deletion BEFORE DELETE ON posts BEGIN SELECT RAISE(ABORT, 'not now'); END");
    const before = w.count('notifications');
    expect(before).toBeGreaterThan(0);
    expect((await w.call(by, method, url)).status).toBe(500);
    expect([w.count('notifications'), w.count('media_removals')]).toEqual([before, 0]);
    expect(goes.filter((key) => !w.onDisk(key) || w.isGone(key))).toEqual([]);
  });

  it.each([
    ['the account was deleted', (who: Person) => w.call(who, 'post', '/api/account/delete').send({ password: PASSWORD }).expect(200)],
    ['the device was signed out', (who: Person) => w.call(who, 'post', '/api/auth/logout').expect(200)],
  ])('does not stay behind when %s while it was being uploaded', async (_what, end) => {
    const before = inMedia();
    const save = w.srv.storage.saveVerifiedMedia.bind(w.srv.storage);
    vi.spyOn(w.srv.storage, 'saveVerifiedMedia').mockImplementation(async (...file) => {
      const saved = await save(...file);
      await end(w.ben);
      return saved;
    });
    const photo = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('BITS_VERIFIED_V1|')]).toString('base64');
    const res = await request(w.srv.app)
      .post('/api/media/upload')
      .set('Cookie', w.ben.cookies)
      .send({ kind: 'photo', mimeType: 'image/jpeg', dataBase64: photo });
    expect([res.status, res.body]).toEqual([401, { error: 'Authentication required' }]);
    expect(inMedia()).toEqual(before);
  });

  it('says nothing about the inside of the server when an upload fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(fs.promises, 'writeFile').mockRejectedValueOnce(new Error('ENOSPC: no space left, write /data/media/x'));
    const photo = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('BITS_VERIFIED_V1|')]).toString('base64');
    const res = await w.call(w.ben, 'post', '/api/media/upload').send({ kind: 'photo', mimeType: 'image/jpeg', dataBase64: photo });
    expect([res.status, res.body]).toEqual([500, { error: 'The upload did not work. Please try again.' }]);
  });
});
