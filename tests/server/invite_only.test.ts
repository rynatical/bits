import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BitsServerInstance, createBitsServer } from '../../server/app.ts';
import { openBitsDatabase } from '../../server/db.ts';
import { registerUnconnected } from './helpers.ts';

describe('Signup is invite-only', () => {
  let tmpDir: string;
  let srv: BitsServerInstance;
  let ryan: string[];
  let maya: string[];

  const cookiesOf = (res: request.Response) => res.headers['set-cookie'] as unknown as string[];
  const signup = (handle: string, extra: Record<string, unknown> = {}) =>
    request(srv.app)
      .post('/api/auth/register')
      .send({ handle, displayName: handle, password: 'Password123!', ...extra });
  const inviteFrom = async (cookies: string[]) =>
    (await request(srv.app).post('/api/nfc/invites').set('Cookie', cookies).send({}).expect(201)).body.invite
      .code as string;
  const joinWaitlist = async (extra: Record<string, unknown>) =>
    (
      await request(srv.app)
        .post('/api/waitlist')
        .send({ appleIdEmail: 'alex@example.com', displayName: 'Alex', ...extra })
        .expect(201)
    ).body.claimToken as string;
  const circleOf = async (cookies: string[]) =>
    (await request(srv.app).get('/api/circle').set('Cookie', cookies).expect(200)).body.friends
      .map((f: { handle: string }) => f.handle)
      .sort();

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-invite-test-'));
    srv = createBitsServer({ dataDir: tmpDir, pushOffline: true });
    ryan = cookiesOf(await signup('ryan').expect(201)); // the first account needs no invite
    maya = cookiesOf(
      await registerUnconnected(srv, { handle: 'maya', displayName: 'Maya', password: 'Password123!' })
    );
  });

  afterEach(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects signup without a usable invite', async () => {
    const expired = await inviteFrom(ryan);
    srv.db.prepare('UPDATE nfc_invites SET expires_at = 1 WHERE code = ?').run(expired);
    const usedUp = await inviteFrom(ryan);
    srv.db.prepare('UPDATE nfc_invites SET uses = max_uses WHERE code = ?').run(usedUp);

    const bare = await signup('stranger').expect(403);
    await signup('stranger', { inviteCode: 'made-up' }).expect(403);
    await signup('stranger', { inviteCode: expired }).expect(403);
    await signup('stranger', { inviteCode: usedUp }).expect(403);
    await signup('stranger', { waitlistClaimToken: 'made-up' }).expect(403);

    expect(bare.body.error).toMatch(/invite/i);
    expect(srv.db.prepare('SELECT COUNT(*) AS c FROM users').get()).toEqual({ c: 2 });
  });

  it('keeps its word to write about the iPhone app, also to whoever made an account meanwhile', async () => {
    const waitlistClaimToken = await joinWaitlist({ inviteCode: await inviteFrom(ryan) });
    await signup('alex', { waitlistClaimToken }).expect(201);
    const list = (await request(srv.app).get('/api/admin/waitlist').set('Cookie', ryan).expect(200)).body;
    expect(list.entries[0]).toMatchObject({ appleIdEmail: 'alex@example.com', status: 'joined' });
    expect(list.testFlightCsv).toContain('"alex@example.com"');
  });

  it('says in plain words why an invite does not work, wherever it is used', async () => {
    const expired = await inviteFrom(ryan);
    srv.db.prepare('UPDATE nfc_invites SET expires_at = 1 WHERE code = ?').run(expired);
    const usedUp = await inviteFrom(ryan);
    srv.db.prepare('UPDATE nfc_invites SET uses = max_uses WHERE code = ?').run(usedUp);
    const because = {
      [expired]: 'This invite has expired. Ask your friend for a new one.',
      [usedUp]: 'This invite has been used as often as it can be. Ask your friend for a new one.',
      'made-up': "This invite doesn't work. Check the link, or ask your friend for a new one.",
    };
    for (const [code, error] of Object.entries(because)) {
      const seen = await request(srv.app).get(`/api/nfc/invites/${code}`).expect(404);
      const accepted = await request(srv.app).post(`/api/nfc/invites/${code}/accept`).set('Cookie', maya).expect(404);
      const joined = await signup('stranger', { inviteCode: code }).expect(403);
      const told = await request(srv.app).post('/api/waitlist').send({ appleIdEmail: 'a@example.com', inviteCode: code }).expect(404);
      expect([seen, accepted, joined, told].map((res) => res.body)).toEqual(Array(4).fill({ error }));
    }
    const own = await request(srv.app).post(`/api/nfc/invites/${await inviteFrom(ryan)}/accept`).set('Cookie', ryan).expect(404);
    expect(own.body.error).toBe('This is your own invite. Let a friend open it.');
    expect((await signup('stranger').expect(403)).body.error).toBe(
      'bits is invite-only. Ask a friend who is already here for an invite.'
    );
    const email = await request(srv.app).post('/api/waitlist').send({ appleIdEmail: 'nobody' }).expect(400);
    expect(email.body.error).toBe("That doesn't look like an email address.");
  });

  it('brings nobody back with an invite from before the friendship ended, and does not say why', async () => {
    const old = await inviteFrom(ryan);
    await request(srv.app).post(`/api/nfc/invites/${old}/accept`).set('Cookie', maya).expect(200);
    const [friend] = (await request(srv.app).get('/api/circle').set('Cookie', ryan).expect(200)).body.friends;
    await request(srv.app).delete(`/api/circle/${friend.id}`).set('Cookie', ryan).expect(200);
    const res = await request(srv.app).post(`/api/nfc/invites/${old}/accept`).set('Cookie', maya).expect(404);
    expect(res.body.error).toBe("This invite doesn't work. Check the link, or ask your friend for a new one.");
  });

  it('tells the person who invited in plain words', async () => {
    await signup('eve', { displayName: 'Eve', inviteCode: await inviteFrom(ryan) }).expect(201);
    const claim = await joinWaitlist({ inviteCode: await inviteFrom(ryan) });
    await signup('alex', { displayName: 'Alex', waitlistClaimToken: claim }).expect(201);
    const { notifications } = (await request(srv.app).get('/api/notifications').set('Cookie', ryan).expect(200)).body;
    expect(notifications.map((n: { body: string }) => n.body).sort()).toEqual([
      'Alex is in your circle now',
      'Eve is in your circle now',
    ]);
  });

  it('tells the app when a new server still waits for its first account, and only then', async () => {
    const fresh = createBitsServer({ dataDir: path.join(tmpDir, 'fresh'), pushOffline: true });
    try {
      expect((await request(fresh.app).get('/healthz').expect(200)).body.firstAccount).toBe(true);
      await request(fresh.app)
        .post('/api/auth/register')
        .send({ handle: 'host', displayName: 'Host', password: 'Password123!' })
        .expect(201);
      expect((await request(fresh.app).get('/healthz').expect(200)).body.firstAccount).toBe(false);
    } finally {
      await fresh.close();
    }
    expect((await request(srv.app).get('/healthz').expect(200)).body.firstAccount).toBe(false);
  });

  it('accepts signup with a valid invite and connects the two people', async () => {
    const res = await signup('alex', { inviteCode: await inviteFrom(ryan) }).expect(201);

    expect(await circleOf(cookiesOf(res))).toEqual(['ryan']);
  });

  it('accepts the claim token saved when joining the waitlist, once', async () => {
    const token = await joinWaitlist({ inviteCode: await inviteFrom(ryan) });

    const res = await signup('alex', { waitlistClaimToken: token }).expect(201);

    expect(await circleOf(cookiesOf(res))).toEqual(['ryan']);
    await signup('alex_again', { waitlistClaimToken: token }).expect(403);
  });

  it('does not connect someone who only knows a waitlisted email', async () => {
    await joinWaitlist({ inviteCode: await inviteFrom(ryan) });

    await signup('impostor', { appleIdEmail: 'alex@example.com' }).expect(403);
    const invitedByMaya = await signup('impostor', {
      appleIdEmail: 'alex@example.com',
      inviteCode: await inviteFrom(maya),
    }).expect(201);

    expect(await circleOf(cookiesOf(invitedByMaya))).toEqual(['maya']);
  });

  it('gives nothing to someone who re-submits a waitlisted email without an invite', async () => {
    await joinWaitlist({ inviteCode: await inviteFrom(ryan) });

    const token = await joinWaitlist({ displayName: 'Not Alex' });

    await signup('impostor', { waitlistClaimToken: token }).expect(403);
    expect(srv.db.prepare('SELECT display_name FROM waitlist_signups').all()).toEqual([{ display_name: 'Alex' }]);
  });

  it('connects a re-submitted email only to the inviter whose invite was presented', async () => {
    const alexToken = await joinWaitlist({ inviteCode: await inviteFrom(ryan) });
    const impostorToken = await joinWaitlist({ inviteCode: await inviteFrom(maya) });

    const impostor = await signup('impostor', { waitlistClaimToken: impostorToken }).expect(201);
    const alex = await signup('alex', { waitlistClaimToken: alexToken }).expect(201);

    expect(await circleOf(cookiesOf(impostor))).toEqual(['maya']);
    expect(await circleOf(cookiesOf(alex))).toEqual(['ryan']);
  });

  it('collects several inviters when the same phone sends its earlier claim token along', async () => {
    const first = await joinWaitlist({ inviteCode: await inviteFrom(ryan) });
    const second = await joinWaitlist({ inviteCode: await inviteFrom(maya), waitlistClaimToken: first });

    const alex = await signup('alex', { waitlistClaimToken: second }).expect(201);

    expect(await circleOf(cookiesOf(alex))).toEqual(['maya', 'ryan']);
  });

  it('puts the public address in invite links, whichever address the app was opened through', async () => {
    const saved = { origin: process.env.BITS_PUBLIC_ORIGIN, proxy: process.env.BITS_TRUST_PROXY };
    process.env.BITS_PUBLIC_ORIGIN = 'https://bits.example';
    process.env.BITS_TRUST_PROXY = '1';
    const dir = path.join(tmpDir, 'proxied');
    const proxied = createBitsServer({ dataDir: dir, pushOffline: true });
    try {
      const host = cookiesOf(
        await request(proxied.app)
          .post('/api/auth/register')
          .send({ handle: 'host', displayName: 'Host', password: 'Password123!' })
          .expect(201)
      );

      const res = await request(proxied.app)
        .post('/api/nfc/invites')
        .set('Cookie', host)
        .set('X-Forwarded-Host', 'private-address.internal')
        .send({})
        .expect(201);

      // The QR code, Copy NFC Link and the NFC tag writer all use this one value.
      expect(res.body.invite.url).toBe(`https://bits.example/connect/${res.body.invite.code}`);
    } finally {
      await proxied.close();
      if (saved.origin === undefined) delete process.env.BITS_PUBLIC_ORIGIN;
      else process.env.BITS_PUBLIC_ORIGIN = saved.origin;
      if (saved.proxy === undefined) delete process.env.BITS_TRUST_PROXY;
      else process.env.BITS_TRUST_PROXY = saved.proxy;
    }
  });

  it('adds the claim token column to a schema v3 database', () => {
    const dir = path.join(tmpDir, 'v3');
    fs.mkdirSync(dir);
    const v3 = new DatabaseSync(path.join(dir, 'bits.db'));
    v3.exec(`CREATE TABLE waitlist_referrals (
      waitlist_id TEXT NOT NULL, inviter_user_id TEXT NOT NULL, invite_code TEXT NOT NULL,
      met_context TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, PRIMARY KEY (waitlist_id, inviter_user_id));
      PRAGMA user_version = 3;`);
    v3.close();

    openBitsDatabase(dir).close();
    const db = openBitsDatabase(dir); // and opening it again must not fail

    expect(db.prepare("SELECT name FROM pragma_table_info('waitlist_referrals')").all()).toContainEqual({
      name: 'claim_token_hash',
    });
    db.close();
  });
});
