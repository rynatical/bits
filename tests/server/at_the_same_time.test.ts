import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cookiesOf, holdNext, PASSWORD, Person, World } from './world.ts';

describe('Two things at the same time', () => {
  let w: World;
  beforeEach(async () => {
    w = await World.create();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    return w.close();
  });

  const isSignedIn = async (who: Person) => (await w.call(who, 'get', '/api/auth/me')).status === 200;
  const logIn = (password: string) => w.call(null, 'post', '/api/auth/login').send({ handle: 'ben', password });
  const change = (who: Person, newPassword: string, currentPassword = PASSWORD) =>
    w.call(who, 'post', '/api/auth/password').send({ currentPassword, newPassword });
  const newCode = async () =>
    (await w.call(w.ben, 'post', '/api/auth/recovery-code').send({ password: PASSWORD }).expect(200)).body
      .recoveryCode as string;
  const recover = (recoveryCode: string, newPassword: string) =>
    w.call(null, 'post', '/api/auth/recover').send({ handle: 'ben', recoveryCode, newPassword });

  describe('the password', () => {
    it('lets nobody in with the old one once it has changed, also when that sign-in had already begun', async () => {
      const check = holdNext(PASSWORD);
      const thief = logIn(PASSWORD).then((res) => res);
      await check.reached;
      await change(w.ben, 'A new one 1').expect(200);
      check.goOn();

      const res = await thief;
      expect([res.status, res.headers['set-cookie']]).toEqual([401, undefined]);
      expect(w.count('sessions', 'user_id = ?', w.ben.id)).toBe(1);
      expect(await isSignedIn(w.ben)).toBe(true);
    });

    it('changed on two devices: the first one wins and stays signed in, the other one is signed out', async () => {
      const tablet = await w.signInAgain(w.ben);
      const slow = holdNext('From the tablet');
      const second = change(tablet, 'From the tablet').then((res) => res);
      await slow.reached;
      await change(w.ben, 'From the phone').expect(200);
      slow.goOn();

      expect((await second).status).toBe(401);
      expect([await isSignedIn(w.ben), await isSignedIn(tablet)]).toEqual([true, false]);
      expect((await logIn('From the tablet')).status).toBe(401);
      expect((await logIn('From the phone')).status).toBe(200);
    });

    it('sent twice from one device: the first one counts, and the device stays signed in', async () => {
      const slow = holdNext('Second tap');
      const second = change(w.ben, 'Second tap').then((res) => res);
      await slow.reached;
      await change(w.ben, 'First tap').expect(200);
      slow.goOn();

      expect((await second).body).toEqual({ error: 'That password is not right', code: 'WRONG_PASSWORD' });
      expect(await isSignedIn(w.ben)).toBe(true);
      expect((await logIn('Second tap')).status).toBe(401);
      expect((await logIn('First tap')).status).toBe(200);
    });

    it('does not change any more from a device that was signed out meanwhile', async () => {
      const stolen = await w.signInAgain(w.ben);
      const slow = holdNext('Taken over');
      const attempt = change(stolen, 'Taken over').then((res) => res);
      await slow.reached;
      await w.call(w.ben, 'delete', '/api/auth/sessions').expect(200);
      slow.goOn();

      expect((await attempt).status).toBe(401);
      expect((await logIn(PASSWORD)).status).toBe(200);
    });

    it('is the one from the recovery code, when both happen at once', async () => {
      const code = await newCode();
      const slow = holdNext('From the phone');
      const attempt = change(w.ben, 'From the phone').then((res) => res);
      await slow.reached;
      await recover(code, 'From the code').expect(200);
      slow.goOn();

      expect((await attempt).status).toBe(401);
      expect((await logIn('From the phone')).status).toBe(401);
      expect((await logIn('From the code')).status).toBe(200);
    });
  });

  describe('the recovery code', () => {
    it('works once, also when it is sent twice at once', async () => {
      const code = await newCode();
      const slow = holdNext('Second one');
      const second = recover(code, 'Second one').then((res) => res);
      await slow.reached;
      const first = await recover(code, 'First one').expect(200);
      slow.goOn();

      const late = await second;
      expect([late.status, late.headers['set-cookie']]).toEqual([401, undefined]);
      expect(await isSignedIn({ ...w.ben, cookies: cookiesOf(first) })).toBe(true);
      expect((await logIn('Second one')).status).toBe(401);
      await recover(first.body.recoveryCode, 'With the next code').expect(200);
    });

    it('is never shown when it does not work: of two made at once only one is', async () => {
      const held = holdNext(PASSWORD);
      const ask = () => w.call(w.ben, 'post', '/api/auth/recovery-code').send({ password: PASSWORD });
      const slow = ask().then((res) => res);
      await held.reached;
      const { recoveryCode } = (await ask().expect(200)).body;
      held.goOn();

      const late = await slow;
      expect([late.status, late.body]).toEqual([409, { error: 'A new recovery code was made just now. Use that one, or try again.' }]);
      await recover(recoveryCode, 'Back again 1').expect(200);
    });

    it('is not made for a device that was signed out meanwhile', async () => {
      const code = await newCode();
      const stolen = await w.signInAgain(w.ben);
      const held = holdNext(PASSWORD);
      const attempt = w.call(stolen, 'post', '/api/auth/recovery-code').send({ password: PASSWORD }).then((res) => res);
      await held.reached;
      await change(w.ben, 'A new one 1').expect(200);
      held.goOn();

      const res = await attempt;
      expect([res.status, res.body.recoveryCode]).toEqual([401, undefined]);
      await recover(code, 'Still mine 1').expect(200);
    });
  });

  it('does not delete an account from a device that was signed out meanwhile', async () => {
    const stolen = await w.signInAgain(w.ben);
    const held = holdNext(PASSWORD);
    const attempt = w.call(stolen, 'post', '/api/account/delete').send({ password: PASSWORD }).then((res) => res);
    await held.reached;
    await change(w.ben, 'A new one 1').expect(200);
    held.goOn();
    expect((await attempt).status).toBe(401);
    expect(await isSignedIn(w.ben)).toBe(true);
  });

  describe('signing up', () => {
    const signUp = (handle: string, inviteCode: string) =>
      w.call(null, 'post', '/api/auth/register').send({ handle, displayName: 'New', password: `I am ${handle}`, inviteCode });

    it.each([
      ['cancelled', (code: string) => w.call(w.ben, 'delete', `/api/nfc/invites/${code}`).expect(200)],
      ['used up', (code: string) => w.srv.db.prepare('UPDATE nfc_invites SET uses = max_uses WHERE code = ?').run(code)],
    ])('makes no account without friends when the invite is %s in between', async (_what, end) => {
      const code = await w.invite(w.ben);
      const slow = holdNext('I am nora');
      const attempt = signUp('nora', code).then((res) => res);
      await slow.reached;
      await end(code);
      slow.goOn();

      expect((await attempt).status).toBe(403);
      expect(w.count('users', "handle = 'nora'")).toBe(0);
    });

    it('lets only one person be the first one, who runs the server', async () => {
      w.srv.db.exec('DELETE FROM users');
      const slow = holdNext('I am nora');
      const attempt = signUp('nora', '').then((res) => res);
      await slow.reached;
      expect((await signUp('omar', '').expect(201)).body.user.role).toBe('admin');
      slow.goOn();
      expect((await attempt).status).toBe(403);
    });
  });

  it('takes a comment or a reply either before a post is deleted, or not at all', async () => {
    const talk = await w.post(w.ana, { type: 'discussion', voiceMemo: { audioKey: await w.upload(w.ana, 'audio'), durationSec: 2 } });
    const comment = () => w.call(w.ben, 'post', `/api/posts/${talk}/comments`).send({ type: 'text', text: 'Hi' });
    let filesMayGo = () => {};
    const held = new Promise<void>((done) => (filesMayGo = done));
    const deleteMedia = w.srv.storage.deleteMedia.bind(w.srv.storage);
    vi.spyOn(w.srv.storage, 'deleteMedia').mockImplementation(async (key) => {
      await held;
      await deleteMedia(key);
    });

    const before = await comment();
    const deleting = w.call(w.ana, 'delete', `/api/posts/${talk}`).then((res) => res.status);
    await vi.waitFor(() => expect(w.srv.storage.deleteMedia).toHaveBeenCalled());
    const between = await comment();
    filesMayGo();

    expect([before.status, await deleting, between.status, (await comment()).status]).toEqual([201, 200, 404, 404]);
    expect([w.count('comments'), w.count('notifications'), w.count('media_objects')]).toEqual([0, 0, 0]);
  });
});
