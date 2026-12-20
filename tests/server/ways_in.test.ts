import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashSessionToken, normalizeRecoveryCode, verifySecretAsync } from '../../server/auth.ts';
import { cookiesOf, holdNext, PASSWORD, Person, World } from './world.ts';

const PUSH_KEYS = {
  p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
  auth: 'tBHItJI5svbpez7KI4CCXg',
};

/**
 * There are two ways into somebody's circle: an invite link, and the claim token a phone keeps after
 * leaving an email address under such a link. The second must never outlive the first.
 */
describe("Ways into somebody's circle", () => {
  let w: World;
  beforeEach(async () => {
    w = await World.create();
    w.srv.db.prepare('DELETE FROM nfc_invites').run();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    return w.close();
  });

  /** Leaves an email address under this invite, as the invite page does, and returns the claim token. */
  const waitWith = async (inviteCode: string, appleIdEmail = 'nora@example.com', waitlistClaimToken?: string) =>
    (await w.call(null, 'post', '/api/waitlist').send({ appleIdEmail, inviteCode, waitlistClaimToken }).expect(201)).body
      .claimToken as string;
  const signUp = (handle: string, way: { inviteCode?: string; waitlistClaimToken?: string }) =>
    w.call(null, 'post', '/api/auth/register').send({ handle, displayName: 'New', password: `I am ${handle}`, ...way });
  const cancel = (who: Person, code: string) => w.call(who, 'delete', `/api/nfc/invites/${code}`).expect(200);
  const openInvites = async (who: Person): Promise<Array<{ code: string; uses: number; waiting: number }>> =>
    (await w.call(who, 'get', '/api/nfc/invites').expect(200)).body.invites;
  const addressOf = (phone: string) => `https://web.push.apple.com/${phone}`;
  /** The app says where it gets its own notifications, unless it has none */
  const changePassword = (who: Person, phone?: string) =>
    w
      .call(who, 'post', '/api/auth/password')
      .send({ currentPassword: PASSWORD, newPassword: 'A new one 1', pushEndpoint: phone ? addressOf(phone) : null })
      .expect(200);
  const signOutOthers = (who: Person, phone?: string) =>
    w.call(who, 'delete', '/api/auth/sessions').send({ pushEndpoint: phone ? addressOf(phone) : null }).expect(200);
  const turnOnPush = (who: Person, phone: string) =>
    w
      .call(who, 'post', '/api/push/subscribe')
      .send({ endpoint: addressOf(phone), label: phone, keys: PUSH_KEYS })
      .expect(200);
  const hasPush = (phone: string) => w.count('push_subscriptions', 'label = ?', phone) > 0;
  const friendsOf = async (cookies: string[]): Promise<string[]> =>
    (await w.call({ id: '', handle: '', cookies }, 'get', '/api/circle').expect(200)).body.friends
      .map((f: { handle: string }) => f.handle)
      .sort();

  describe('end, also for somebody who is just signing up, when', () => {
    it.each<[string, (code: string) => unknown]>([
      ['the invite is cancelled', (code) => cancel(w.ben, code)],
      ['all invites are cancelled', () => w.call(w.ben, 'delete', '/api/nfc/invites').expect(200)],
      ['the password of the person who invited changes', () => changePassword(w.ben)],
      [
        'that person uses the recovery code',
        async () => {
          const { recoveryCode } = (
            await w.call(w.ben, 'post', '/api/auth/recovery-code').send({ password: PASSWORD }).expect(200)
          ).body;
          await w
            .call(null, 'post', '/api/auth/recover')
            .send({ handle: 'ben', recoveryCode, newPassword: 'A new one 1' })
            .expect(200);
        },
      ],
      [
        'that person deletes the account',
        () => w.call(w.ben, 'post', '/api/account/delete').send({ password: PASSWORD }).expect(200),
      ],
      ['the invite runs out', (code) => w.srv.db.prepare('UPDATE nfc_invites SET expires_at = ? WHERE code = ?').run(Date.now() - 1, code)],
      ['the invite is used up', (code) => w.srv.db.prepare('UPDATE nfc_invites SET uses = max_uses WHERE code = ?').run(code)],
    ])('%s', async (_what, end) => {
      const eva = await w.join('eva', 'Eva Member');
      const inviteCode = await w.invite(w.ben);
      const waitlistClaimToken = await waitWith(inviteCode);
      const slow = holdNext('I am nora');
      const halfway = signUp('nora', { inviteCode, waitlistClaimToken }).then((res) => res);
      await slow.reached;

      await end(inviteCode);
      slow.goOn();

      expect((await halfway).status).toBe(403);
      expect((await signUp('nora', { waitlistClaimToken })).status).toBe(403);
      expect((await signUp('nora', { inviteCode })).status).toBe(403);
      expect((await w.call(eva, 'post', `/api/nfc/invites/${inviteCode}/accept`)).status).toBe(404);
      expect((await w.call(null, 'post', '/api/waitlist').send({ appleIdEmail: 'x@example.com', inviteCode })).status).toBe(404);
      expect(w.count('users', "handle = 'nora'")).toBe(0);
    });
  });

  /** Everything that opens something: an account, a circle, or what is sent to a phone. */
  const KEYS = [
    'invite', 'place', 'recovery code', 'this phone', 'copied cookie', 'other phone', 'push here', 'push there',
    'push by the copied cookie', // turned on by whoever has the copy, on a phone of their own
  ];
  const without = (...ended: string[]) => KEYS.filter((key) => !ended.includes(key));
  const newCode = async (who: Person) =>
    (await w.call(who, 'post', '/api/auth/recovery-code').send({ password: PASSWORD }).expect(200)).body.recoveryCode as string;
  const savedCode = (who: Person, recoveryCode: string) =>
    w.call(who, 'post', '/api/auth/recovery-code/saved').send({ recoveryCode }).expect(200);

  // The whole table: what opens something, and what each thing that can happen leaves of it
  it.each<[string, string[], (has: { other: Person; code: string; inviteCode: string }) => unknown]>([
    ['nothing happens', KEYS, () => {}],
    ['one invite is cancelled', without('invite', 'place'), ({ inviteCode }) => cancel(w.ben, inviteCode)],
    ['all invites are cancelled', without('invite', 'place'), () => w.call(w.ben, 'delete', '/api/nfc/invites').expect(200)],
    ['the 14 days of an invite are over', without('invite', 'place'), () => w.srv.db.prepare('UPDATE nfc_invites SET expires_at = 1').run()],
    ['a friend is removed', KEYS, () => w.call(w.ben, 'delete', `/api/circle/${w.cleo.id}`).expect(200)],
    ['a new recovery code is made', KEYS, () => newCode(w.ben)],
    ['a new recovery code is saved', without('recovery code'), async () => savedCode(w.ben, await newCode(w.ben))],
    [
      'this phone signs out',
      without('this phone', 'copied cookie', 'push here', 'push by the copied cookie'),
      () => w.call({ ...w.ben }, 'post', '/api/auth/logout').expect(200),
    ],
    [
      'the other phone is signed out',
      without('other phone', 'push there'),
      async () => {
        const { sessions } = (await w.call(w.ben, 'get', '/api/auth/sessions').expect(200)).body;
        await w.call(w.ben, 'delete', `/api/auth/sessions/${sessions.find((s: any) => !s.current).id}`).expect(200);
      },
    ],
    [
      'all others are signed out',
      ['recovery code', 'this phone', 'push here'],
      () => signOutOthers(w.ben, 'here'),
    ],
    [
      'all others are signed out, and the app does not say which phone it is on',
      ['recovery code', 'this phone'],
      () => w.call(w.ben, 'delete', '/api/auth/sessions').expect(200),
    ],
    ['the 30 days of the sign-ins are over', ['invite', 'place', 'recovery code'], () => w.srv.db.prepare('UPDATE sessions SET expires_at = 1').run()],
    ['the password changes', ['this phone', 'push here'], () => changePassword(w.ben, 'here')],
    ['the password changes, and the app does not say which phone it is on', ['this phone'], () => changePassword(w.ben)],
    [
      'the recovery code is used',
      [],
      ({ code }) =>
        w.call(null, 'post', '/api/auth/recover').send({ handle: 'ben', recoveryCode: code, newPassword: 'A new one 1' }).expect(200),
    ],
    ['the account is deleted', [], () => w.call({ ...w.ben }, 'post', '/api/account/delete').send({ password: PASSWORD }).expect(200)],
  ])('when %s, these still open something: %j', async (_what, stillOpen, happens) => {
    const other = await w.signInAgain(w.ben);
    await turnOnPush(w.ben, 'here');
    await turnOnPush(other, 'there');
    const code = await newCode(w.ben);
    await savedCode(w.ben, code);
    const inviteCode = await w.invite(w.ben);
    const waitlistClaimToken = await waitWith(inviteCode);
    const copy = { ...w.ben };
    await turnOnPush(copy, 'thief');

    await happens({ other, code, inviteCode });

    const isSignedIn = async (who: Person) => (await w.call(who, 'get', '/api/circle')).status === 200;
    const recover = { handle: 'ben', recoveryCode: code, newPassword: 'With the code 1' };
    const open: Record<string, boolean> = {
      'this phone': await isSignedIn(w.ben),
      'copied cookie': await isSignedIn(copy),
      'other phone': await isSignedIn(other),
      'push here': hasPush('here'),
      'push there': hasPush('there'),
      'push by the copied cookie': hasPush('thief'),
      place: (await signUp('nora', { waitlistClaimToken })).status === 201,
      invite: (await signUp('omar', { inviteCode })).status === 201,
      'recovery code': (await w.call(null, 'post', '/api/auth/recover').send(recover)).status === 200,
    };
    expect(KEYS.filter((key) => open[key])).toEqual(stillOpen);
  });

  /**
   * The same table for a phone that changed the password and never got the answer. It still has its old cookie,
   * which is good for sending the change again. The new cookie and the new recovery code may be in anybody's hands.
   */
  const LOST_KEYS = ['invite', 'place', 'lost code', 'this phone', 'lost cookie', 'other phone', 'push here', 'push there'];
  const lostWithout = (...ended: string[]) => LOST_KEYS.filter((key) => !ended.includes(key));
  const THIS_PHONE = ['this phone', 'lost cookie', 'push here'];
  const NEXT = 'A new one 1';

  it.each<[string, string[], (has: { other: Person; lost: Person; code: string }) => unknown]>([
    ['nothing happens', LOST_KEYS, () => {}],
    ['all invites are cancelled', lostWithout('invite', 'place'), ({ other }) => w.call(other, 'delete', '/api/nfc/invites').expect(200)],
    ['a friend is removed', LOST_KEYS, ({ other }) => w.call(other, 'delete', `/api/circle/${w.cleo.id}`).expect(200)],
    [
      'a new recovery code is made',
      LOST_KEYS,
      ({ other }) => w.call(other, 'post', '/api/auth/recovery-code').send({ password: NEXT }).expect(200),
    ],
    [
      'a new recovery code is saved',
      lostWithout('lost code'),
      async ({ other }) => {
        const made = await w.call(other, 'post', '/api/auth/recovery-code').send({ password: NEXT }).expect(200);
        await savedCode(other, made.body.recoveryCode);
      },
    ],
    ['this phone signs out', lostWithout(...THIS_PHONE), () => w.call({ ...w.ben }, 'post', '/api/auth/logout').expect(200)],
    [
      'the other phone signs this one out',
      lostWithout(...THIS_PHONE),
      async ({ other }) => {
        const { sessions } = (await w.call(other, 'get', '/api/auth/sessions').expect(200)).body;
        await w.call(other, 'delete', `/api/auth/sessions/${sessions.find((s: any) => !s.current).id}`).expect(200);
      },
    ],
    [
      'the other phone signs out all others',
      ['lost code', 'other phone', 'push there'],
      ({ other }) =>
        w
          .call(other, 'delete', '/api/auth/sessions')
          .send({ pushEndpoint: addressOf('there') })
          .expect(200, { ok: true, signedOut: 1, invitesCancelled: 1, waitingCancelled: 1 }),
    ],
    [
      'the other phone signs out',
      lostWithout('other phone', 'push there'),
      ({ other }) => w.call({ ...other }, 'post', '/api/auth/logout').expect(200),
    ],
    [
      'the other phone changes the password',
      ['other phone', 'push there'],
      ({ other }) =>
        w
          .call(other, 'post', '/api/auth/password')
          .send({ currentPassword: NEXT, newPassword: 'One more 1', attemptId: 'one-more-attempt', pushEndpoint: addressOf('there') })
          .expect(200),
    ],
    [
      'the recovery code is used',
      [],
      ({ code }) => w.call(null, 'post', '/api/auth/recover').send({ handle: 'ben', recoveryCode: code, newPassword: 'One more 1' }).expect(200),
    ],
    [
      'the other phone deletes the account',
      [],
      ({ other }) => w.call(other, 'post', '/api/account/delete').send({ password: NEXT }).expect(200),
    ],
    ['the lost cookie turns up after all', lostWithout('this phone'), ({ lost }) => w.call(lost, 'get', '/api/live').expect(200)],
    [
      'the 15 minutes are over',
      lostWithout(...THIS_PHONE),
      () => void vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 16 * 60_000 }),
    ],
    ['the 30 days of the sign-ins are over', ['invite', 'place', 'lost code'], () => w.srv.db.prepare('UPDATE sessions SET expires_at = 1').run()],
  ])('when %s after a lost answer, these still open something: %j', async (_what, stillOpen, happens) => {
    await turnOnPush(w.ben, 'here');
    const change = () =>
      w
        .call({ ...w.ben }, 'post', '/api/auth/password')
        .send({ currentPassword: PASSWORD, newPassword: NEXT, attemptId: 'the-lost-attempt', pushEndpoint: addressOf('here') });
    const answer = await change().expect(200);
    const lost = { ...w.ben, cookies: cookiesOf(answer) };
    const code: string = answer.body.recoveryCode;
    const login = await w.call(null, 'post', '/api/auth/login').send({ handle: 'ben', password: NEXT }).expect(200);
    const other = { ...w.ben, cookies: cookiesOf(login) };
    await turnOnPush(other, 'there');
    const inviteCode = await w.invite(other);
    const waitlistClaimToken = await waitWith(inviteCode);

    await happens({ other, lost, code });

    const reads = (await w.call({ ...w.ben }, 'get', '/api/auth/me')).status === 200;
    const codeHash = (w.srv.db.prepare("SELECT recovery_code_hash AS h FROM users WHERE handle = 'ben'").get() as any)?.h;
    const lostHash = hashSessionToken(decodeURIComponent(lost.cookies[0].match(/=([^;]+)/)![1]));
    const open: Record<string, boolean> = {
      'lost cookie': w.count('sessions', 'token_hash = ? AND expires_at >= ?', lostHash, String(Date.now())) > 0,
      'lost code': await verifySecretAsync(normalizeRecoveryCode(code), codeHash),
      'other phone': (await w.call(other, 'get', '/api/circle')).status === 200,
      'push here': hasPush('here'),
      'push there': hasPush('there'),
      place: (await signUp('nora', { waitlistClaimToken })).status === 201,
      invite: (await signUp('omar', { inviteCode })).status === 201,
      'this phone': (await change()).status === 200,
    };
    expect(open['this phone']).toBe(reads); // what it may read ends together with what it may send again
    expect(LOST_KEYS.filter((key) => open[key])).toEqual(stillOpen);
  });

  /**
   * After signing out all others, the cookie from before goes on working until the new one is used for the first time,
   * because the answer with it can get lost. Whoever has a copy can use that moment.
   */
  describe('made with a copied cookie just before the new one is used', () => {
    const make = async (copy: Person) => {
      await turnOnPush(copy, 'thief');
      const inviteCode = await w.invite(copy);
      return { inviteCode, waitlistClaimToken: await waitWith(inviteCode) };
    };
    const areGone = async ({ inviteCode, waitlistClaimToken }: Awaited<ReturnType<typeof make>>) => {
      expect([hasPush('here'), hasPush('thief')]).toEqual([true, false]);
      expect((await signUp('nora', { waitlistClaimToken })).status).toBe(403);
      expect((await signUp('nora', { inviteCode })).status).toBe(403);
    };
    beforeEach(() => turnOnPush(w.ben, 'here'));

    it('end as soon as it is used', async () => {
      const copy = { ...w.ben };
      await signOutOthers(w.ben, 'here');
      const made = await make(copy);
      expect((await w.call(w.ben, 'get', '/api/circle')).status).toBe(200);
      expect((await w.call(copy, 'get', '/api/circle')).status).toBe(409);
      await areGone(made);

      // What the owner makes from then on stays
      const inviteCode = await w.invite(w.ben);
      await turnOnPush(w.ben, 'here');
      await w.call(w.ben, 'get', '/api/circle').expect(200);
      expect(hasPush('here')).toBe(true);
      expect((await signUp('omar', { inviteCode })).status).toBe(201);
    });

    it('end when the first answer got lost and all others are signed out again', async () => {
      const copy = { ...w.ben };
      await signOutOthers({ ...w.ben }, 'here');
      const made = await make(copy);
      await signOutOthers(w.ben, 'here');
      const later = await make(copy);
      await w.call(w.ben, 'get', '/api/circle').expect(200);
      await areGone(made);
      await areGone(later);
    });

    it('end when the password changes instead', async () => {
      const copy = { ...w.ben };
      await signOutOthers({ ...w.ben }, 'here');
      const made = await make(copy);
      await changePassword(w.ben, 'here');
      await areGone(made);
      expect((await w.call(copy, 'post', '/api/nfc/invites').send({})).status).toBe(409);
    });
  });

  it('stay when another invite, or those of somebody else, end', async () => {
    const inviteCode = await w.invite(w.ben);
    const waitlistClaimToken = await waitWith(inviteCode);
    await cancel(w.ben, await w.invite(w.ben));
    await w.call(w.ana, 'delete', `/api/nfc/invites/${inviteCode}`).expect(404);
    await w.call(w.ana, 'delete', '/api/nfc/invites').expect(200);
    await changePassword(w.ana);

    const nora = await signUp('nora', { waitlistClaimToken }).expect(201);
    expect(nora.body.connectedWith.handle).toBe('ben');
    await signUp('omar', { inviteCode }).expect(201);
  });

  it('are gone from the database once cancelled, for the version before, which looks at nothing else', async () => {
    const codes = [await w.invite(w.ben), await w.invite(w.ben)];
    await waitWith(codes[0], 'one@example.com');
    await waitWith(codes[1], 'two@example.com');
    await waitWith(await w.invite(w.ana), 'three@example.com');
    const places = () => w.count('waitlist_referrals', 'claim_token_hash IS NOT NULL');
    await cancel(w.ben, codes[0]);
    expect(places()).toBe(2);
    await w.call(w.ben, 'delete', '/api/nfc/invites').expect(200, { ok: true, cancelled: 1 });
    expect(places()).toBe(1);
    expect(w.count('waitlist_signups')).toBe(3); // the news about the iPhone app was promised to all of them
  });

  it('belong to the last invite that was opened, when the same person sent two', async () => {
    const [first, second] = [await w.invite(w.ben), await w.invite(w.ben)];
    const token = await waitWith(second, 'nora@example.com', await waitWith(first));
    expect((await openInvites(w.ben)).map((i) => [i.code, i.waiting])).toEqual([[second, 1], [first, 0]]);
    await cancel(w.ben, first);
    const other = await waitWith(second, 'omar@example.com');
    await signUp('omar', { waitlistClaimToken: other }).expect(201);
    await cancel(w.ben, second);
    await signUp('nora', { waitlistClaimToken: token }).expect(403);
  });

  it('end one by one, when several people invited the same phone', async () => {
    const bens = await w.invite(w.ben);
    const token = await waitWith(await w.invite(w.ana), 'nora@example.com', await waitWith(bens));
    await cancel(w.ben, bens);
    const nora = await signUp('nora', { waitlistClaimToken: token }).expect(201);
    expect(await friendsOf(cookiesOf(nora))).toEqual(['ana']);
  });

  it('count as a use of the invite, so that it never lets in more people than it says', async () => {
    const inviteCode = await w.invite(w.ben);
    const tokens = [await waitWith(inviteCode, 'nora@example.com'), await waitWith(inviteCode, 'omar@example.com')];
    w.srv.db.prepare('UPDATE nfc_invites SET max_uses = 2').run();

    // The app sends both when somebody waits and then signs up through the same link: that is one person
    const nora = await signUp('nora', { inviteCode, waitlistClaimToken: tokens[0] }).expect(201);
    expect(await friendsOf(cookiesOf(nora))).toEqual(['ben']);
    expect((await openInvites(w.ben))[0]).toMatchObject({ uses: 1, waiting: 1 });

    await signUp('omar', { waitlistClaimToken: tokens[1] }).expect(201);
    expect(await openInvites(w.ben)).toEqual([]);
    await signUp('pia', { inviteCode }).expect(403);
  });

  it('tell whoever made the invite how many people wait, and nothing about them', async () => {
    const [quiet, busy] = [await w.invite(w.ben), await w.invite(w.ben)];
    await waitWith(busy, 'nora@example.com');
    const token = await waitWith(busy, 'omar@example.com');
    const waiting = async () => Object.fromEntries((await openInvites(w.ben)).map((i) => [i.code, i.waiting]));
    expect(await waiting()).toEqual({ [quiet]: 0, [busy]: 2 });
    expect(JSON.stringify(await openInvites(w.ben))).not.toMatch(/example\.com|wl_/);
    await signUp('omar', { waitlistClaimToken: token }).expect(201);
    expect(await waiting()).toEqual({ [quiet]: 0, [busy]: 1 });
  });

  it('leave no email address behind when somebody joins another way and later deletes the account', async () => {
    const first = await w.invite(w.ben);
    const waitlistClaimToken = await waitWith(first);
    await cancel(w.ben, first);
    const nora = await signUp('nora', { inviteCode: await w.invite(w.ana), waitlistClaimToken }).expect(201);
    expect(await friendsOf(cookiesOf(nora))).toEqual(['ana']);
    expect(w.srv.db.prepare('SELECT status FROM waitlist_signups').all()).toEqual([{ status: 'joined' }]);
    await w
      .call({ id: nora.body.user.id, handle: 'nora', cookies: cookiesOf(nora) }, 'post', '/api/account/delete')
      .send({ password: 'I am nora' })
      .expect(200);
    expect(w.count('waitlist_signups')).toBe(0);
  });

  it('are counted before a password change ends them, and the answer says how many it ended', async () => {
    for (let i = 0; i < 3; i++) await waitWith(await w.invite(w.ben), `friend${i}@example.com`);
    const old = await w.invite(w.ben);
    await waitWith(old, 'late@example.com');
    w.srv.db.prepare('UPDATE nfc_invites SET expires_at = 1 WHERE code = ?').run(old); // over already: nothing that ends now

    const before = await openInvites(w.ben);
    const { body } = await changePassword(w.ben);
    expect(body).toMatchObject({ invitesCancelled: before.length, waitingCancelled: 3 });
    expect(before.reduce((sum, invite) => sum + invite.waiting, 0)).toBe(3);
    expect(await openInvites(w.ben)).toEqual([]);
  });
});
