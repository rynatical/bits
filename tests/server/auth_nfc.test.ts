import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBitsServer, BitsServerInstance } from '../../server/app.ts';
import { normalizeRecoveryCode } from '../../server/auth.ts';
import { registerUnconnected } from './helpers.ts';

describe('Auth, Recovery Code, Forgot Password & NFC Non-Account Onboarding', () => {
  let tmpDir: string;
  let srv: BitsServerInstance;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-auth-test-'));
    srv = createBitsServer({
      dataDir: tmpDir,
      pushOffline: true,
    });
  });

  afterEach(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('registers a user, returns a one-time recovery code (never stored plaintext), and supports login + forgot-password rotation', async () => {
    const reg = await request(srv.app)
      .post('/api/auth/register')
      .send({
        handle: 'ryan_test',
        displayName: 'Ryan',
        password: 'CorrectHorseBattery99!',
      })
      .expect(201);

    expect(reg.headers['x-bits-app']).toBe('1');
    expect(reg.body.user.handle).toBe('ryan_test');
    expect(reg.body.recoveryCode).toMatch(/^BITS-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(reg.headers['set-cookie']).toBeDefined();

    const firstRecoveryCode: string = reg.body.recoveryCode;
    const firstCookies = reg.headers['set-cookie'];

    // Verify recovery code is NOT stored plaintext in SQLite
    const rawUserRow = srv.db
      .prepare('SELECT recovery_code_hash, password_hash FROM users WHERE handle = ?')
      .get('ryan_test') as { recovery_code_hash: string; password_hash: string };
    expect(rawUserRow.recovery_code_hash).not.toContain(firstRecoveryCode);
    expect(rawUserRow.password_hash).not.toContain('CorrectHorseBattery99!');

    // Authenticated /api/auth/me works
    const me = await request(srv.app).get('/api/auth/me').set('Cookie', firstCookies).expect(200);
    expect(me.body.user.handle).toBe('ryan_test');

    // Wrong password rejected
    await request(srv.app)
      .post('/api/auth/login')
      .send({ handle: 'ryan_test', password: 'WrongPassword123!' })
      .expect(401);

    // Invalid recovery code rejected
    await request(srv.app)
      .post('/api/auth/recover')
      .send({
        handle: 'ryan_test',
        recoveryCode: 'BITS-AAAA-BBBB-CCCC-DDDD',
        newPassword: 'BrandNewPassword42!',
      })
      .expect(401);

    // Valid forgot-password recovery resets password, rotates code, revokes old session
    const rec = await request(srv.app)
      .post('/api/auth/recover')
      .send({
        handle: 'ryan_test',
        recoveryCode: firstRecoveryCode,
        newPassword: 'BrandNewPassword42!',
      })
      .expect(200);

    expect(rec.body.recoveryCode).toMatch(/^BITS-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(rec.body.recoveryCode).not.toBe(firstRecoveryCode);

    // Old session cookie MUST be revoked
    await request(srv.app).get('/api/auth/me').set('Cookie', firstCookies).expect(401);

    // Reusing the old recovery code MUST fail
    await request(srv.app)
      .post('/api/auth/recover')
      .send({
        handle: 'ryan_test',
        recoveryCode: firstRecoveryCode,
        newPassword: 'AnotherPassword88!',
      })
      .expect(401);

    // Login with new password succeeds
    await request(srv.app)
      .post('/api/auth/login')
      .send({ handle: 'ryan_test', password: 'BrandNewPassword42!' })
      .expect(200);
  });

  it('handles NFC invite for a person WITHOUT an account: register -> auto-connect mutually with inviter', async () => {
    // Maya creates account + NFC invite link
    const mayaReg = await request(srv.app)
      .post('/api/auth/register')
      .send({ handle: 'maya', displayName: 'Maya Lin', password: 'MayaPassword123!' })
      .expect(201);
    const mayaCookies = mayaReg.headers['set-cookie'];

    const invRes = await request(srv.app)
      .post('/api/nfc/invites')
      .set('Cookie', mayaCookies)
      .send({ label: 'Blue Bottle Coffee' })
      .expect(201);
    const inviteCode: string = invRes.body.invite.code;
    expect(invRes.body.invite.url).toContain(`/connect/${inviteCode}`);

    // Unauthenticated person taps NFC tag -> public preview shows ONLY inviter basics (zero private posts!)
    const preview = await request(srv.app).get(`/api/nfc/invites/${inviteCode}`).expect(200);
    expect(preview.body.inviter.displayName).toBe('Maya Lin');
    expect(preview.body.inviter.handle).toBe('maya');
    expect(preview.body.posts).toBeUndefined();

    // Person creates an account via NFC invite -> automatically mutually connected!
    const alexReg = await request(srv.app)
      .post('/api/auth/register')
      .send({
        handle: 'alex',
        displayName: 'Alex Rivera',
        password: 'AlexPassword123!',
        inviteCode,
      })
      .expect(201);
    const alexCookies = alexReg.headers['set-cookie'];
    expect(alexReg.body.connectedWith?.handle).toBe('maya');

    // Both Maya and Alex see each other in their mutual circle (no asymmetric followers!)
    const alexCircle = await request(srv.app)
      .get('/api/circle')
      .set('Cookie', alexCookies)
      .expect(200);
    expect(alexCircle.body.friends.map((f: { handle: string }) => f.handle)).toContain('maya');

    const mayaCircle = await request(srv.app)
      .get('/api/circle')
      .set('Cookie', mayaCookies)
      .expect(200);
    expect(mayaCircle.body.friends.map((f: { handle: string }) => f.handle)).toContain('alex');

    // Maya received an nfc_connect notification
    const mayaNotifs = await request(srv.app)
      .get('/api/notifications')
      .set('Cookie', mayaCookies)
      .expect(200);
    expect(
      mayaNotifs.body.notifications.some(
        (n: { kind: string }) => n.kind === 'nfc_connect'
      )
    ).toBe(true);
  });

  it('enforces Apple ID email on NFC waitlist, remembers multiple inviters, retroactively connects on signup, and restricts CSV export to admin', async () => {
    // Ryan (admin) and Maya (member) both create NFC invites
    const ryanReg = await request(srv.app)
      .post('/api/auth/register')
      .send({ handle: 'ryan', displayName: 'Ryan', password: 'RyanPassword123!' })
      .expect(201);
    const ryanCookies = ryanReg.headers['set-cookie'];

    const mayaReg = await registerUnconnected(srv, { handle: 'maya', displayName: 'Maya Lin', password: 'MayaPassword123!' });
    const mayaCookies = mayaReg.headers['set-cookie'];

    const ryanInv = await request(srv.app)
      .post('/api/nfc/invites')
      .set('Cookie', ryanCookies)
      .send({ label: 'Coffee Shop Tap' })
      .expect(201);
    const mayaInv = await request(srv.app)
      .post('/api/nfc/invites')
      .set('Cookie', mayaCookies)
      .send({ label: 'Park Tap' })
      .expect(201);

    // Missing or invalid Apple ID email MUST be rejected (400)
    await request(srv.app)
      .post('/api/waitlist')
      .send({ appleIdEmail: '', inviteCode: ryanInv.body.invite.code })
      .expect(400);
    await request(srv.app)
      .post('/api/waitlist')
      .send({ appleIdEmail: 'not-an-email', inviteCode: ryanInv.body.invite.code })
      .expect(400);

    // Friend (Alex) taps Ryan's NFC -> joins waitlist with Apple ID email
    const wl1 = await request(srv.app)
      .post('/api/waitlist')
      .send({
        appleIdEmail: 'Alex.Test@iCloud.com',
        displayName: 'Alex Rivera',
        deviceType: 'ios',
        inviteCode: ryanInv.body.invite.code,
      })
      .expect(201);
    expect(wl1.body.tappedInBy.handle).toBe('ryan');
    expect(wl1.body.claimToken).toBeTruthy();

    // Next day, Alex ALSO taps Maya's NFC with the same Apple ID email -> BOTH inviters remembered!
    const wl2 = await request(srv.app)
      .post('/api/waitlist')
      .send({
        appleIdEmail: 'alex.test@icloud.com',
        deviceType: 'ios',
        inviteCode: mayaInv.body.invite.code,
        waitlistClaimToken: wl1.body.claimToken,
      })
      .expect(201);
    expect(wl2.body.tappedInBy.handle).toBe('maya');

    // Non-admin Maya cannot view admin waitlist (403)
    await request(srv.app).get('/api/admin/waitlist').set('Cookie', mayaCookies).expect(403);

    // Admin Ryan sees Alex with BOTH inviters + valid TestFlight CSV
    const adminList = await request(srv.app)
      .get('/api/admin/waitlist')
      .set('Cookie', ryanCookies)
      .expect(200);
    expect(adminList.body.pendingCount).toBe(1);
    expect(adminList.body.entries[0].appleIdEmail).toBe('alex.test@icloud.com');
    expect(adminList.body.entries[0].tappedInBy.map((t: { handle: string }) => t.handle).sort()).toEqual([
      'maya',
      'ryan',
    ]);
    expect(adminList.body.testFlightCsv).toContain('First Name,Last Name,Email');
    expect(adminList.body.testFlightCsv).toContain('"Alex","Rivera","alex.test@icloud.com"');

    // Weeks later, Alex gets TestFlight and registers with the claim token saved on their phone (NO inviteCode needed!)
    const alexReg = await request(srv.app)
      .post('/api/auth/register')
      .send({
        handle: 'alex',
        displayName: 'Alex Rivera',
        password: 'AlexPassword123!',
        waitlistClaimToken: wl2.body.claimToken,
      })
      .expect(201);
    const alexCookies = alexReg.headers['set-cookie'];
    expect(
      alexReg.body.retroactiveConnections.map((c: { handle: string }) => c.handle).sort()
    ).toEqual(['maya', 'ryan']);

    // Alex is now mutually connected with BOTH Ryan and Maya automatically!
    const alexCircle = await request(srv.app).get('/api/circle').set('Cookie', alexCookies).expect(200);
    expect(alexCircle.body.friends.map((f: { handle: string }) => f.handle).sort()).toEqual(['maya', 'ryan']);

    // Waitlist entry flips to 'joined'
    const adminListAfter = await request(srv.app)
      .get('/api/admin/waitlist')
      .set('Cookie', ryanCookies)
      .expect(200);
    expect(adminListAfter.body.pendingCount).toBe(0);
    expect(adminListAfter.body.entries[0].status).toBe('joined');
  });

  describe('normalizeRecoveryCode (pasted notes, lowercase, missing dashes)', () => {
    it('extracts and canonicalizes a BITS recovery code from pasted text, lowercase, or missing dashes', () => {
      const want = 'BITS-ABCD-EFGH-JKLM-NPQR';
      expect(normalizeRecoveryCode('BITS-ABCD-EFGH-JKLM-NPQR')).toBe(want);
      expect(normalizeRecoveryCode('bits-abcd-efgh-jklm-npqr')).toBe(want);
      expect(normalizeRecoveryCode('bits recovery code (@name): BITS-ABCD-EFGH-JKLM-NPQR')).toBe(want);
      expect(normalizeRecoveryCode('  bits recovery code (@name): bits-abcd-efgh-jklm-npqr \n')).toBe(want);
      expect(normalizeRecoveryCode('bits recovery code (@bits23456789abcdefgh): BITS-ABCD-EFGH-JKLM-NPQR')).toBe(want);
      expect(normalizeRecoveryCode('bits recovery code for alice: BITS-ABCD-EFGH-JKLM-NPQR.')).toBe(want);
      expect(normalizeRecoveryCode('BITSABCDEFGHJKLMNPQR')).toBe(want);
      expect(normalizeRecoveryCode('bitsabcdefghjklmnpqr')).toBe(want);
      expect(normalizeRecoveryCode('bits recovery code (@name): BITSABCDEFGHJKLMNPQR')).toBe(want);
      expect(normalizeRecoveryCode('BITS ABCD EFGH JKLM NPQR')).toBe(want);
      expect(normalizeRecoveryCode('bits recovery code (@name): bits abcd efgh jklm npqr')).toBe(want);
      expect(normalizeRecoveryCode('BITS–ABCD–EFGH–JKLM–NPQR')).toBe(want);
      expect(normalizeRecoveryCode('ABCD-EFGH-JKLM-NPQR')).toBe(want);
      expect(normalizeRecoveryCode('abcdefghjklmnpqr')).toBe(want);
      // Invalid or mangled codes are NOT falsely extracted
      expect(normalizeRecoveryCode('MYBITS-ABCD-EFGH-JKLM-NPQR')).toBe('MYBITS-ABCD-EFGH-JKLM-NPQR');
      expect(normalizeRecoveryCode('BITS-ABCD-EFGH-JKLM-NPQRX')).toBe('BITS-ABCD-EFGH-JKLM-NPQRX');
      expect(normalizeRecoveryCode('   ')).toBe('');
    });

    it('accepts pasted notes, lowercase, and dashless codes on /api/auth/recovery-code/saved and /api/auth/recover', async () => {
      const reg = await request(srv.app)
        .post('/api/auth/register')
        .send({ handle: 'maya', displayName: 'Maya', password: 'MayaPassword123!' })
        .expect(201);
      const cookies = reg.headers['set-cookie'];

      // Generate a new recovery code and confirm it using the "Copy Code for Notes" pasted text
      const made = await request(srv.app)
        .post('/api/auth/recovery-code')
        .set('Cookie', cookies)
        .send({ password: 'MayaPassword123!' })
        .expect(200);
      const code1: string = made.body.recoveryCode;

      await request(srv.app)
        .post('/api/auth/recovery-code/saved')
        .set('Cookie', cookies)
        .send({ recoveryCode: `bits recovery code (@maya): ${code1.toLowerCase()}` })
        .expect(200);

      // Recover using pasted "Copy Code for Notes" format
      const rec1 = await request(srv.app)
        .post('/api/auth/recover')
        .send({
          handle: 'maya',
          recoveryCode: `bits recovery code (@maya): ${code1}`,
          newPassword: 'NextPassword456!',
        })
        .expect(200);
      const code2: string = rec1.body.recoveryCode;

      // Recover again using lowercase code without dashes
      await request(srv.app)
        .post('/api/auth/recover')
        .send({
          handle: 'maya',
          recoveryCode: code2.replace(/-/g, '').toLowerCase(),
          newPassword: 'ThirdPassword789!',
        })
        .expect(200);
    });
  });
});
