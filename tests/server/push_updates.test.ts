import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBitsServer, BitsServerInstance } from '../../server/app.ts';
import { registerUnconnected } from './helpers.ts';

function generateValidPushKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const p256dh = ecdh.getPublicKey().toString('base64url');
  const auth = crypto.randomBytes(16).toString('base64url');
  return { p256dh, auth };
}

describe('GC Hub-Style Web Push, Notification Preferences & Graceful Updates', () => {
  let tmpDir: string;
  let srv: BitsServerInstance;
  let cookies: string[];

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-push-test-'));
    srv = createBitsServer({
      dataDir: tmpDir,
      pushOffline: true,
    });
    const reg = await request(srv.app)
      .post('/api/auth/register')
      .send({ handle: 'admin_ryan', displayName: 'Ryan', password: 'AdminPassword123!' })
      .expect(201);
    cookies = reg.headers['set-cookie'];
  });

  afterEach(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('serves /sw.js and /manifest.webmanifest without auth and with correct cache headers', async () => {
    const sw = await request(srv.app).get('/sw.js').expect(200);
    expect(sw.headers['cache-control']).toBe('private, no-cache'); // private: CDNs must not store it
    expect(sw.headers['service-worker-allowed']).toBe('/');
    expect(sw.text).toContain('skipWaiting');
    expect(sw.text).toContain('notificationclick');

    const manifest = await request(srv.app).get('/manifest.webmanifest').expect(200);
    expect(manifest.headers['content-type']).toContain('manifest+json');
    expect(manifest.body.display).toBe('standalone');
    expect(manifest.body.theme_color).toBe('#000000');
  });

  it('generates VAPID key lazily, enforces SSRF allowlist, masks endpoints with 16-hex SHA-256, and updates notification prefs', async () => {
    const keyRes = await request(srv.app).get('/api/push/key').set('Cookie', cookies).expect(200);
    expect(keyRes.headers['cache-control']).toContain('no-store');
    const pubBuf = Buffer.from(keyRes.body.publicKey, 'base64url');
    expect(pubBuf.length).toBe(65);
    expect(pubBuf[0]).toBe(0x04);

    // SSRF attempt (localhost / arbitrary host) MUST be rejected
    const keys = generateValidPushKeys();
    await request(srv.app)
      .post('/api/push/subscribe')
      .set('Cookie', cookies)
      .send({
        endpoint: 'https://127.0.0.1/internal',
        keys,
      })
      .expect(400);

    await request(srv.app)
      .post('/api/push/subscribe')
      .set('Cookie', cookies)
      .send({
        endpoint: 'https://evil.example.com/push',
        keys,
      })
      .expect(400);

    // Valid Apple Push endpoint succeeds
    const appleEndpoint = 'https://web.push.apple.com/QTestSubscriptionToken12345';
    const subRes = await request(srv.app)
      .post('/api/push/subscribe')
      .set('Cookie', cookies)
      .set('User-Agent', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/605.1.15')
      .send({ endpoint: appleEndpoint, keys })
      .expect(200);
    expect(subRes.body.device.service).toBe('Apple (Safari)');

    // Device listing MUST NOT expose raw endpoint or keys
    const expectedKey = crypto.createHash('sha256').update(appleEndpoint).digest('hex').slice(0, 16);
    const listRes = await request(srv.app)
      .get(`/api/push/devices?here=${expectedKey}`)
      .set('Cookie', cookies)
      .expect(200);
    expect(JSON.stringify(listRes.body)).not.toContain(appleEndpoint);
    expect(JSON.stringify(listRes.body)).not.toContain(keys.p256dh);
    expect(listRes.body.here.on).toBe(true);
    expect(listRes.body.here.mine).toBe(true);
    expect(listRes.body.devices[0].endpointKey).toBe(expectedKey);

    // Test push succeeds in offline test mode
    const testRes = await request(srv.app)
      .post('/api/push/test')
      .set('Cookie', cookies)
      .send({ id: listRes.body.devices[0].id })
      .expect(200);
    expect(testRes.body.ok).toBe(true);

    // Granular notification preferences update cleanly
    const prefRes = await request(srv.app)
      .patch('/api/notifications/prefs')
      .set('Cookie', cookies)
      .send({ replies: true, mentions: true, videoReplies: false, nfcConnects: true, dailyPrompt: true })
      .expect(200);
    expect(prefRes.body.prefs.videoReplies).toBe(false);
    expect(prefRes.body.prefs.postShares).toBeUndefined();
  });

  it('serves non-blocking /healthz, in-memory /api/live event bus with bootId reset, and update status', async () => {
    const h = await request(srv.app).get('/healthz').expect(200);
    expect(h.headers['x-bits-app']).toBe('1');
    expect(h.body.status).toBe('ok');
    expect(h.body.bootId).toBeTruthy();
    expect(h.body.version).toBeTruthy();

    // Mismatched bootId triggers non-destructive reset: true
    const liveReset = await request(srv.app)
      .get('/api/live?since=oldboot:5')
      .set('Cookie', cookies)
      .expect(200);
    expect(liveReset.body.reset).toBe(true);
    expect(liveReset.body.bootId).toBe(h.body.bootId);

    // Matching bootId does not reset
    const liveOk = await request(srv.app)
      .get(`/api/live?since=${h.body.bootId}:${liveReset.body.seq}`)
      .set('Cookie', cookies)
      .expect(200);
    expect(liveOk.body.reset).toBe(false);

    // Update status endpoint reports current version, busy state & repo mode
    const upd = await request(srv.app)
      .get('/api/updates/status')
      .set('Cookie', cookies)
      .expect(200);
    expect(upd.body.currentVersion).toBeTruthy();
    expect(Array.isArray(upd.body.busy)).toBe(true);
    expect(Array.isArray(upd.body.blocking)).toBe(true);
  });

  it('keeps every testing and technical tool for the admin account', async () => {
    const member = (
      await registerUnconnected(srv, { handle: 'member', displayName: 'Member', password: 'Password123!' })
    ).headers['set-cookie'] as unknown as string[];
    const tools = [
      ['get', '/api/admin/status'],
      ['get', '/api/admin/waitlist'],
      ['post', '/api/prompt/trigger'],
      ['post', '/api/push/test'],
      ['get', '/api/updates/status'],
      ['post', '/api/updates/check'],
      ['post', '/api/updates/apply'],
      ['get', '/api/pqc/public-key'],
      ['post', '/api/pqc/handshake'],
      ['post', '/api/pqc/echo'],
    ] as const;

    for (const [method, url] of tools) {
      const asMember = await request(srv.app)[method](url).set('Cookie', member).set('X-Bits-Client', '1');
      expect([url, asMember.status]).toEqual([url, 403]);
      const asNobody = await request(srv.app)[method](url).set('X-Bits-Client', '1');
      expect([url, asNobody.status]).toEqual([url, 401]);
    }

    const status = await request(srv.app).get('/api/admin/status').set('Cookie', cookies).expect(200);
    expect(status.body.cache.cachedItems).toBeTypeOf('number');
    expect(status.body.prompt.todayState).toBeTruthy();
    const publicHealth = await request(srv.app).get('/healthz').expect(200);
    expect(publicHealth.body).not.toHaveProperty('cacheStats');
    expect(publicHealth.body).not.toHaveProperty('pid');
  });

  it('schedules and automatically fires the random awake-hours Daily Prompt once per day without leaking time or question', async () => {
    const schedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-sched-test-'));
    const schedSrv = createBitsServer({
      dataDir: schedDir,
      pushOffline: true,
      enablePromptScheduler: true,
    });
    try {
      const reg = await request(schedSrv.app)
        .post('/api/auth/register')
        .send({ handle: 'host', displayName: 'Host', password: 'HostPassword123!' })
        .expect(201);
      const hostCookies = reg.headers['set-cookie'];

      // Pick a deterministic morning timestamp (8:00 AM local)
      const morning = new Date();
      morning.setHours(8, 0, 0, 0);
      const plan = schedSrv.promptScheduler.ensureScheduleForDate(morning.getTime());
      expect(plan.triggered).toBe(false);
      expect(plan.scheduledAt).toBeGreaterThanOrEqual(morning.getTime());

      // Public status hides scheduledAt & question
      const pubStatus = schedSrv.promptScheduler.getPublicStatus(morning.getTime());
      expect(pubStatus.todayState).toBe('scheduled');
      expect((pubStatus as unknown as Record<string, unknown>).scheduledAt).toBeUndefined();

      // Tick BEFORE scheduled time -> does not fire
      expect(await schedSrv.promptScheduler.tick(plan.scheduledAt - 60_000)).toBe(false);

      // Tick AT scheduled time -> fires automatically and sends generic push notification!
      expect(await schedSrv.promptScheduler.tick(plan.scheduledAt + 1000)).toBe(true);
      // Second tick on same day -> MUST NOT double-fire!
      expect(await schedSrv.promptScheduler.tick(plan.scheduledAt + 5000)).toBe(false);

      const notifs = await request(schedSrv.app)
        .get('/api/notifications')
        .set('Cookie', hostCookies)
        .expect(200);
      const promptNotif = notifs.body.notifications.find((n: { kind: string }) => n.kind === 'daily_prompt');
      expect(promptNotif).toBeDefined();
      expect(promptNotif.body).toBe('Time to share a bit of yourself. 10 minutes left.');

      const today = await request(schedSrv.app)
        .get('/api/prompt/today')
        .set('Cookie', hostCookies)
        .expect(200);
      expect(today.body.prompt).toBeTruthy();
      expect(today.body.scheduler.todayState).toBe('triggered');
    } finally {
      await schedSrv.close();
      fs.rmSync(schedDir, { recursive: true, force: true });
    }
  });

  it('protects POST /api/updates/deploy with constant-time BITS_DEPLOY_TOKEN auth and supports dryRun', async () => {
    const prev = process.env.BITS_DEPLOY_TOKEN;
    try {
      // Disabled when unset (503)
      delete process.env.BITS_DEPLOY_TOKEN;
      await request(srv.app).post('/api/updates/deploy').send({ dryRun: true }).expect(503);

      // Configured token (>= 24 chars)
      process.env.BITS_DEPLOY_TOKEN = 'bits-super-secret-deploy-token-999999';

      // Missing token -> 401
      await request(srv.app).post('/api/updates/deploy').send({ dryRun: true }).expect(401);

      // Wrong token -> 403
      await request(srv.app)
        .post('/api/updates/deploy')
        .set('Authorization', 'Bearer wrong-token-value-1234567890')
        .send({ dryRun: true })
        .expect(403);

      // Valid Bearer token -> 200 dry-run without needing session cookies!
      const ok = await request(srv.app)
        .post('/api/updates/deploy')
        .set('Authorization', 'Bearer bits-super-secret-deploy-token-999999')
        .send({ dryRun: true, checkFirst: false })
        .expect(200);
      expect(ok.body.ok).toBe(true);
      expect(ok.body.mode).toBe('dry-run');
    } finally {
      if (prev === undefined) delete process.env.BITS_DEPLOY_TOKEN;
      else process.env.BITS_DEPLOY_TOKEN = prev;
    }
  });
});
