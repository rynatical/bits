import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBitsServer } from '../../server/app.ts';
import { jpeg } from './helpers.ts';
import { cookiesOf, PASSWORD, Person, World } from './world.ts';

describe('When a profile picture has to go', () => {
  let w: World;
  beforeEach(async () => {
    w = await World.create();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    return w.close();
  });

  const put = (who: Person, note = 'a') =>
    w.call(who, 'put', '/api/profile/avatar').set('Content-Type', 'image/jpeg').send(jpeg({ note }));
  const setPicture = async (who: Person, note?: string): Promise<string> =>
    (await put(who, note).expect(200)).body.user.avatarUrl.replace('/media/', '');
  const inMedia = () => fs.readdirSync(path.join(w.dir, 'media')).sort();
  const pictureOf = async (who: Person): Promise<string | undefined> =>
    (await w.call(who, 'get', '/api/auth/me').expect(200)).body.user.avatarUrl;
  const friendsOf = async (who: Person) => (await w.call(who, 'get', '/api/circle').expect(200)).body.friends;
  /** The tables in which this text stands anywhere. */
  const tablesWith = (text: string) =>
    (w.srv.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all() as { name: string }[])
      .map(({ name }) => name)
      .filter((name) => JSON.stringify(w.srv.db.prepare(`SELECT * FROM ${name}`).all()).includes(text));
  const busyDisk = () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const unlink = vi.spyOn(fs.promises, 'unlink').mockImplementation(async () => {
      throw Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' });
    });
    return { log, free: () => unlink.mockRestore() };
  };

  describe('with the account', () => {
    it('goes from the disk, from every table, from the invite and from what friends see', async () => {
      const key = await setPicture(w.ben);
      const invite = await w.invite(w.ben);
      const pushes = w.phones([w.ana, w.cleo]);
      const post = await w.post(w.ana, { type: 'discussion', text: 'Hi' });
      await w.comment(w.ben, post, 'Hello @ana and @cleo'); // notifications with his name, in the list and on the phones
      await vi.waitFor(() => expect(pushes.length).toBeGreaterThanOrEqual(2));
      expect(tablesWith(key).sort()).toEqual(['media_objects', 'users']); // the only places that ever know it
      expect(JSON.stringify(pushes)).not.toContain(key);

      const [heard] = await w.liveDuring([w.ana], () =>
        w.call(w.ben, 'post', '/api/account/delete').send({ password: PASSWORD }).expect(200)
      );

      expect(heard.map((e) => e.type)).toContain('circle.disconnected'); // so that open apps drop the person
      expect([w.isGone(key), tablesWith(key), inMedia()]).toEqual([true, [], []]);
      await w.call(w.ana, 'get', `/media/${key}`).expect(404);
      await request(w.srv.app).get(`/api/nfc/invites/${invite}/avatar`).expect(404);
      await request(w.srv.app).get(`/api/nfc/invites/${invite}`).expect(404);
      expect(JSON.stringify([await friendsOf(w.ana), await w.activity(w.ana)])).not.toContain(key);
    });

    it('waits on the list when the disk is busy, and nobody can open it meanwhile', async () => {
      const key = await setPicture(w.ben);
      const disk = busyDisk();
      await w.call(w.ben, 'post', '/api/account/delete').send({ password: PASSWORD }).expect(200);
      expect([w.onDisk(key), tablesWith(key)]).toEqual([true, ['media_removals']]);
      await w.call(w.ana, 'get', `/media/${key}`).expect(404);

      disk.free();
      await w.srv.close();
      w.srv = createBitsServer({ dataDir: w.dir, pushOffline: true });
      await vi.waitFor(() => expect([w.onDisk(key), tablesWith(key)]).toEqual([false, []]));
    });
  });

  describe('for a new one, or for initials', () => {
    const ways: Array<[string, () => Promise<number>]> = [
      ['replaced', async () => (await put(w.ben, 'new')).status],
      ['removed', async () => (await w.call(w.ben, 'delete', '/api/profile/avatar')).status],
    ];

    it.each(ways)('waits on the list when the disk is busy: %s', async (_what, change) => {
      const old = await setPicture(w.ben, 'old');
      const disk = busyDisk();
      expect(await change()).toBe(200);
      expect(await pictureOf(w.ben)).not.toBe(`/media/${old}`);
      expect([w.onDisk(old), tablesWith(old)]).toEqual([true, ['media_removals']]);
      await w.call(w.ana, 'get', `/media/${old}`).expect(404);
      const logged = disk.log.mock.calls.flat().join(' ');
      expect(logged).toContain('[bits] Could not remove a deleted file, will try again: Error EBUSY');
      expect(logged).not.toContain(old);

      disk.free();
      await w.srv.close();
      w.srv = createBitsServer({ dataDir: w.dir, pushOffline: true });
      await vi.waitFor(() => expect([w.onDisk(old), tablesWith(old)]).toEqual([false, []]));
    });

    it.each(ways)('stays as it was when the database cannot change it: %s', async (_what, change) => {
      const old = await setPicture(w.ben, 'old');
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      // The last step of the change. Everything before it has to be undone
      w.srv.db.exec("CREATE TRIGGER not_now BEFORE DELETE ON media_objects BEGIN SELECT RAISE(ABORT, 'secret reason'); END");
      const [heard] = await w.liveDuring([w.ana], async () => expect(await change()).toBe(500));

      expect(heard).toEqual([]); // nothing changed, so nobody is told that it did
      expect([await pictureOf(w.ben), inMedia(), w.count('media_objects')]).toEqual([`/media/${old}`, [old], 1]);
      expect(w.count('media_removals')).toBe(0);
      await w.call(w.ana, 'get', `/media/${old}`).expect(200);
      const logged = log.mock.calls.flat().join(' ');
      expect(logged).toMatch(/\/api\/profile\/avatar: 500 Error ERR_SQLITE_ERROR/); // the reason is in the log
      expect(logged).not.toContain('secret reason');
    });

    it.each([
      ['the account was deleted', (who: Person) => w.call(who, 'post', '/api/account/delete').send({ password: PASSWORD }).expect(200)],
      ['this phone was signed out', (who: Person) => w.call(who, 'post', '/api/auth/logout').expect(200)],
    ])('is not saved any more when %s meanwhile', async (_what, end) => {
      const save = w.srv.storage.saveVerifiedMedia.bind(w.srv.storage);
      vi.spyOn(w.srv.storage, 'saveVerifiedMedia').mockImplementation(async (...file) => {
        const saved = await save(...file);
        await end(w.ben);
        return saved;
      });
      const res = await put(w.ben);
      expect([res.status, res.body]).toEqual([401, { error: 'Authentication required' }]);
      expect([inMedia(), w.count('media_objects'), w.count('media_removals')]).toEqual([[], 0, 0]);
    });
  });

  describe('when the password changes, because somebody may have a copy of the cookie', () => {
    const NEXT = 'A new one 1';
    const oneMoment = [409, { error: 'One moment. Please try again.', code: 'answer-outstanding' }];
    const change = (who: Person) =>
      w
        .call(who, 'post', '/api/auth/password')
        .send({ currentPassword: PASSWORD, newPassword: NEXT, attemptId: crypto.randomUUID() })
        .expect(200);

    it('one that is being saved with the old cookie is not saved, and this phone can send it again', async () => {
      const old = await setPicture(w.ben, 'mine');
      const save = w.srv.storage.saveVerifiedMedia.bind(w.srv.storage);
      let phone = w.ben;
      vi.spyOn(w.srv.storage, 'saveVerifiedMedia').mockImplementationOnce(async (...file) => {
        const saved = await save(...file);
        phone = { ...w.ben, cookies: cookiesOf(await change(w.ben)) };
        return saved;
      });
      const res = await put({ ...w.ben }, 'from a copy');
      expect([res.status, res.body]).toEqual(oneMoment);
      expect([inMedia(), w.count('media_objects'), w.count('media_removals')]).toEqual([[old], 1, 0]);

      const sentAgain = await setPicture(phone, 'from this phone');
      expect(inMedia()).toEqual([sentAgain]);
    });

    it('the old cookie changes nothing any more, and a link made with it shows no picture', async () => {
      const key = await setPicture(w.ben);
      const copy = { ...w.ben };
      const link = await w.invite(copy);
      const phone = { ...w.ben, cookies: cookiesOf(await change(w.ben)) };
      const all = async () =>
        Promise.all([put(copy), w.call(copy, 'delete', '/api/profile/avatar'), w.call(copy, 'get', '/api/profile/avatar'), w.call(copy, 'get', `/media/${key}`)]);
      for (const res of await all()) expect([res.status, res.body]).toEqual(oneMoment);
      expect(await pictureOf(phone)).toBe(`/media/${key}`); // the new cookie is in use, so the old one opens nothing
      // For a minute after the change, 409 keeps late in-flight requests from signing this phone out; after that, 401
      const me = await w.call(copy, 'get', '/api/auth/me');
      expect([me.status, me.body]).toEqual(oneMoment);
      for (const res of await all()) expect([res.status, res.body]).toEqual(oneMoment);
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 });
      for (const res of [...(await all()), await w.call(copy, 'get', '/api/auth/me')]) {
        expect([res.status, res.body]).toEqual([401, { error: 'Authentication required' }]);
      }
      await request(w.srv.app).get(`/api/nfc/invites/${link}/avatar`).expect(404);
      expect(inMedia()).toEqual([key]);
    });
  });

  describe('from somebody who is not a friend any more', () => {
    const remove = (who: Person, friend: Person) => w.call(who, 'delete', `/api/circle/${friend.id}`).expect(200);
    const ask = async (who: Person, key: string) => {
      const res = await w.call(who, 'get', `/media/${key}`);
      return [res.status, res.body];
    };

    it('is gone at once, and the old address says the same whether there is a newer picture or not', async () => {
      const key = await setPicture(w.ben);
      const [status] = await ask(w.cleo, key);
      expect(status).toBe(200);
      await remove(w.ben, w.cleo);

      const after = await ask(w.cleo, key);
      expect(after).toEqual([404, { error: 'Media not found' }]);
      expect(await ask(w.cleo, `${crypto.randomBytes(16).toString('hex')}.jpg`)).toEqual(after); // one that never was
      expect((await friendsOf(w.cleo)).map((f: { handle: string }) => f.handle)).toEqual(['ana']);
      expect((await ask(w.ana, key))[0]).toBe(200);

      await setPicture(w.ben, 'new');
      expect(await ask(w.cleo, key)).toEqual(after);
      await w.call(w.ben, 'delete', '/api/profile/avatar').expect(200);
      expect(await ask(w.cleo, key)).toEqual(after);
    });

    it('does not come back through an invite from before', async () => {
      await setPicture(w.ben);
      const before = await w.invite(w.ben);
      const preview = (who: Person) => w.call(who, 'get', `/api/nfc/invites/${before}`).expect(200);
      const picture = (who: Person) => w.call(who, 'get', `/api/nfc/invites/${before}/avatar`);
      expect((await preview(w.cleo)).body.inviter.avatarUrl).toBeDefined();
      await picture(w.cleo).expect(200);

      await remove(w.ben, w.cleo);
      expect((await preview(w.cleo)).body.inviter).not.toHaveProperty('avatarUrl');
      await picture(w.cleo).expect(404);
      expect((await preview(w.dan)).body.inviter.avatarUrl).toBeDefined(); // for anybody else it still works
      await picture(w.dan).expect(200);
    });
  });

  it('is not shown any more by an invite that was cancelled', async () => {
    await setPicture(w.ben);
    const code = await w.invite(w.ben);
    await request(w.srv.app).get(`/api/nfc/invites/${code}/avatar`).expect(200);
    await w.call(w.ben, 'delete', `/api/nfc/invites/${code}`).expect(200);
    await request(w.srv.app).get(`/api/nfc/invites/${code}/avatar`).expect(404);
    await request(w.srv.app).get(`/api/nfc/invites/${code}`).expect(404);
  });
});
