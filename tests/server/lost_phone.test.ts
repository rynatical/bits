import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBitsServer } from '../../server/app.ts';
import { computeEndpointKey } from '../../server/push.ts';
import { bitsApi, onOthersSignedOut } from '../../src/api/client.ts';
import { linkPushToSignIn } from '../../src/utils/pushLink.ts';
import { cookiesOf, PASSWORD, Person, Push, World } from './world.ts';

const DAY = 24 * 60 * 60 * 1000;
const keys = {
  p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
  auth: 'tBHItJI5svbpez7KI4CCXg',
};
const addressOf = (phone: string) => `https://web.push.apple.com/${phone}`;

describe('A phone that is signed out gets no notifications any more', () => {
  let w: World;
  let arrived: Array<Push & { phone: string }>;
  let talk: string; // of Ana
  let onTheWay: (body: string) => string;
  beforeEach(async () => {
    w = await World.create();
    talk = await w.post(w.ana, { type: 'discussion', text: 'Hi' });
    arrived = [];
    onTheWay = (body) => body;
    onOthersSignedOut(() => {});
    w.phones([]);
    vi.mocked(w.srv.push.deliver).mockImplementation(async ({ endpoint }, content) => {
      arrived.push({ phone: endpoint.split('/').pop(), ...JSON.parse(content) });
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    return w.close();
  });

  /** Notifications turned on before bits kept track of the device, as `main` stores them. */
  const turnedOnBefore = (who: Person, phone: string) =>
    w.srv.db
      .prepare(
        `INSERT INTO push_subscriptions (id, endpoint, endpoint_key, p256dh, auth, user_id, label, user_agent, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, '', 1, 1)`
      )
      .run(`dev_${phone}`, addressOf(phone), computeEndpointKey(addressOf(phone)), keys.p256dh, keys.auth, who.id, phone);

  const turnOn = (who: Person, phone: string, more = {}) =>
    w.call(who, 'post', '/api/push/subscribe').send({ endpoint: addressOf(phone), keys, label: phone, ...more }).expect(200);
  const turnOff = (who: Person, phone: string) =>
    w.call(who, 'post', '/api/push/unsubscribe').send({ endpoint: addressOf(phone) }).expect(200);
  const stateOf = async (who: Person, phone: string) =>
    (await w.call(who, 'get', `/api/push/devices?here=${computeEndpointKey(addressOf(phone))}`).expect(200)).body.here;

  /** What the app does at every start and after every sign-in, with its own code, on this phone. */
  const openApp = (who: Person, phone: string) => inApp(who, phone, () => linkPushToSignIn(who.id));

  /** Runs the code of the app as it runs on this phone, with the cookie of this person. */
  const inApp = async (who: Person, phone: string | null, run: () => Promise<unknown>) => {
    const server: Server = w.srv.app.listen(0, '127.0.0.1');
    await new Promise((ready) => server.once('listening', ready));
    const subscription = phone && { endpoint: addressOf(phone), toJSON: () => ({ keys }) };
    const registration = { pushManager: { getSubscription: async () => subscription } };
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => registration } });
    vi.stubGlobal('localStorage', { getItem: () => null, removeItem: () => {}, setItem: () => {} });
    const send = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      headers.set('Cookie', who.cookies[0].split(';')[0]);
      const body = init.body && onTheWay(String(init.body));
      const res = await send(`http://127.0.0.1:${(server.address() as AddressInfo).port}${url}`, { ...init, headers, body });
      if (res.headers.getSetCookie().length) who.cookies = res.headers.getSetCookie();
      return res;
    });
    await run();
    vi.unstubAllGlobals();
    server.closeAllConnections();
    await new Promise((closed) => server.close(closed));
  };

  /** Ben comments on what Ana posted: which phones hear of it? */
  const whoHears = async () => {
    arrived.length = 0;
    await w.comment(w.ben, talk, 'Private words');
    await new Promise((done) => setTimeout(done, 20));
    return arrived.map((push) => push.phone).sort();
  };
  const signOutOther = async (me: Person) => {
    const { sessions } = (await w.call(me, 'get', '/api/auth/sessions').expect(200)).body;
    await w.call(me, 'delete', `/api/auth/sessions/${sessions.find((s: any) => !s.current).id}`).expect(200);
  };

  it('also when they were turned on before this version, and the other phones come back by themselves', async () => {
    const lost = await w.signInAgain(w.ana);
    for (const phone of ['home', 'lost', 'switched-off']) turnedOnBefore(w.ana, phone);
    turnedOnBefore(w.ben, 'bens');
    await turnOff(w.ana, 'switched-off');
    expect(await whoHears()).toEqual(['home', 'lost']);

    await signOutOther(w.ana);
    expect(await whoHears()).toEqual([]); // nobody can tell which of the two was lost

    expect(await stateOf(w.ana, 'home')).toMatchObject({ on: false, mine: false, id: null, droppedAtSignOut: true });
    await openApp(w.ana, 'home');
    await openApp(w.ana, 'switched-off');
    expect(await whoHears()).toEqual(['home']);
    expect(await stateOf(w.ana, 'home')).toMatchObject({ on: true, mine: true, label: 'home' });

    // The lost phone is signed out, so it cannot ask, and it stays quiet
    await w.call(lost, 'get', `/api/push/devices?here=${computeEndpointKey(addressOf('lost'))}`).expect(401);
    await w.call(lost, 'post', '/api/push/subscribe').send({ endpoint: addressOf('lost'), keys }).expect(401);
    expect(await whoHears()).toEqual(['home']);
    expect(w.count('push_subscriptions', 'user_id = ?', w.ben.id)).toBe(1);
  });

  /**
   * Notifications belong to a sign-in, so somebody with a copy of a cookie can turn them on for a phone of their own.
   * The list of devices does not show that phone: it looks like the one in the owner's hand.
   */
  describe('also a phone that got them with a copied cookie, when the owner', () => {
    const phonesOf = async (who: Person) =>
      (await w.call(who, 'get', '/api/push/devices').expect(200)).body.devices.map((d: { label: string }) => d.label).sort();
    const devicesOf = async (who: Person) => (await w.call(who, 'get', '/api/auth/sessions').expect(200)).body.sessions.length;
    const NEXT = 'A new one 1';
    const change = { currentPassword: PASSWORD, newPassword: NEXT };
    beforeEach(async () => {
      await turnOn(w.ana, 'home');
      await turnOn({ ...w.ana }, 'thief');
      await turnOn(await w.signInAgain(w.ana), 'tablet');
      expect(await whoHears()).toEqual(['home', 'tablet', 'thief']);
    });
    const ACTIONS: Array<[string, (more: object) => Promise<unknown>]> = [
      ['signs out all others', (more) => w.call(w.ana, 'delete', '/api/auth/sessions').send(more).expect(200)],
      ['changes the password', (more) => w.call(w.ana, 'post', '/api/auth/password').send({ ...change, ...more }).expect(200)],
    ];

    it.each(ACTIONS)('%s, while the phone in their hand keeps them', async (_what, act) => {
      await act({ pushEndpoint: addressOf('home') });
      expect(await whoHears()).toEqual(['home']);
      expect([await phonesOf(w.ana), await devicesOf(w.ana)]).toEqual([['home'], 1]);
      expect(await stateOf(w.ana, 'home')).toMatchObject({ on: true, mine: true, label: 'home' });
    });

    it.each(ACTIONS)('%s with an app that does not say which phone it is on: all of them end', async (_what, act) => {
      for (const more of [{}, { pushEndpoint: null }, { pushEndpoint: ['home'] }, { pushEndpoint: 'home' }, { pushEndpoint: addressOf('nobody') }]) {
        await turnOn(w.ana, 'home');
        await turnOn({ ...w.ana }, 'thief');
        await act(more);
        expect([more, await phonesOf(w.ana)]).toEqual([more, []]);
        w.srv.db.prepare('UPDATE users SET password_hash = (SELECT password_hash FROM users WHERE id = ?) WHERE id = ?').run(w.ben.id, w.ana.id);
      }
      await openApp(w.ana, 'home');
      expect(await whoHears()).toEqual(['home']);
    });

    it.each(ACTIONS)('%s on a phone that has them from before this version', async (_what, act) => {
      w.srv.db.prepare("UPDATE push_subscriptions SET session_hash = NULL WHERE label IN ('home', 'thief')").run();
      await act({ pushEndpoint: addressOf('home') });
      expect(await whoHears()).toEqual(['home']);
      // From now on it is known which sign-in they belong to: they stay when another phone is signed out, and end with this one
      const password = _what === 'changes the password' ? NEXT : PASSWORD;
      const logIn = () => w.call(null, 'post', '/api/auth/login').send({ handle: 'ana', password }).expect(200);
      await logIn();
      await signOutOther(w.ana);
      expect(await whoHears()).toEqual(['home']);
      await turnOn({ ...w.ana, cookies: cookiesOf(await logIn()) }, 'again');
      await w.call({ ...w.ana }, 'post', '/api/auth/logout').expect(200);
      expect(await whoHears()).toEqual(['again']);
    });

    it.each(ACTIONS)('%s, and those of somebody else on the same phone are not touched', async (_what, act) => {
      await w.call(w.ben, 'post', '/api/push/subscribe').send({ endpoint: addressOf('home'), keys, label: 'bens', takeOver: true }).expect(200);
      const bens = () => w.srv.db.prepare('SELECT * FROM push_subscriptions WHERE user_id = ?').all(w.ben.id);
      const before = bens();
      expect(before).toHaveLength(1);
      await act({ pushEndpoint: addressOf('home') });
      expect(bens()).toEqual(before);
      expect(await phonesOf(w.ana)).toEqual([]);
    });

    const IN_THE_APP: Array<[string, () => Promise<unknown>]> = [
      ['signs out all others', () => bitsApi.signOutOtherDevices()],
      ['changes the password', () => bitsApi.changePassword(PASSWORD, NEXT)],
    ];
    it.each(IN_THE_APP)('%s in the app, which says where it gets its own', async (_what, act) => {
      await inApp(w.ana, 'home', act);
      expect(w.srv.db.prepare('SELECT label FROM push_subscriptions').all()).toEqual([{ label: 'home' }]);
      await inApp(w.ana, null, async () => {
        await bitsApi.signOutOtherDevices(); // in a browser without notifications
        expect(w.count('push_subscriptions')).toBe(0);
      });
    });

    it.each(IN_THE_APP)('%s in the app, and what it said got lost: they come back without opening it anew', async (_what, act) => {
      const back = new Promise<void>((resolve) => {
        onOthersSignedOut(() => void linkPushToSignIn(w.ana.id).then(resolve));
      });
      onTheWay = (body) => body.replace(/"pushEndpoint":"[^"]*"/, '"pushEndpoint":null');
      await inApp(w.ana, 'home', async () => {
        await act();
        await back;
      });
      expect(await whoHears()).toEqual(['home']);
    });
  });

  it.each([
    ['all others are signed out', (me: Person) => w.call(me, 'delete', '/api/auth/sessions').expect(200)],
    [
      'the password changes',
      (me: Person) =>
        w.call(me, 'post', '/api/auth/password').send({ currentPassword: PASSWORD, newPassword: 'A new one 1' }).expect(200),
    ],
    [
      'the recovery code is used',
      async (me: Person) => {
        const { recoveryCode } = (
          await w.call(me, 'post', '/api/auth/recovery-code').send({ password: PASSWORD }).expect(200)
        ).body;
        await w.call(null, 'post', '/api/auth/recover').send({ handle: 'ana', recoveryCode, newPassword: PASSWORD }).expect(200);
      },
    ],
  ])('when %s', async (_what, end) => {
    const tablet = await w.signInAgain(w.ana);
    await turnOn(tablet, 'tablet');
    turnedOnBefore(w.ana, 'home');
    await end(w.ana);
    expect(await whoHears()).toEqual([]);

    const back = await w
      .call(null, 'post', '/api/auth/login')
      .send({ handle: 'ana', password: _what === 'the password changes' ? 'A new one 1' : PASSWORD })
      .expect(200);
    const me = { ...w.ana, cookies: back.headers['set-cookie'] as unknown as string[] };
    for (const phone of ['home', 'tablet']) {
      expect(await stateOf(me, phone)).toMatchObject({ on: false, label: phone, droppedAtSignOut: true });
    }
    await openApp(me, 'home');
    expect(await whoHears()).toEqual(['home']);
    await openApp(me, 'tablet'); // somebody who knows the password signed in there
    expect(await whoHears()).toEqual(['home', 'tablet']);
  });

  it('and is as it was before, once the same person signs in there again', async () => {
    const phones = ['on', 'switched-off', 'removed-in-the-list', 'never-on'];
    const signedIn = new Map<string, Person>();
    for (const phone of phones) {
      signedIn.set(phone, await w.signInAgain(w.ana));
      if (phone !== 'never-on') await turnOn(signedIn.get(phone)!, phone);
    }
    await turnOff(signedIn.get('switched-off')!, 'switched-off');
    const { devices } = (await w.call(w.ana, 'get', '/api/push/devices').expect(200)).body;
    const id = devices.find((d: { label: string }) => d.label === 'removed-in-the-list').id;
    await w.call(w.ana, 'post', '/api/push/unsubscribe').send({ id }).expect(200);

    for (let i = 0; i < phones.length; i++) await signOutOther(w.ana);
    expect(await whoHears()).toEqual([]);
    for (const phone of phones) await w.call(signedIn.get(phone)!, 'get', '/api/auth/me').expect(401);

    // Ben signs in on each of them first: nothing is turned on for him, and nothing said about Ana
    for (const phone of phones) {
      await openApp(w.ben, phone);
      expect((await stateOf(w.ben, phone)).droppedAtSignOut).toBeUndefined();
    }
    expect(w.count('push_subscriptions')).toBe(0);

    const again = await w.signInAgain(w.ana);
    for (const phone of phones) await openApp(again, phone);
    expect(await whoHears()).toEqual(['on']);
  });

  it('and nobody else is told: not another account on that phone, and not a visitor', async () => {
    turnedOnBefore(w.ana, 'home');
    await w.signInAgain(w.ana);
    await signOutOther(w.ana);
    const nothing = await stateOf(w.ben, 'some-other-phone');
    expect(await stateOf(w.ben, 'home')).toEqual(nothing);
    expect(await stateOf(w.ana, 'some-other-phone')).toEqual(nothing);
    expect(JSON.stringify((await w.call(w.ana, 'get', '/api/push/devices').expect(200)).body)).toBe('{"devices":[],"here":null}');
  });

  describe('the note about it', () => {
    beforeEach(async () => {
      turnedOnBefore(w.ana, 'home');
      await w.signInAgain(w.ana);
      await signOutOther(w.ana);
      expect((await stateOf(w.ana, 'home')).droppedAtSignOut).toBe(true);
    });

    it.each([
      ['it is turned on again', () => turnOn(w.ana, 'home')],
      ['somebody else turns notifications on there', () => turnOn(w.ben, 'home')],
      ['it is turned off on purpose', () => turnOff(w.ana, 'home')],
      [
        'it is turned on and then removed in the list of devices',
        async () => {
          const { device } = (await turnOn(w.ana, 'home')).body;
          await w.call(w.ana, 'post', '/api/push/unsubscribe').send({ id: device.id }).expect(200);
        },
      ],
      [
        'the older version turned it on and off in between',
        () => {
          turnedOnBefore(w.ana, 'home');
          w.srv.db.exec('DELETE FROM push_subscriptions');
        },
      ],
    ])('ends when %s', async (_what, end) => {
      await end();
      expect((await stateOf(w.ana, 'home')).droppedAtSignOut).toBeUndefined();
      expect(w.count('push_dropped')).toBe(0);
    });

    it('does not end because somebody else turns off notifications there', async () => {
      await turnOff(w.ben, 'home');
      expect((await stateOf(w.ana, 'home')).droppedAtSignOut).toBe(true);
    });

    it('ends with the account', async () => {
      w.srv.db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(w.ben.id);
      await w.call(w.ana, 'post', '/api/account/delete').send({ password: PASSWORD }).expect(200);
      expect(w.count('push_dropped')).toBe(0);
    });

    it('ends after 90 days', async () => {
      const age = (days: number) => w.srv.db.prepare('UPDATE push_dropped SET dropped_at = ?').run(Date.now() - days * DAY);
      age(89);
      await w.srv.close();
      w.srv = createBitsServer({ dataDir: w.dir, pushOffline: true });
      expect(w.count('push_dropped')).toBe(1);
      age(91);
      await w.srv.close();
      w.srv = createBitsServer({ dataDir: w.dir, pushOffline: true });
      expect(w.count('push_dropped')).toBe(0);
    });
  });

  describe('signing out yourself', () => {
    it('ends the notifications of that phone and leaves the others', async () => {
      const tablet = await w.signInAgain(w.ana);
      await turnOn(w.ana, 'home');
      await turnOn(tablet, 'tablet');
      turnedOnBefore(w.ana, 'old-one');
      await w.call(tablet, 'post', '/api/auth/logout').expect(200);
      expect(await whoHears()).toEqual(['home', 'old-one']);
      expect((await stateOf(w.ana, 'tablet')).droppedAtSignOut).toBeUndefined();
    });

    it('ends those of unknown origin when nobody knows which phone it was', async () => {
      const tablet = await w.signInAgain(w.ana);
      turnedOnBefore(w.ana, 'home');
      turnedOnBefore(w.ana, 'tablet');
      await w.call(tablet, 'post', '/api/auth/logout').expect(200);
      expect(await whoHears()).toEqual([]);
      await openApp(w.ana, 'home');
      expect(await whoHears()).toEqual(['home']);
    });
  });

  it('when the 30 days of a sign-in are over, and it comes back with the next sign-in', async () => {
    await turnOn(w.ana, 'home');
    const tablet = await w.signInAgain(w.ana);
    await turnOn(tablet, 'tablet');
    w.srv.db.prepare('UPDATE sessions SET expires_at = 1 WHERE user_id = ? AND token_hash = (SELECT session_hash FROM push_subscriptions WHERE label = ?)').run(w.ana.id, 'tablet');

    // Nobody opens that tablet any more, so only the regular cleanup can notice
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await w.srv.close();
    w.srv = createBitsServer({ dataDir: w.dir, pushOffline: true });
    expect(w.srv.db.prepare('SELECT label FROM push_subscriptions').all()).toEqual([{ label: 'home' }]);
    w.srv.db.prepare('UPDATE sessions SET expires_at = 1').run();
    vi.advanceTimersByTime(15 * 60_000);
    expect(w.count('push_subscriptions')).toBe(0);
    vi.useRealTimers();

    const again = await w.signInAgain(w.ana);
    await openApp(again, 'tablet');
    expect(await stateOf(again, 'tablet')).toMatchObject({ on: true, mine: true });
  });

  it('at the first start of this version, when nobody is signed in to that account or the sign-in is gone', async () => {
    turnedOnBefore(w.ana, 'anas');
    turnedOnBefore(w.ben, 'bens');
    await turnOn(w.cleo, 'cleos');
    w.srv.db.prepare('DELETE FROM sessions WHERE user_id IN (?, ?)').run(w.ben.id, w.cleo.id); // the older version left the rest
    await w.srv.close();
    w.srv = createBitsServer({ dataDir: w.dir, pushOffline: true });
    expect(w.srv.db.prepare('SELECT label FROM push_subscriptions').all()).toEqual([{ label: 'anas' }]);
    expect((await stateOf(await w.signInAgain(w.ben), 'bens')).droppedAtSignOut).toBe(true);
  });
});
