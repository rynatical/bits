import crypto from 'node:crypto';
import type request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rememberReplaced, stillOpens } from '../../server/replacedTokens.ts';
import { cookiesOf, holdNext, PASSWORD, Person, World } from './world.ts';

const NEXT = 'A new one 1';
const MINUTE = 60_000;
const ENDPOINT = 'https://web.push.apple.com/mine';
const PUSH_KEYS = {
  p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
  auth: 'tBHItJI5svbpez7KI4CCXg',
};

describe('When the answer gets lost on its way and the app sends the same again', () => {
  let w: World;
  let attemptId: string;
  beforeEach(async () => {
    w = await World.create();
    attemptId = crypto.randomUUID();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    return w.close();
  });

  /** The server did it, but this phone never hears about it: it keeps the cookie it had. */
  const unheard = async (who: Person, send: (who: Person) => request.Test): Promise<request.Response> => send({ ...who });
  const later = (ms: number) => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ms });
  const statusOf = async (who: Person | null, url = '/api/live') => (await w.call(who, 'get', url)).status;
  const logIn = async (handle: string, password: string) =>
    (await w.call(null, 'post', '/api/auth/login').send({ handle, password })).status;
  const recover = async (handle: string, recoveryCode: string) =>
    (await w.call(null, 'post', '/api/auth/recover').send({ handle, recoveryCode, newPassword: 'With the code 1' })).status;

  describe('a password change', () => {
    const change = (who: Person, more: object = {}) =>
      w
        .call(who, 'post', '/api/auth/password')
        .send({ currentPassword: PASSWORD, newPassword: NEXT, attemptId, pushEndpoint: ENDPOINT, ...more });
    const wrong = { error: 'That password is not right', code: 'WRONG_PASSWORD' };
    const oneMoment = { error: 'One moment. Please try again.', code: 'answer-outstanding' };

    it('is answered as done, with a new recovery code in place of the one nobody saw', async () => {
      await w.call(w.ben, 'post', '/api/push/subscribe').send({ endpoint: ENDPOINT, keys: PUSH_KEYS }).expect(200);
      w.srv.db.prepare('DELETE FROM nfc_invites').run();
      await w.invite(w.ben);
      await w.signInAgain(w.ben);
      const lost = await unheard(w.ben, change);
      expect(lost.status).toBe(200);

      // Until it is sent again the app can see who is signed in. Anything else says try again, not "signed out".
      expect((await w.call(w.ben, 'get', '/api/auth/me').expect(200)).body.user.handle).toBe('ben');
      expect(await statusOf(w.ben)).toBe(409);

      const again = await change(w.ben).expect(200);
      expect(again.body).toEqual({ ...lost.body, recoveryCode: expect.stringMatching(/^BITS(-[A-Z2-9]{4}){4}$/) });
      expect(again.body).toMatchObject({ signedOut: 1, invitesCancelled: 1, waitingCancelled: 0 });
      expect(again.headers['cache-control']).toContain('no-store');

      expect(await statusOf(w.ben)).toBe(200);
      const { sessions } = (await w.call(w.ben, 'get', '/api/auth/sessions').expect(200)).body;
      expect(sessions).toHaveLength(1);
      expect(w.count('push_subscriptions', 'session_hash IN (SELECT token_hash FROM sessions)')).toBe(1);
      expect([await logIn('ben', PASSWORD), await logIn('ben', NEXT)]).toEqual([401, 200]);
      expect([await recover('ben', lost.body.recoveryCode), await recover('ben', again.body.recoveryCode)]).toEqual([401, 200]);
    });

    it('may be sent again and again, also when only the words got lost and the cookie arrived', async () => {
      await unheard(w.ben, change);
      await unheard(w.ben, change);
      await change(w.ben).expect(200); // this one brings the cookie
      const last = await change(w.ben).expect(200);
      expect(await statusOf(w.ben)).toBe(200);
      expect(w.count('sessions', 'user_id = ?', w.ben.id)).toBe(1);
      expect(await recover('ben', last.body.recoveryCode)).toBe(200);
    });

    it('is done once when it is sent again before the first one is through', async () => {
      const slow = holdNext(NEXT);
      const first = unheard(w.ben, change);
      await slow.reached;
      const second = change(w.ben).then((res) => res);
      await new Promise((done) => setTimeout(done, 300));
      slow.goOn();
      const codes = [(await first).body.recoveryCode, (await second).body.recoveryCode];
      expect([(await first).status, (await second).status]).toEqual([200, 200]);
      expect(await statusOf(w.ben)).toBe(200);
      expect([await recover('ben', codes[0]), await recover('ben', codes[1])]).toEqual([401, 200]);
    });

    it('brings no recovery code to an account that had none', async () => {
      w.srv.db.prepare("UPDATE users SET recovery_code_hash = '' WHERE id = ?").run(w.ben.id);
      await unheard(w.ben, change);
      expect((await change(w.ben).expect(200)).body).not.toHaveProperty('recoveryCode');
      expect(w.count('users', "id = ? AND recovery_code_hash = ''", w.ben.id)).toBe(1);
    });

    it('is refused with another id or password, or from another device, and changes nothing', async () => {
      const { recoveryCode } = (await unheard(w.ben, change)).body;
      const before = w.srv.db.prepare('SELECT * FROM users WHERE id = ?').get(w.ben.id);
      const tries: Array<[object, number, object]> = [
        [{ attemptId: crypto.randomUUID() }, 409, oneMoment],
        [{ attemptId: undefined }, 409, oneMoment],
        [{ attemptId: 'short' }, 409, oneMoment],
        [{ attemptId: [attemptId] }, 409, oneMoment],
        [{ currentPassword: 'not the old one' }, 403, wrong],
        [{ newPassword: 'another new one' }, 403, wrong],
        [{ currentPassword: NEXT }, 403, wrong],
      ];
      for (const [more, status, body] of tries) {
        const res = await change(w.ben, more);
        expect([more, res.status, res.body, res.headers['set-cookie']]).toEqual([more, status, body, undefined]);
      }
      const other = await w.signInAgain({ ...w.ana }); // signed in as somebody else
      expect((await change(other)).body).toMatchObject({ ok: true }); // her own password happens to be the same
      const login = await w.call(null, 'post', '/api/auth/login').send({ handle: 'ben', password: NEXT }).expect(200);
      const tablet = { ...w.ben, cookies: cookiesOf(login) };
      expect((await change(tablet)).body).toEqual(wrong);
      expect(w.srv.db.prepare('SELECT * FROM users WHERE id = ?').get(w.ben.id)).toEqual(before);
      expect(await recover('ben', recoveryCode)).toBe(200);
    });

    it('does nothing more when this phone signs out while it is being looked at', async () => {
      const { recoveryCode } = (await unheard(w.ben, change)).body;
      const slow = holdNext(JSON.stringify([PASSWORD, NEXT]));
      const again = unheard(w.ben, change);
      await slow.reached;
      await w.call({ ...w.ben }, 'post', '/api/auth/logout').expect(200);
      slow.goOn();
      expect([(await again).status, w.count('sessions', 'user_id = ?', w.ben.id)]).toEqual([401, 0]);
      expect(await recover('ben', recoveryCode)).toBe(200);
    });

    it('is refused once the password has changed again, or this device was signed out', async () => {
      await unheard(w.ben, change);
      const login = await w.call(null, 'post', '/api/auth/login').send({ handle: 'ben', password: NEXT }).expect(200);
      const tablet = { ...w.ben, cookies: cookiesOf(login) };
      await change(tablet, { currentPassword: NEXT, newPassword: 'From the tablet', attemptId: undefined }).expect(200);
      expect((await change(w.ben)).status).toBe(401);
      expect(await logIn('ben', 'From the tablet')).toBe(200);
    });

    it('cannot undo a second change from the same device when it arrives late', async () => {
      await change(w.ben).expect(200);
      const second = { currentPassword: NEXT, newPassword: 'Even newer 1', attemptId: crypto.randomUUID() };
      const { recoveryCode } = (await change(w.ben, second).expect(200)).body;
      expect((await change(w.ben)).body).toEqual(wrong);
      expect([await logIn('ben', NEXT), await logIn('ben', 'Even newer 1')]).toEqual([401, 200]);
      expect(await recover('ben', recoveryCode)).toBe(200);
    });

    it('helps nobody to guess', async () => {
      await unheard(w.ben, change);
      const tries = [];
      for (let i = 0; i < 11; i++) tries.push((await change(w.ben, { newPassword: `My guess ${i}` })).status);
      expect(tries).toEqual([...Array(9).fill(403), 429, 429]); // the change itself was the first of ten
    });

    describe('gives a copy of the old cookie', () => {
      /** Every route that answers somebody with this cookie in another way than a visitor. */
      const opensWith = async (cookieOf: Person) => {
        const opened: string[] = [];
        const signOut = 'POST /api/auth/logout'; // the one thing it can do as well, further down
        expect(w.routes()).toContain(signOut);
        for (const route of new Set(w.routes().filter((r) => r !== signOut))) {
          const [method, path] = route.split(' ');
          const url = path.replace(/:\w+/g, 'x1');
          const ask = async (who: Person | null) => {
            const req = w.call(who, method.toLowerCase() as 'get', url);
            // Somebody who even knows the new password, but not the id of the attempt
            const body = { currentPassword: NEXT, newPassword: 'Taken over 1', password: NEXT };
            const res = await (method === 'GET' ? req : req.send(body));
            return [res.status, res.headers['content-type']?.includes('json') ? res.body : '', res.headers['set-cookie']];
          };
          const visitor = await ask(null);
          const copy = await ask({ ...cookieOf });
          const needsSignIn = visitor[1].error === 'Authentication required';
          if (needsSignIn ? copy[0] !== 409 : JSON.stringify(copy) !== JSON.stringify(visitor)) opened.push(route);
        }
        return opened;
      };

      it.each<[string, () => Promise<unknown>]>([
        ['a new password', () => change(w.ben).expect(200)],
        ['signing out all others', () => w.call(w.ben, 'delete', '/api/auth/sessions').expect(200)],
      ])('nothing at all after %s, on no route there is, news and files included', async (_what, act) => {
        const copy = { ...w.ben };
        await act();
        expect(await statusOf(w.ben)).toBe(200); // the new one is there
        expect(await opensWith(copy)).toEqual([]);
        expect(w.routes()).toEqual(expect.arrayContaining(['GET /api/live', 'GET /media/:mediaKey']));
        later(2 * MINUTE);
        expect([await statusOf(copy), await statusOf(copy, '/api/auth/me')]).toEqual([401, 401]);
      });

      it('nothing but the name of who is signed in, on no route there is', async () => {
        await w.call(w.ben, 'post', '/api/push/subscribe').send({ endpoint: ENDPOINT, keys: PUSH_KEYS }).expect(200);
        await unheard(w.ben, change);
        w.srv.db.prepare('UPDATE sessions SET expires_at = expires_at - ?').run(2 * 24 * 60 * MINUTE); // due for renewal
        const everything = () =>
          ['users', 'sessions', 'push_subscriptions', 'connections', 'posts', 'nfc_invites'].map((table) =>
            w.srv.db.prepare(`SELECT * FROM ${table}`).all()
          );
        const before = everything();
        expect(await opensWith({ ...w.ben })).toEqual(['GET /api/auth/me']);
        const me = await w.call({ ...w.ben }, 'get', '/api/auth/me').expect(200);
        expect([me.body.user.id, me.headers['set-cookie']]).toEqual([w.ben.id, undefined]);
        expect(everything()).toEqual(before);
      });

      it('nothing at all once the new one is used, and nothing after 15 minutes', async () => {
        const copy = { ...w.ben };
        await unheard(w.ben, change);
        later(14 * MINUTE);
        expect([await statusOf(copy, '/api/auth/me'), await statusOf(copy)]).toEqual([200, 409]);
        later(2 * MINUTE);
        expect([await statusOf(copy, '/api/auth/me'), await statusOf(copy)]).toEqual([401, 401]);
        expect((await change(copy)).status).toBe(401);

        const ana = { ...w.ana };
        await change(w.ana).expect(200);
        expect(await statusOf(ana, '/api/auth/me')).toBe(200);
        expect(await statusOf(w.ana)).toBe(200); // the new one is there
        expect([await statusOf(ana, '/api/auth/me'), (await change(ana)).status]).toEqual([409, 409]);
        later(2 * MINUTE);
        expect([await statusOf(ana, '/api/auth/me'), (await change(ana)).status, await statusOf(w.ana)]).toEqual([401, 401, 200]);
      });
    });

    describe('and the person signs out instead', () => {
      const signOut = (who: Person) => w.call(who, 'post', '/api/auth/logout').expect(200, { ok: true });
      const left = () => [
        w.count('sessions', 'user_id = ?', w.ben.id),
        w.count('push_subscriptions', 'user_id = ?', w.ben.id),
      ];
      beforeEach(() => w.call(w.ben, 'post', '/api/push/subscribe').send({ endpoint: ENDPOINT, keys: PUSH_KEYS }).expect(200));

      it.each([
        ['at once', {}, 0],
        ['after a repeat whose answer got lost too', { again: true }, 0],
        ['when the time for a repeat is over', {}, 20 * MINUTE],
        ['with an app that sends no id', { attemptId: undefined }, 0],
        ['with an app that sends no id, later', { attemptId: undefined }, 5 * MINUTE],
      ])('ends both cookies and the notifications of this phone: %s', async (_when, { again, ...more }: any, wait) => {
        let lost = await unheard(w.ben, (who) => change(who, more));
        if (again) lost = await unheard(w.ben, change);
        expect(left()).toEqual([1, 1]);
        later(wait);
        await change(w.ana).expect(200); // others go on changing theirs meanwhile

        await signOut({ ...w.ben });
        expect(left()).toEqual([0, 0]);
        const heard = { ...w.ben, cookies: cookiesOf(lost) };
        expect([await statusOf(w.ben), await statusOf(w.ben, '/api/auth/me'), await statusOf(heard)]).toEqual([401, 401, 401]);
        expect((await change(w.ben)).status).toBe(401);
        expect(await logIn('ben', NEXT)).toBe(200);
      });

      it('lets the app turn off the notifications of this phone before that, and nothing else', async () => {
        await unheard(w.ben, change);
        const turnOff = (body: object) => w.call({ ...w.ben }, 'post', '/api/push/unsubscribe').send(body);
        const { id } = w.srv.db.prepare('SELECT id FROM push_subscriptions WHERE user_id = ?').get(w.ben.id) as { id: string };
        // Only the phone itself knows where its notifications go, a copied cookie does not tell
        expect((await turnOff({ id })).body).toEqual(oneMoment);
        expect((await turnOff({})).body).toEqual(oneMoment);
        await turnOff({ endpoint: 'https://web.push.apple.com/guessed', id }).expect(200, { removed: false });
        expect(left()).toEqual([1, 1]);
        await turnOff({ endpoint: ENDPOINT }).expect(200, { removed: true });
        await turnOff({ endpoint: ENDPOINT }).expect(200, { removed: false }); // sent again: signing out must go on
        await signOut({ ...w.ben });
        expect(left()).toEqual([0, 0]);
      });

      it('cannot be done with a copy of the old cookie once the new one is used', async () => {
        const copy = { ...w.ben };
        await change(w.ben).expect(200);
        expect(await statusOf(w.ben)).toBe(200);
        await signOut({ ...copy });
        later(20 * MINUTE);
        await signOut({ ...copy });
        expect([await statusOf(copy), await statusOf(w.ben), ...left()]).toEqual([401, 200, 1, 1]);
      });
    });

    it('and nothing is sent again for 15 minutes: the phone is signed out on both sides, and gets no notifications', async () => {
      await w.call(w.ben, 'post', '/api/push/subscribe').send({ endpoint: ENDPOINT, keys: PUSH_KEYS }).expect(200);
      const lost = await unheard(w.ben, change);
      later(16 * MINUTE);
      expect(await statusOf(w.ben)).toBe(401);
      expect([w.count('sessions', 'user_id = ?', w.ben.id), w.count('push_subscriptions', 'user_id = ?', w.ben.id)]).toEqual([0, 0]);
      expect(w.count('push_dropped', 'user_id = ?', w.ben.id)).toBe(1); // they come back with the next sign-in here
      expect(await statusOf({ ...w.ben, cookies: cookiesOf(lost) })).toBe(401);
    });

    it('a repeat in the last moment still arrives: asking for news meanwhile does not end it', async () => {
      await unheard(w.ben, change);
      later(15 * MINUTE - 5000);
      const last = await unheard(w.ben, change);
      later(10_000);
      expect(await statusOf(w.ben)).toBe(409);
      expect(await statusOf({ ...w.ben, cookies: cookiesOf(last) })).toBe(200);
    });

    it('without an id is as it was: the old cookie reads nothing, and a minute later the app is signed out', async () => {
      await unheard(w.ben, (who) => change(who, { attemptId: undefined }));
      expect([await statusOf(w.ben, '/api/auth/me'), (await change(w.ben)).status]).toEqual([409, 409]);
      later(MINUTE + 1);
      expect([await statusOf(w.ben, '/api/auth/me'), (await change(w.ben)).status]).toEqual([401, 401]);
    });
  });

  describe('a recovery', () => {
    const NEW = 'With the code 1';
    const invalid = { error: 'Invalid handle or recovery code' };
    let code: string;
    beforeEach(async () => {
      code = (await w.call(w.ben, 'post', '/api/auth/recovery-code').send({ password: PASSWORD }).expect(200)).body.recoveryCode;
    });
    const recovery = (more: object = {}) =>
      w.call(null, 'post', '/api/auth/recover').send({ handle: 'ben', recoveryCode: code, newPassword: NEW, attemptId, ...more });
    const as = (res: request.Response) => ({ ...w.ben, cookies: cookiesOf(res) });

    it('signs in, with a new recovery code in place of the one nobody saw', async () => {
      w.srv.db.prepare('DELETE FROM nfc_invites').run();
      await w.invite(w.ben);
      const lost = await recovery().expect(200);
      const again = await recovery().expect(200);
      expect(again.body).toEqual({ ...lost.body, recoveryCode: expect.stringMatching(/^BITS(-[A-Z2-9]{4}){4}$/) });
      expect(again.body).toMatchObject({ signedOut: 1, invitesCancelled: 1, waitingCancelled: 0, user: { handle: 'ben' } });
      expect([await statusOf(as(lost)), await statusOf(as(again)), await statusOf(w.ben)]).toEqual([401, 200, 401]);
      expect(w.count('sessions', 'user_id = ?', w.ben.id)).toBe(1);
      expect([await recover('ben', lost.body.recoveryCode), await recover('ben', again.body.recoveryCode)]).toEqual([401, 200]);
    });

    it('may be sent again and again, and a phone that signed in meanwhile stays signed in', async () => {
      await recovery().expect(200);
      const tablet = as(await w.call(null, 'post', '/api/auth/login').send({ handle: 'ben', password: NEW }).expect(200));
      await recovery().expect(200);
      const last = await recovery().expect(200);
      expect([await statusOf(tablet), await statusOf(as(last))]).toEqual([200, 200]);
      expect(w.count('sessions', 'user_id = ?', w.ben.id)).toBe(2);
    });

    it('is done once when it is sent again before the first one is through', async () => {
      const slow = holdNext(NEW);
      const first = recovery().then((res) => res);
      await slow.reached;
      const second = recovery().then((res) => res);
      await new Promise((done) => setTimeout(done, 300));
      slow.goOn();
      expect([(await first).status, (await second).status]).toEqual([200, 200]);
      const codes = [(await first).body.recoveryCode, (await second).body.recoveryCode];
      expect([await statusOf(as(await second)), await recover('ben', codes[0]), await recover('ben', codes[1])]).toEqual([200, 401, 200]);
    });

    it('is refused as before with another id, code, password or handle, and later than 15 minutes', async () => {
      const lost = await recovery().expect(200);
      const refused = async (more: object = {}) => {
        const res = await recovery(more);
        expect([more, res.status, res.body, res.headers['set-cookie']]).toEqual([more, 401, invalid, undefined]);
      };
      await refused({ attemptId: crypto.randomUUID() });
      await refused({ attemptId: undefined });
      await refused({ attemptId: 'short' });
      await refused({ recoveryCode: 'BITS-AAAA-AAAA-AAAA-AAAA' });
      await refused({ newPassword: 'Another one 1' });
      await refused({ handle: 'ana' });
      expect(await statusOf(as(lost))).toBe(200);
      later(16 * MINUTE);
      await refused();
      expect(await recover('ben', lost.body.recoveryCode)).toBe(200);
    });

    it('does not undo a later password, and does not bring back a deleted account', async () => {
      const ben = as(await recovery().expect(200));
      const { recoveryCode } = (
        await w.call(ben, 'post', '/api/auth/password').send({ currentPassword: NEW, newPassword: NEXT }).expect(200)
      ).body;
      expect((await recovery()).body).toEqual(invalid);
      expect([await statusOf(ben), await logIn('ben', NEXT)]).toEqual([200, 200]);
      const last = as(await w.call(null, 'post', '/api/auth/recover').send({ handle: 'ben', recoveryCode, newPassword: NEW }).expect(200));
      await w.call(last, 'post', '/api/account/delete').send({ password: NEW }).expect(200);
      expect((await recovery()).body).toEqual(invalid);
    });

    it('is refused when the password changes while it is being looked at', async () => {
      const ben = as(await recovery().expect(200));
      expect(await statusOf(ben)).toBe(200);
      const slow = holdNext(NEW);
      const again = recovery().then((res) => res);
      await slow.reached;
      await w.call(ben, 'post', '/api/auth/password').send({ currentPassword: NEW, newPassword: NEXT }).expect(200);
      slow.goOn();
      expect((await again).body).toEqual(invalid);
      expect(await statusOf(ben)).toBe(200);
    });
  });

  describe('a new recovery code', () => {
    let first: string;
    const make = (who: Person, more: object = {}) =>
      w.call(who, 'post', '/api/auth/recovery-code').send({ password: PASSWORD, attemptId, ...more });
    const codeFrom = async (answer: request.Test): Promise<string> => (await answer.expect(200)).body.recoveryCode;
    const saved = (who: Person, recoveryCode: unknown) =>
      w.call(who, 'post', '/api/auth/recovery-code/saved').send({ recoveryCode });
    const ended = { error: 'This code does not work any more. Make a new one.', code: 'CODE_ENDED' };
    beforeEach(async () => {
      first = await codeFrom(make(w.ben, { attemptId: undefined }));
      await saved(w.ben, first).expect(200, { ok: true });
    });
    /** Which of these codes get Ben back in. A code works once, so each is tried on the same database. */
    const working = async (...codes: string[]) => {
      const { password_hash, recovery_code_hash } = w.srv.db.prepare('SELECT * FROM users WHERE id = ?').get(w.ben.id) as any;
      const unsaved = w.srv.db.prepare('SELECT * FROM unsaved_recovery_codes').all() as any[];
      const works = [];
      for (const code of codes) {
        works.push((await recover('ben', code)) === 200);
        w.srv.db.prepare('UPDATE users SET password_hash = ?, recovery_code_hash = ? WHERE id = ?').run(password_hash, recovery_code_hash, w.ben.id);
        for (const u of unsaved) w.srv.db.prepare('INSERT OR REPLACE INTO unsaved_recovery_codes VALUES (?, ?)').run(u.user_id, u.code_hash);
      }
      return works;
    };

    it('leaves the one before valid until somebody says that the new one is saved, and not a moment longer', async () => {
      const second = await codeFrom(make(w.ben));
      expect(await working(first, second)).toEqual([true, true]); // whichever of them is on paper
      const ben = await w.signInAgain(w.ben);
      await saved(ben, second).expect(200, { ok: true });
      expect(await working(first, second)).toEqual([false, true]);
    });

    it.each([
      ['with the id of the attempt', {}],
      ['with an app that sends no id', { attemptId: undefined }],
    ])('can be asked for again when the answer got lost: %s', async (_how, more) => {
      const lost = (await unheard(w.ben, (who) => make(who, more))).body.recoveryCode;
      expect(await working(first)).toEqual([true]);
      const ben = await w.signInAgain(w.ben);
      const again = await codeFrom(make(ben, more));
      expect(again).toMatch(/^BITS(-[A-Z2-9]{4}){4}$/);
      expect(await working(first, lost, again)).toEqual([true, false, true]);
    });

    it('is the one in the last answer when it is asked for again before the first is made', async () => {
      const slow = holdNext(PASSWORD);
      const early = unheard(w.ben, make);
      await slow.reached;
      const late = make(w.ben).then((res) => res);
      await new Promise((done) => setTimeout(done, 300));
      slow.goOn();
      expect([(await early).status, (await late).status]).toEqual([200, 200]);
      expect(await working(first, (await early).body.recoveryCode, (await late).body.recoveryCode)).toEqual([true, false, true]);
    });

    it('made on two devices at once is made by one of them, and the other hears why', async () => {
      const tablet = await w.signInAgain(w.ben);
      const slow = holdNext(PASSWORD);
      const early = make(w.ben, { attemptId: crypto.randomUUID() }).then((res) => res);
      await slow.reached;
      const code = await codeFrom(make(tablet));
      slow.goOn();
      expect([(await early).status, (await early).body.recoveryCode]).toEqual([409, undefined]);
      expect(await working(first, code)).toEqual([true, true]);
    });

    it('can be reported as saved again and again, also by somebody who lost that answer', async () => {
      const second = await codeFrom(make(w.ben));
      await unheard(w.ben, (who) => saved(who, second));
      await saved(w.ben, ` ${second.toLowerCase()} `).expect(200, { ok: true });
      expect(await working(first, second)).toEqual([false, true]);
    });

    it('is not taken for saved because of any other code, and nobody can guess here', async () => {
      const replaced = await codeFrom(make(w.ben));
      const second = await codeFrom(make(w.ben));
      const anas = (await make(w.ana).expect(200)).body.recoveryCode;
      for (const wrong of [replaced, anas, 'BITS-AAAA-AAAA-AAAA-AAAA', '', undefined, [second]]) {
        const res = await saved(w.ben, wrong);
        expect([wrong, res.status, res.body]).toEqual([wrong, 409, ended]);
      }
      expect((await saved(w.ben, second)).status).toBe(429); // the ten of a minute, together with asking for the password
      expect(await working(first, second)).toEqual([true, true]);
      await w.call(null, 'post', '/api/auth/recovery-code/saved').send({ recoveryCode: second }).expect(401);
    });

    it.each<[string, (second: string) => unknown]>([
      ['a password change', () => w.call(w.ben, 'post', '/api/auth/password').send({ currentPassword: PASSWORD, newPassword: NEXT }).expect(200)],
      ['a recovery with the one before', () => recover('ben', first)],
      ['a recovery with the new one', (second) => recover('ben', second)],
      [
        // Its statement, word for word
        'a recovery on the version before',
        () => w.srv.db.prepare('UPDATE users SET password_hash = ?, recovery_code_hash = ? WHERE id = ?').run('x', 'y', w.ben.id),
      ],
    ])('ends together with the one before at %s', async (_what, happens) => {
      const second = await codeFrom(make(w.ben));
      await happens(second);
      expect(await working(first, second)).toEqual([false, false]);
      expect(w.count('unsaved_recovery_codes')).toBe(0);
    });

    it.each([
      ['the password changes', 409, 401, () => w.call({ ...w.ben }, 'post', '/api/auth/password').send({ currentPassword: PASSWORD, newPassword: NEXT }).expect(200)],
      ['this device signs out', 401, 200, () => w.call({ ...w.ben }, 'post', '/api/auth/logout').expect(200)],
      ['another one is made', 409, 401, () => make({ ...w.ben }).expect(200)],
    ])('cannot be saved any more when %s while it is being looked at', async (_what, status, codeOpens, happens) => {
      const second = await codeFrom(make(w.ben));
      const slow = holdNext(second);
      const report = unheard(w.ben, (who) => saved(who, second));
      await slow.reached;
      const inUse = () => (w.srv.db.prepare('SELECT recovery_code_hash AS h FROM users WHERE id = ?').get(w.ben.id) as any).h;
      await happens();
      const before = inUse();
      slow.goOn();
      expect([(await report).status, inUse() === before]).toEqual([status, true]);
      expect(await recover('ben', second)).toBe(codeOpens);
    });

    it('works at once for an account that had none, and a password change puts another in its place', async () => {
      w.srv.db.prepare("UPDATE users SET recovery_code_hash = '' WHERE id = ?").run(w.ben.id);
      const only = await codeFrom(make(w.ben));
      expect(await working(only)).toEqual([true]);
      const ben = await w.signInAgain(w.ben);
      const { body } = await w.call(ben, 'post', '/api/auth/password').send({ currentPassword: PASSWORD, newPassword: NEXT }).expect(200);
      expect(await working(only, body.recoveryCode)).toEqual([false, true]);
    });

    it('leaves nothing behind when the account goes', async () => {
      await codeFrom(make(w.ben));
      expect(w.count('unsaved_recovery_codes')).toBe(1);
      await w.call(w.ben, 'post', '/api/account/delete').send({ password: PASSWORD }).expect(200);
      expect(w.count('unsaved_recovery_codes')).toBe(0);
    });
  });

  it('signing out all others does not sign this phone out: the old cookie ends when the new one is used', async () => {
    const other = await w.signInAgain(w.ben);
    const signOutOthers = (who: Person) => w.call(who, 'delete', '/api/auth/sessions');
    await unheard(w.ben, signOutOthers);
    later(20 * MINUTE);
    expect([await statusOf(w.ben), await statusOf(other)]).toEqual([200, 401]);
    const copy = { ...w.ben };
    await signOutOthers(w.ben).expect(200, { ok: true, signedOut: 0, invitesCancelled: 0, waitingCancelled: 0 });
    expect(await statusOf(w.ben)).toBe(200);
    expect(await statusOf(copy)).not.toBe(200);
    later(2 * MINUTE);
    expect([await statusOf(w.ben), await statusOf(copy)]).toEqual([200, 401]);
  });

  it('and signing out with the old cookie still signs out', async () => {
    await unheard(w.ben, (who) => w.call(who, 'delete', '/api/auth/sessions'));
    await w.call({ ...w.ben }, 'post', '/api/auth/logout').expect(200);
    expect(w.count('sessions', 'user_id = ?', w.ben.id)).toBe(0);
    expect(await statusOf(w.ben)).toBe(401);
  });

  it('a password change behind a lost "all others are signed out" closes the oldest cookie as well', async () => {
    const oldest = { ...w.ben };
    await unheard(w.ben, (who) => w.call(who, 'delete', '/api/auth/sessions'));
    await unheard(w.ben, (who) => w.call(who, 'post', '/api/auth/password').send({ currentPassword: PASSWORD, newPassword: NEXT, attemptId }));
    expect([await statusOf(oldest), await statusOf(oldest, '/api/auth/me')]).toEqual([409, 200]);
  });

  it('an old cookie never opens more than the strictest change since, whatever came after that', () => {
    const [first, second, third, last] = [1, 2, 3, 4].map(() => crypto.randomUUID());
    rememberReplaced(second, third, 'retry', MINUTE);
    rememberReplaced(third, last, 'everything', MINUTE);
    rememberReplaced(first, second, 'everything', MINUTE);
    expect([first, second, third, last].map(stillOpens)).toEqual(['retry', 'retry', 'everything', 'everything']);
  });

  describe('a sign-up', () => {
    let inviteCode: string;
    beforeEach(async () => {
      inviteCode = await w.invite(w.ben);
      w.srv.db.prepare('UPDATE nfc_invites SET max_uses = 1 WHERE code = ?').run(inviteCode);
    });
    const signUp = (more: object = {}) =>
      w
        .call(null, 'post', '/api/auth/register')
        .send({ handle: 'nora', displayName: 'Nora', password: 'I am nora', inviteCode, attemptId, ...more });

    it('finishes signing in to the account it made, with a new recovery code in place of the one nobody saw', async () => {
      const lost = await signUp().expect(201);
      const again = await signUp().expect(201);
      expect(again.body).toEqual({ ...lost.body, recoveryCode: expect.stringMatching(/^BITS(-[A-Z2-9]{4}){4}$/) });
      expect(again.body.connectedWith.handle).toBe('ben');
      expect([w.count('users', "handle = 'nora'"), w.count('sessions', 'user_id = ?', lost.body.user.id)]).toEqual([1, 1]);
      expect(w.count('nfc_invites', 'code = ? AND uses = 1', inviteCode)).toBe(1);
      expect((await w.activity(w.ben)).notifications).toHaveLength(1);

      const nora = { id: lost.body.user.id, handle: 'nora', cookies: cookiesOf(again) };
      expect(await statusOf(nora)).toBe(200);
      expect(await statusOf({ ...nora, cookies: cookiesOf(lost) })).not.toBe(200);
      expect([await recover('nora', lost.body.recoveryCode), await recover('nora', again.body.recoveryCode)]).toEqual([401, 200]);
    });

    it('makes one account when it is sent again before the first one is through', async () => {
      const slow = holdNext('I am nora');
      const first = signUp().then((res) => res);
      await slow.reached;
      const second = signUp().then((res) => res);
      await new Promise((done) => setTimeout(done, 300));
      slow.goOn();
      expect([(await first).status, (await second).status]).toEqual([201, 201]);
      expect((await second).body.user.id).toBe((await first).body.user.id);
    });

    it('also works for somebody who waited for the invite', async () => {
      const { claimToken } = (
        await w.call(null, 'post', '/api/waitlist').send({ appleIdEmail: 'nora@example.com', inviteCode }).expect(201)
      ).body;
      const way = { inviteCode: undefined, waitlistClaimToken: claimToken };
      const lost = await signUp(way).expect(201);
      const { recoveryCode: _unseen, ...same } = lost.body;
      expect((await signUp(way).expect(201)).body).toMatchObject(same);
    });

    it('still says that the handle is taken to anybody with another id or password, and later than 15 minutes', async () => {
      const { user } = (await signUp().expect(201)).body;
      const open = await w.invite(w.ana);
      const taken = async (more: object = {}) => {
        const res = await signUp({ inviteCode: open, ...more });
        expect([res.status, res.body, res.headers['set-cookie']]).toEqual([409, { error: 'That handle is already taken' }, undefined]);
      };
      await taken({ attemptId: crypto.randomUUID() });
      await taken({ attemptId: undefined });
      await taken({ password: 'I am not nora' });
      await taken({ handle: 'ben' });
      await signUp({ inviteCode: open }).expect(201);
      later(16 * MINUTE);
      await taken();
      expect(w.count('sessions', 'user_id = ?', user.id)).toBe(1);
    });

    it('does not bring back an account whose password has changed, or that was deleted', async () => {
      const lost = await signUp().expect(201);
      const nora = { id: lost.body.user.id, handle: 'nora', cookies: cookiesOf(lost) };
      const open = await w.invite(w.ana);
      await w.call(nora, 'post', '/api/auth/password').send({ currentPassword: 'I am nora', newPassword: NEXT }).expect(200);
      expect((await signUp({ inviteCode: open })).status).toBe(409);
      await w.call(nora, 'post', '/api/account/delete').send({ password: NEXT }).expect(200);
      expect((await signUp({ inviteCode: open })).status).toBe(409);
      expect(w.count('users', "handle = 'nora'")).toBe(0);
    });
  });
});
