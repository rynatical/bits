import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cookiesOf, PASSWORD, Person, World } from './world.ts';

const ANDROID =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36';

describe('Your account', () => {
  let w: World;
  beforeEach(async () => {
    w = await World.create();
  });
  afterEach(() => {
    vi.useRealTimers();
    return w.close();
  });

  const isSignedIn = async (who: Person) => (await w.call(who, 'get', '/api/auth/me')).status === 200;
  const canSignIn = async (handle: string, password: string) =>
    (await request(w.srv.app).post('/api/auth/login').send({ handle, password })).status === 200;

  const addressOf = (device: string) => `https://web.push.apple.com/${device}-0123456789`;
  const PHONE = { pushEndpoint: addressOf('phone') }; // the app says which device it is on
  /** Turns on notifications for the device this person is signed in on. */
  const turnOnPush = (who: Person, name: string) =>
    w
      .call(who, 'post', '/api/push/subscribe')
      .send({
        endpoint: addressOf(name),
        keys: {
          p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
          auth: 'tBHItJI5svbpez7KI4CCXg',
        },
        label: name,
      })
      .expect(200);
  const pushDevices = () =>
    (w.srv.db.prepare('SELECT label FROM push_subscriptions ORDER BY label').all() as { label: string }[]).map(
      (d) => d.label
    );

  describe('display name', () => {
    it('changes it everywhere, and tells the circle', async () => {
      const [ben, dan] = await w.liveDuring([w.ben, w.dan], async () => {
        const res = await w.call(w.ana, 'patch', '/api/profile').send({ displayName: '  Ana   Maria ' }).expect(200);
        expect(res.body.user).toMatchObject({ displayName: 'Ana Maria', firstName: 'Ana', initials: 'AM' });
      });
      expect(ben).toEqual([{ type: 'profile.updated', payload: { userId: w.ana.id } }]);
      expect(dan).toEqual([]);
      const circle = await w.call(w.ben, 'get', '/api/circle').expect(200);
      expect(circle.body.friends.map((f: { displayName: string }) => f.displayName)).toContain('Ana Maria');
    });

    it('never keeps characters that turn the text around it, at sign-up and later', async () => {
      const trick = 'Ana\u202e gnp.\u2066x\u2069\u202a\u202b\u202c\u202d\u2067\u2068\nHost';
      const eva = await request(w.srv.app)
        .post('/api/auth/register')
        .send({ handle: 'eva', displayName: trick, password: PASSWORD, inviteCode: await w.invite(w.ben) })
        .expect(201);
      expect(eva.body.user.displayName).toBe('Ana gnp. x Host');
      const saved = await w.call(w.ben, 'patch', '/api/profile').send({ displayName: trick }).expect(200);
      expect(saved.body.user.displayName).toBe('Ana gnp. x Host');
    });

    it('refuses an empty name, and leaves the name alone when only the bio changes', async () => {
      await w.call(w.ana, 'patch', '/api/profile').send({ displayName: '   ' }).expect(400);
      const bio = await w.call(w.ben, 'patch', '/api/profile').send({ bio: 'Hi' }).expect(200);
      expect(bio.body.user).toMatchObject({ displayName: 'Ben Friend', bio: 'Hi' });
      await w.call(null, 'patch', '/api/profile').send({ displayName: 'X' }).expect(401);
    });
  });

  describe('password', () => {
    const change = (who: Person | null, currentPassword: unknown, newPassword: unknown) =>
      w.call(who, 'post', '/api/auth/password').send({ currentPassword, newPassword, ...PHONE });

    it('needs the current one, signs out the other devices and keeps this one', async () => {
      const tablet = await w.signInAgain(w.ben);
      await turnOnPush(w.ben, 'phone');
      await turnOnPush(tablet, 'tablet');

      const wrong = await change(w.ben, 'not it', 'A whole new one').expect(403);
      expect(wrong.body.code).toBe('WRONG_PASSWORD');
      await change(w.ben, PASSWORD, 'short').expect(400);
      await change(null, PASSWORD, 'A whole new one').expect(401);
      expect(await isSignedIn(tablet)).toBe(true);

      const changed = await change(w.ben, PASSWORD, 'A whole new one').expect(200);
      expect(changed.body).toEqual({
        ok: true,
        signedOut: 1,
        invitesCancelled: 2,
        waitingCancelled: 0,
        recoveryCode: expect.stringMatching(/^BITS(-[A-Z2-9]{4}){4}$/),
      });
      expect(changed.headers['cache-control']).toContain('no-store');

      expect(await isSignedIn(w.ben)).toBe(true);
      expect(await isSignedIn(tablet)).toBe(false);
      expect(pushDevices()).toEqual(['phone']);
      expect(await canSignIn('ben', PASSWORD)).toBe(false);
      expect(await canSignIn('ben', 'A whole new one')).toBe(true);
    });

    it('makes the recovery code worthless, whoever has it, and brings a new one', async () => {
      const recover = (recoveryCode: string, newPassword: string) =>
        w.call(null, 'post', '/api/auth/recover').send({ handle: 'ben', recoveryCode, newPassword });
      const makeCode = async (who: Person) =>
        (await w.call(who, 'post', '/api/auth/recovery-code').send({ password: PASSWORD }).expect(200)).body.recoveryCode;
      const theirs = await makeCode(await w.signInAgain(w.ben));
      const { recoveryCode } = (await change(w.ben, PASSWORD, 'A whole new one').expect(200)).body;

      await recover(theirs, 'Taken over 1').expect(401);
      expect(await canSignIn('ben', 'A whole new one')).toBe(true);
      await recover(recoveryCode, 'Back again 1').expect(200);
    });

    it('leaves an account without a recovery code without one', async () => {
      w.srv.db.prepare("UPDATE users SET recovery_code_hash = '' WHERE id = ?").run(w.ben.id);
      const { body } = await change(w.ben, PASSWORD, 'A whole new one').expect(200);
      expect(body).not.toHaveProperty('recoveryCode');
      expect(w.srv.db.prepare('SELECT recovery_code_hash AS h FROM users WHERE id = ?').get(w.ben.id)).toEqual({ h: '' });
    });

    it('gives this device a new sign-in, so that a copy of its cookie is worthless', async () => {
      await turnOnPush(w.ben, 'phone');
      const copy = { ...w.ben };
      const before = (await w.call(w.ben, 'get', '/api/auth/sessions').expect(200)).body.sessions;

      await change(w.ben, PASSWORD, 'A whole new one').expect(200);

      expect(w.ben.cookies[0]).toMatch(/HttpOnly.*SameSite=Lax.*Max-Age=2592000/);
      expect(await isSignedIn(copy)).toBe(false);
      for (const [method, url] of [['get', '/api/feed'], ['get', '/api/live'], ['post', '/api/nfc/invites'], ['get', '/api/auth/sessions']] as const) {
        expect((await w.call(copy, method, url)).status).toBeGreaterThanOrEqual(400);
      }
      // For its owner it is still the same device, with its notifications
      const after = (await w.call(w.ben, 'get', '/api/auth/sessions').expect(200)).body.sessions;
      expect(after).toEqual([{ ...before[0], id: expect.any(String), lastSeenAt: expect.any(Number) }]);
      expect(after[0].id).not.toBe(before[0].id);
      await w.call(w.ben, 'delete', '/api/auth/sessions').send(PHONE).expect(200);
      expect(pushDevices()).toEqual(['phone']);
    });

    it('does not sign the app out that asks for news with the old cookie while the answer is on its way', async () => {
      const copy = { ...w.ben };
      await change(w.ben, PASSWORD, 'A whole new one').expect(200);
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
      // 401 means signed out to the app. This one gets nothing either, but is asked to try again.
      const early = await w.call(copy, 'get', '/api/live');
      expect([early.status, early.body]).toEqual([409, { error: 'One moment. Please try again.', code: 'answer-outstanding' }]);
      await w.call(w.ben, 'get', '/api/live').expect(200);
      vi.advanceTimersByTime(61_000);
      await w.call(copy, 'get', '/api/live').expect(401);
      await w.call(w.ben, 'get', '/api/live').expect(200);
    });

    it('stops guessing: one limit for everything that asks for the password', async () => {
      for (let i = 0; i < 4; i++) await change(w.ben, 'guess', 'A whole new one').expect(403);
      for (let i = 0; i < 3; i++) {
        await w.call(w.ben, 'post', '/api/auth/recovery-code').send({ password: 'guess' }).expect(403);
        await w.call(w.ben, 'post', '/api/account/delete').send({ password: 'guess' }).expect(403);
      }
      const limited = await change(w.ben, PASSWORD, 'A whole new one').expect(429);
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
      await w.call(w.ben, 'post', '/api/auth/recovery-code').send({ password: PASSWORD }).expect(429);
      await w.call(w.ben, 'post', '/api/account/delete').send({ password: PASSWORD }).expect(429);
      await change(w.cleo, PASSWORD, 'A whole new one').expect(200); // other people are not held up
    });
  });

  describe('open invites, when somebody else may have had the account', () => {
    const invitedBy = async (who: Person) => {
      const waiting = await w.invite(who);
      const res = await w
        .call(null, 'post', '/api/waitlist')
        .send({ appleIdEmail: `friend-of-${who.handle}@example.com`, inviteCode: waiting })
        .expect(201);
      return { code: await w.invite(who), waitlistClaimToken: res.body.claimToken as string };
    };
    const signUp = (handle: string, way: object) =>
      w.call(null, 'post', '/api/auth/register').send({ handle, displayName: 'New', password: PASSWORD, ...way });

    it.each([
      [
        'the password is changed',
        async () => {
          const res = await w
            .call(w.ben, 'post', '/api/auth/password')
            .send({ currentPassword: PASSWORD, newPassword: 'A new one 1' })
            .expect(200);
          expect(res.body).toMatchObject({ ok: true, signedOut: 1, invitesCancelled: 4, waitingCancelled: 1 });
        },
      ],
      [
        'the recovery code is used',
        async () => {
          const made = await w.call(w.ben, 'post', '/api/auth/recovery-code').send({ password: PASSWORD }).expect(200);
          const res = await w
            .call(null, 'post', '/api/auth/recover')
            .send({ handle: 'ben', recoveryCode: made.body.recoveryCode, newPassword: 'A new one 1' })
            .expect(200);
          expect(res.body).toMatchObject({ signedOut: 2, invitesCancelled: 4, waitingCancelled: 1 });
        },
      ],
    ])('all end once %s, so nobody joins the circle with one from before', async (_what, secure) => {
      const thief = await w.signInAgain(w.ben);
      const bens = await invitedBy(thief);
      const anas = await invitedBy(w.ana);
      await secure();

      await w.call(null, 'get', `/api/nfc/invites/${bens.code}`).expect(404);
      await w.call(w.dan, 'post', `/api/nfc/invites/${bens.code}/accept`).expect(404);
      expect((await signUp('eva', { inviteCode: bens.code })).status).toBe(403);
      expect((await signUp('finn', { waitlistClaimToken: bens.waitlistClaimToken })).status).toBe(403);

      // Those of others still work, and so does a new one
      expect((await signUp('gus', { waitlistClaimToken: anas.waitlistClaimToken })).body.connectedWith.handle).toBe('ana');
      expect((await signUp('hana', { inviteCode: anas.code })).body.connectedWith.handle).toBe('ana');
      const again = await w.call(null, 'post', '/api/auth/login').send({ handle: 'ben', password: 'A new one 1' }).expect(200);
      const code = await w.invite({ ...w.ben, cookies: cookiesOf(again) });
      expect((await signUp('iris', { inviteCode: code })).body.connectedWith.handle).toBe('ben');
    });

    it('stay when only one device is signed out', async () => {
      await w.signInAgain(w.ben);
      const code = await w.invite(w.ben);
      const { sessions } = (await w.call(w.ben, 'get', '/api/auth/sessions').expect(200)).body;
      await w.call(w.ben, 'delete', `/api/auth/sessions/${sessions[1].id}`).expect(200);
      await w.call(null, 'get', `/api/nfc/invites/${code}`).expect(200);
    });
  });

  describe('recovery code', () => {
    it('makes a new one for the right password, and the old one stops working once the new one is saved', async () => {
      const reg = await request(w.srv.app)
        .post('/api/auth/register')
        .send({ handle: 'eva', displayName: 'Eva', password: PASSWORD, inviteCode: await w.invite(w.ana) })
        .expect(201);
      const eva = { id: reg.body.user.id, handle: 'eva', cookies: cookiesOf(reg) };
      const recover = (recoveryCode: string) =>
        request(w.srv.app).post('/api/auth/recover').send({ handle: 'eva', recoveryCode, newPassword: 'Recovered 123' });

      await w.call(eva, 'post', '/api/auth/recovery-code').send({ password: 'nope' }).expect(403);
      await w.call(null, 'post', '/api/auth/recovery-code').send({ password: PASSWORD }).expect(401);
      const res = await w.call(eva, 'post', '/api/auth/recovery-code').send({ password: PASSWORD }).expect(200);
      expect(res.body.recoveryCode).toMatch(/^BITS(-[A-Z2-9]{4}){4}$/);
      expect(res.headers['cache-control']).toContain('no-store');
      expect(await isSignedIn(eva)).toBe(true);

      await w.call(eva, 'post', '/api/auth/recovery-code/saved').send({ recoveryCode: res.body.recoveryCode }).expect(200);
      await recover(reg.body.recoveryCode).expect(401);
      await recover(res.body.recoveryCode).expect(200);
    });
  });

  describe('signed-in devices', () => {
    const devices = async (who: Person) => (await w.call(who, 'get', '/api/auth/sessions').expect(200)).body.sessions;

    it('lists them by name with this one marked, and never shows a secret', async () => {
      const android = await w.signInAgain(w.ben, ANDROID);
      const list = await devices(android);

      expect(list).toHaveLength(2);
      expect(list[0]).toEqual({
        id: expect.stringMatching(/^[a-f0-9]{16}$/),
        name: 'Chrome on Android',
        current: true,
        createdAt: expect.any(Number),
        lastSeenAt: expect.any(Number),
      });
      expect(list[1].current).toBe(false);
      await w.call(null, 'get', '/api/auth/sessions').expect(401);
    });

    it('leaves out a sign-in whose time is over, also before it is cleared away', async () => {
      const tablet = await w.signInAgain(w.ben);
      const [, { id }] = await devices(w.ben);
      w.srv.db.prepare('UPDATE sessions SET expires_at = ? WHERE substr(token_hash, 1, 16) = ?').run(Date.now() - 1, id);
      expect((await devices(w.ben)).map((d: { current: boolean }) => d.current)).toEqual([true]);
      expect(w.count('sessions', 'user_id = ?', w.ben.id)).toBe(2);
      expect(await isSignedIn(tablet)).toBe(false);
    });

    it('names the devices of people who signed in before this version', async () => {
      w.srv.db
        .prepare('UPDATE sessions SET device_label = ? WHERE user_id = ?')
        .run('Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebK', w.ben.id);
      expect((await devices(w.ben))[0].name).toBe('iPhone');
    });

    it('signs out one, with its notifications, and not one of somebody else', async () => {
      const tablet = await w.signInAgain(w.ben);
      await turnOnPush(w.ben, 'phone');
      await turnOnPush(tablet, 'tablet');
      const other = (await devices(w.ben)).find((d: { current: boolean }) => !d.current);

      const notMine = await w.call(w.ana, 'delete', `/api/auth/sessions/${other.id}`).expect(404);
      const missing = await w.call(w.ana, 'delete', '/api/auth/sessions/0123456789abcdef').expect(404);
      expect(notMine.body).toEqual(missing.body);
      await w.call(null, 'delete', `/api/auth/sessions/${other.id}`).expect(401);
      expect(await isSignedIn(tablet)).toBe(true);

      await w.call(w.ben, 'delete', `/api/auth/sessions/${other.id}`).expect(200, { ok: true });
      expect(await isSignedIn(tablet)).toBe(false);
      expect(await isSignedIn(w.ben)).toBe(true);
      expect(pushDevices()).toEqual(['phone']);
    });

    it('signs out all others at once, also devices that turned on notifications before this version', async () => {
      const tablet = await w.signInAgain(w.ben);
      const laptop = await w.signInAgain(w.ben);
      const copy = { ...w.ben }; // a cookie taken from this very device is somebody else's device too
      await turnOnPush(w.ben, 'phone');
      await turnOnPush(tablet, 'tablet');
      w.srv.db.prepare("UPDATE push_subscriptions SET session_hash = NULL WHERE label = 'tablet'").run();

      await w.call(w.ben, 'delete', '/api/auth/sessions').send(PHONE).expect(200, { ok: true, signedOut: 2, invitesCancelled: 2, waitingCancelled: 0 });

      expect([await isSignedIn(w.ben), await isSignedIn(tablet), await isSignedIn(laptop)]).toEqual([true, false, false]);
      expect(await isSignedIn(copy)).toBe(false);
      expect(pushDevices()).toEqual(['phone']);
      expect(await isSignedIn(w.ana)).toBe(true);
    });

    it('stops notifications on a phone that signs out or is signed out by a password reset', async () => {
      const tablet = await w.signInAgain(w.ben);
      await turnOnPush(w.ben, 'phone');
      await turnOnPush(tablet, 'tablet');
      await w.call(tablet, 'post', '/api/auth/logout').expect(200);
      expect(pushDevices()).toEqual(['phone']);

      const code = await w.call(w.ben, 'post', '/api/auth/recovery-code').send({ password: PASSWORD }).expect(200);
      await request(w.srv.app)
        .post('/api/auth/recover')
        .send({ handle: 'ben', recoveryCode: code.body.recoveryCode, newPassword: 'Recovered 123' })
        .expect(200);
      expect(pushDevices()).toEqual([]);
    });

    it('keeps people who use bits signed in: opening the app starts the 30 days again', async () => {
      const day = 24 * 3600_000;
      const setEnd = (at: number) =>
        w.srv.db.prepare('UPDATE sessions SET expires_at = ? WHERE user_id = ?').run(at, w.ben.id);
      const end = () =>
        (w.srv.db.prepare('SELECT expires_at FROM sessions WHERE user_id = ?').get(w.ben.id) as { expires_at: number })
          .expires_at;

      setEnd(Date.now() + 3 * day);
      const res = await w.call(w.ben, 'get', '/api/auth/me').expect(200);
      expect(end()).toBeGreaterThan(Date.now() + 29 * day);
      expect(cookiesOf(res)[0].split(';')[0]).toBe(w.ben.cookies[0].split(';')[0]); // same session, later end
      expect(cookiesOf(res)[0]).toMatch(/HttpOnly/);

      // Not on every request
      expect(cookiesOf(await w.call(w.ben, 'get', '/api/auth/me').expect(200))).toBeUndefined();
      // And an ended session stays ended
      setEnd(Date.now() - 1);
      expect(await isSignedIn(w.ben)).toBe(false);
    });
  });

  describe('deleting the account', () => {
    const remove = (who: Person | null, password: unknown) =>
      w.call(who, 'post', '/api/account/delete').send({ password });

    it('needs the password, and the only admin cannot do it', async () => {
      await remove(w.ben, 'wrong').expect(403);
      await remove(w.ben, undefined).expect(403);
      await remove(null, PASSWORD).expect(401);
      const admin = await remove(w.ana, PASSWORD).expect(409);
      expect(admin.body.code).toBe('ONLY_ADMIN');
      expect(w.count('users')).toBe(4);

      w.srv.db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(w.cleo.id);
      await remove(w.ana, PASSWORD).expect(200);
      expect(w.count('users')).toBe(3);
    });

    it('removes everything the person shared, with all files, and nothing of anybody else', async () => {
      const gone: string[] = [];
      const stays: string[] = [];
      const file = async (who: Person, kind: 'photo' | 'video' | 'audio', into: string[]) => {
        const key = await w.upload(who, kind);
        into.push(key);
        return key;
      };
      // Ben's own things, one upload that never became a post included
      await file(w.ben, 'photo', gone);
      const bensPost = await w.post(w.ben, {
        type: 'video',
        mediaKey: await file(w.ben, 'photo', gone),
        videoKey: await file(w.ben, 'video', gone),
        videoEdit: { secondLayerUrl: `/media/${await file(w.ben, 'photo', gone)}` },
      });
      await w.post(w.ben, { type: 'discussion', voiceMemo: { audioKey: await file(w.ben, 'audio', gone), durationSec: 3 } });
      // What others said under his post goes with it
      await w.comment(w.ana, bensPost, { type: 'audio', audioKey: await file(w.ana, 'audio', gone), audioDurationSec: 3 });
      // Ben under somebody else's post
      const anasPost = await w.post(w.ana, { type: 'photo', mediaKey: await file(w.ana, 'photo', stays) });
      await w.comment(w.ben, anasPost, { type: 'audio', audioKey: await file(w.ben, 'audio', gone), audioDurationSec: 3 });
      const cleosComment = await w.comment(w.cleo, anasPost, 'Nice @ben');
      // A video reply by Cleo to Ben's post stays
      const cleosReply = await w.post(w.cleo, {
        type: 'video-reply',
        videoKey: await file(w.cleo, 'video', stays),
        replyingToPostId: bensPost,
      });
      // The Daily Prompt, both ways
      const promptId = await w.startPrompt();
      const bens = await w.answer(w.ben, promptId);
      const anas = await w.answer(w.ana, promptId);
      const toBen = await w.replyToAnswer(w.ana, bens.id);
      const byBen = await w.replyToAnswer(w.ben, anas.id);
      gone.push(bens.mediaKey, toBen.mediaKey, byBen.mediaKey);
      stays.push(anas.mediaKey);
      await turnOnPush(w.ben, 'phone');
      await w.invite(w.ben);
      w.srv.db
        .prepare(
          `INSERT INTO waitlist_signups (id, apple_id_email, claim_token_hash, status, joined_user_id, created_at, updated_at)
           VALUES ('wl_1', 'ben@example.com', 'x', 'joined', ?, 1, 1)`
        )
        .run(w.ben.id);

      const res = await remove(w.ben, PASSWORD).expect(200);

      expect(res.body).toEqual({ ok: true });
      expect(cookiesOf(res)[0]).toContain('Max-Age=0');
      expect(await isSignedIn(w.ben)).toBe(false);
      expect(await canSignIn('ben', PASSWORD)).toBe(false);
      for (const key of gone) expect(w.isGone(key)).toBe(true);
      for (const key of stays) expect(w.onDisk(key)).toBe(true);
      expect(fs.readdirSync(path.join(w.dir, 'media')).sort()).toEqual([...stays].sort());

      expect(await w.feedIds(w.ana)).toEqual([cleosReply, anasPost]);
      const comments = await w.call(w.ana, 'get', `/api/posts/${anasPost}/comments`).expect(200);
      expect(comments.body.comments.map((c: { id: string }) => c.id)).toEqual([cleosComment]);
      const reply = await w.call(w.ana, 'get', `/api/posts/${cleosReply}`).expect(200);
      expect(reply.body.post.replyingTo).toEqual({ originalInCircle: false });

      // No trace of the person in any table
      const tables = w.srv.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all() as { name: string }[];
      for (const { name } of tables) {
        const rows = JSON.stringify(w.srv.db.prepare(`SELECT * FROM ${name}`).all());
        expect([name, rows.includes(w.ben.id), rows.includes('ben@example.com')]).toEqual([name, false, false]);
      }
      expect((await w.activity(w.ana)).notifications.filter((n) => n.kind !== 'daily_prompt').map((n) => n.body)).toEqual([
        'Cleo Friend commented: "Nice @someone"',
      ]);
    });

    it('makes the person disappear for friends at once, and for nobody else', async () => {
      const [ana, dan] = await w.liveDuring([w.ana, w.dan], () => remove(w.cleo, PASSWORD).expect(200));
      expect(ana).toHaveLength(1);
      expect(ana[0].type).toBe('circle.disconnected');
      expect(Object.values(ana[0].payload).sort()).toEqual([w.ana.id, w.cleo.id].sort());
      expect(dan).toEqual([]);
      const circle = await w.call(w.ana, 'get', '/api/circle').expect(200);
      expect(circle.body.friends.map((f: { handle: string }) => f.handle)).toEqual(['ben']);
    });
  });
});
