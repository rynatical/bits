import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BitsServerInstance, createBitsServer } from '../../server/app.ts';
import { newTokenArrived, rememberReplaced } from '../../server/replacedTokens.ts';
import { registerUnconnected } from './helpers.ts';
import { isBlockedPushIp } from '../../server/push.ts';

function makeSignedFakeJpeg(): Buffer {
  const markerText = Buffer.from('BITS_VERIFIED_V1|res=720p|ts=999999', 'ascii');
  const segLen = markerText.length + 2;
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xfe, (segLen >> 8) & 0xff, segLen & 0xff]),
    markerText,
    Buffer.from([0xff, 0xd9]),
  ]);
}

function generateValidPushKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: crypto.randomBytes(16).toString('base64url'),
  };
}

describe('Gauntlet Security & Persistence Regression Suite (C1-C5, H1-H7, M1-M5)', () => {
  let tmpDir: string;
  let srv: BitsServerInstance;
  let ryanCookies: string[]; // admin (first user)
  let mayaCookies: string[]; // member connected to ryan & jordan
  let jordanCookies: string[]; // member connected ONLY to maya

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-gauntlet-test-'));
    srv = createBitsServer({
      dataDir: tmpDir,
      pushOffline: true,
      atRestPqc: true,
    });

    const r1 = await request(srv.app)
      .post('/api/auth/register')
      .send({ handle: 'ryan', displayName: 'Ryan', password: 'Password123!' })
      .expect(201);
    ryanCookies = r1.headers['set-cookie'];

    const r2 = await registerUnconnected(srv, { handle: 'maya', displayName: 'Maya', password: 'Password123!' });
    mayaCookies = r2.headers['set-cookie'];

    const r3 = await registerUnconnected(srv, { handle: 'jordan', displayName: 'Jordan', password: 'Password123!' });
    jordanCookies = r3.headers['set-cookie'];

    // Connect Ryan <-> Maya and Maya <-> Jordan (NOT Ryan <-> Jordan)
    const inv1 = await request(srv.app).post('/api/nfc/invites').set('Cookie', ryanCookies).send({}).expect(201);
    await request(srv.app)
      .post(`/api/nfc/invites/${inv1.body.invite.code}/accept`)
      .set('Cookie', mayaCookies)
      .expect(200);

    const inv2 = await request(srv.app).post('/api/nfc/invites').set('Cookie', mayaCookies).send({}).expect(201);
    await request(srv.app)
      .post(`/api/nfc/invites/${inv2.body.invite.code}/accept`)
      .set('Cookie', jordanCookies)
      .expect(200);
  });

  afterEach(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('C5: a new server starts with no accounts, and app files cannot be posted as camera media', async () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-empty-prod-'));
    const prodSrv = createBitsServer({ dataDir: emptyDir, pushOffline: true });
    try {
      const count = (prodSrv.db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c;
      expect(count).toBe(0);
    } finally {
      await prodSrv.close();
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }

    await request(srv.app)
      .post('/api/posts')
      .set('Cookie', ryanCookies)
      .send({ type: 'photo', mediaUrl: '/icons/app-512.png' })
      .expect(400);
  });

  it('C1 & H6: blocks SVG/HTML stored XSS uploads, encrypts verified media at rest with PQC, and serves with sandbox CSP + nosniff', async () => {
    const svgPayload = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    await request(srv.app)
      .post('/api/media/upload')
      .set('Cookie', ryanCookies)
      .send({ kind: 'audio', mimeType: 'image/svg+xml', dataBase64: svgPayload.toString('base64') })
      .expect(400);

    await request(srv.app)
      .post('/api/media/upload')
      .set('Cookie', ryanCookies)
      .send({ kind: 'photo', mimeType: 'image/jpeg', dataBase64: svgPayload.toString('base64') })
      .expect(400);

    const jpeg = makeSignedFakeJpeg();
    const up = await request(srv.app)
      .post('/api/media/upload')
      .set('Cookie', ryanCookies)
      .send({ kind: 'photo', mimeType: 'image/jpeg', dataBase64: jpeg.toString('base64') })
      .expect(201);

    // On-disk file is PQC-encrypted JSON envelope, NOT plaintext JPEG bytes!
    const onDisk = fs.readFileSync(path.join(tmpDir, 'media', up.body.mediaKey));
    expect(onDisk[0]).not.toBe(0xff);
    expect(onDisk.toString('utf8')).toContain('mlkemCiphertext');

    // Authorized fetch decrypts transparently with strict nosniff + sandbox CSP + private cache!
    const got = await request(srv.app).get(up.body.mediaUrl).set('Cookie', mayaCookies).expect(200);
    expect(got.headers['x-content-type-options']).toBe('nosniff');
    expect(got.headers['content-security-policy']).toContain('sandbox');
    expect(got.headers['cache-control']).toContain('private');
    expect(Buffer.compare(got.body, jpeg)).toBe(0);
  });

  it('C2: enforces auth + circle gating on /media/:key and uses unpredictable random keys', async () => {
    const jpeg = makeSignedFakeJpeg();
    const up1 = await request(srv.app)
      .post('/api/media/upload')
      .set('Cookie', ryanCookies)
      .send({ kind: 'photo', mimeType: 'image/jpeg', dataBase64: jpeg.toString('base64') })
      .expect(201);
    const up2 = await request(srv.app)
      .post('/api/media/upload')
      .set('Cookie', ryanCookies)
      .send({ kind: 'photo', mimeType: 'image/jpeg', dataBase64: jpeg.toString('base64') })
      .expect(201);

    // Distinct keys for identical content (no hash existence oracle)
    expect(up1.body.mediaKey).not.toBe(up2.body.mediaKey);

    // Unauthenticated blocked (401)
    await request(srv.app).get(up1.body.mediaUrl).expect(401);
    // Stranger outside Ryan's circle blocked (403)
    await request(srv.app).get(up1.body.mediaUrl).set('Cookie', jordanCookies).expect(403);
    // Connected friend allowed (200)
    await request(srv.app).get(up1.body.mediaUrl).set('Cookie', mayaCookies).expect(200);
  });

  it('C3: blocks cross-user Web Push test/unsubscribe IDOR and redacts ?here metadata when owned by another user', async () => {
    const endpoint = 'https://web.push.apple.com/RyanPrivateEndpoint99999';
    const keys = generateValidPushKeys();
    const sub = await request(srv.app)
      .post('/api/push/subscribe')
      .set('Cookie', ryanCookies)
      .send({ endpoint, keys, label: "Ryan's Secret Phone" })
      .expect(200);

    const ryanDevId = sub.body.device.id;
    const ryanKey = sub.body.device.endpointKey;

    // Maya cannot send test push to Ryan's device: it is an admin tool
    await request(srv.app)
      .post('/api/push/test')
      .set('Cookie', mayaCookies)
      .send({ id: ryanDevId })
      .expect(403);

    // and the admin account can only test its own devices
    const mayaSub = await request(srv.app)
      .post('/api/push/subscribe')
      .set('Cookie', mayaCookies)
      .send({ endpoint: `${endpoint}Maya`, keys: generateValidPushKeys() })
      .expect(200);
    await request(srv.app)
      .post('/api/push/test')
      .set('Cookie', ryanCookies)
      .send({ id: mayaSub.body.device.id })
      .expect(404);

    // Maya cannot unsubscribe Ryan's endpoint
    const unsub = await request(srv.app)
      .post('/api/push/unsubscribe')
      .set('Cookie', mayaCookies)
      .send({ endpoint })
      .expect(200);
    expect(unsub.body.removed).toBe(false);

    // Maya querying ?here=<ryanKey> sees mine:false and redacted null label/timestamps
    const devices = await request(srv.app)
      .get(`/api/push/devices?here=${ryanKey}`)
      .set('Cookie', mayaCookies)
      .expect(200);
    expect(devices.body.here.on).toBe(true);
    expect(devices.body.here.mine).toBe(false);
    expect(devices.body.here.label).toBeNull();
    expect(devices.body.here.id).toBeNull();
  });

  it('C4 & H2: restricts /api/updates/* and /api/prompt/trigger strictly to host admin', async () => {
    await request(srv.app).get('/api/updates/status').set('Cookie', mayaCookies).expect(403);
    await request(srv.app).post('/api/updates/check').set('Cookie', mayaCookies).expect(403);
    await request(srv.app).post('/api/updates/apply').set('Cookie', mayaCookies).send({ dryRun: true }).expect(403);
    await request(srv.app).post('/api/prompt/trigger').set('Cookie', mayaCookies).expect(403);

    // Admin Ryan succeeds
    await request(srv.app).get('/api/updates/status').set('Cookie', ryanCookies).expect(200);
    await request(srv.app).post('/api/prompt/trigger').set('Cookie', ryanCookies).expect(201);
  });

  it('H1: rejects spoofed external mediaUrl and unowned mediaKey on POST /api/posts', async () => {
    await request(srv.app)
      .post('/api/posts')
      .set('Cookie', ryanCookies)
      .send({ type: 'photo', mediaUrl: 'https://evil.example.com/meme.jpg', caption: 'Spoofed' })
      .expect(400);

    const mayaUp = await request(srv.app)
      .post('/api/media/upload')
      .set('Cookie', mayaCookies)
      .send({ kind: 'photo', mimeType: 'image/jpeg', dataBase64: makeSignedFakeJpeg().toString('base64') })
      .expect(201);

    // Ryan trying to attach Maya's uploaded mediaKey MUST fail
    await request(srv.app)
      .post('/api/posts')
      .set('Cookie', ryanCookies)
      .send({ type: 'photo', mediaKey: mayaUp.body.mediaKey })
      .expect(400);
  });

  it('H3: persists Daily Prompt answers and visual replies, enforces 10-min window, and wipes both on next trigger', async () => {
    const trig = await request(srv.app).post('/api/prompt/trigger').set('Cookie', ryanCookies).expect(201);
    const promptId = trig.body.id;

    const ryanUp = await request(srv.app)
      .post('/api/media/upload')
      .set('Cookie', ryanCookies)
      .send({ kind: 'photo', mimeType: 'image/jpeg', dataBase64: makeSignedFakeJpeg().toString('base64') })
      .expect(201);

    const cursors = await Promise.all(
      [mayaCookies, jordanCookies].map(async (cookies) => {
        const live = await request(srv.app).get('/api/live').set('Cookie', cookies).expect(200);
        return `${live.body.bootId}:${live.body.seq}`;
      })
    );
    const ans = await request(srv.app)
      .post(`/api/prompt/${promptId}/responses`)
      .set('Cookie', ryanCookies)
      .send({ mediaType: 'photo', mediaKey: ryanUp.body.mediaKey })
      .expect(201);

    // Maya's open app hears of it, Jordan's does not: Ryan is a stranger to Jordan
    const [mayaLive, jordanLive] = await Promise.all(
      [mayaCookies, jordanCookies].map((cookies, i) =>
        request(srv.app).get(`/api/live?since=${cursors[i]}`).set('Cookie', cookies).expect(200)
      )
    );
    expect(mayaLive.body.events.map((e: { type: string }) => e.type)).toEqual(['prompt.answers']);
    expect(jordanLive.body.events).toEqual([]);

    // Maya posts ephemeral visual reply, once the 10 minutes are up: she has not answered herself
    srv.db.prepare('UPDATE daily_prompts SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, promptId);
    const mayaUp = await request(srv.app)
      .post('/api/media/upload')
      .set('Cookie', mayaCookies)
      .send({ kind: 'photo', mimeType: 'image/jpeg', dataBase64: makeSignedFakeJpeg().toString('base64') })
      .expect(201);

    await request(srv.app)
      .post(`/api/prompt/responses/${ans.body.response.id}/replies`)
      .set('Cookie', mayaCookies)
      .send({ mediaType: 'photo', mediaKey: mayaUp.body.mediaKey })
      .expect(201);

    const today = await request(srv.app).get('/api/prompt/today').set('Cookie', ryanCookies).expect(200);
    expect(today.body.prompt.responses).toHaveLength(1);
    expect(today.body.prompt.responses[0].visualReplies).toHaveLength(1);
    // The open app keeps "3m ago" right by itself, so it needs the moment, not only the words
    for (const item of [ans.body.response, today.body.prompt.responses[0], today.body.prompt.responses[0].visualReplies[0]]) {
      expect(Math.abs(Date.now() - item.createdAt)).toBeLessThan(60_000);
    }

    // Late answers MUST be rejected with 410 (no post-late!)
    await request(srv.app)
      .post(`/api/prompt/${promptId}/responses`)
      .set('Cookie', mayaCookies)
      .send({ mediaType: 'photo', mediaKey: mayaUp.body.mediaKey })
      .expect(410);

    // Next prompt trigger deletes the answers and the replies to them
    await request(srv.app).post('/api/prompt/trigger').set('Cookie', ryanCookies).expect(201);
    for (const table of ['prompt_responses', 'prompt_visual_replies']) {
      expect(srv.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get()).toEqual({ c: 0 });
    }
  });

  it('H4: filters /api/live events strictly to viewer circle and blocks @mentions for users outside post author circle', async () => {
    const boot = await request(srv.app).get('/api/live').set('Cookie', ryanCookies).expect(200);
    const cursor = `${boot.body.bootId}:${boot.body.seq}`;

    // Jordan (stranger to Ryan) posts a Talk -> Ryan's /api/live MUST NOT receive Jordan's event!
    await request(srv.app)
      .post('/api/posts')
      .set('Cookie', jordanCookies)
      .send({ type: 'discussion', text: 'Private post for Jordan circle' })
      .expect(201);

    const ryanLive = await request(srv.app)
      .get(`/api/live?since=${cursor}`)
      .set('Cookie', ryanCookies)
      .expect(200);
    expect(ryanLive.body.events).toHaveLength(0);

    // Ryan posts a Talk; Maya comments mentioning @jordan (connected to Maya, NOT Ryan) -> Jordan MUST NOT be notified!
    const ryanPost = await request(srv.app)
      .post('/api/posts')
      .set('Cookie', ryanCookies)
      .send({ type: 'discussion', text: 'Ryan circle only' })
      .expect(201);

    await request(srv.app)
      .post(`/api/posts/${ryanPost.body.post.id}/comments`)
      .set('Cookie', mayaCookies)
      .send({ type: 'text', text: 'Hey @jordan check this' })
      .expect(201);

    const jordanNotifs = await request(srv.app)
      .get('/api/notifications')
      .set('Cookie', jordanCookies)
      .expect(200);
    expect(jordanNotifs.body.notifications.filter((n: { kind: string }) => n.kind === 'mention')).toHaveLength(0);
  });

  it('H5 & M2: blocks cross-site/missing-header CSRF mutations and rejects private/internal push IPs', async () => {
    // Cross-site Origin blocked
    await request(srv.app)
      .post('/api/posts')
      .set('Cookie', ryanCookies)
      .set('Origin', 'https://evil.attacker.example')
      .set('X-Bits-Client', '1')
      .send({ type: 'discussion', text: 'CSRF attempt' })
      .expect(403);

    // Browser cookie mutation with Sec-Fetch-Site: same-origin but missing X-Bits-Client blocked
    await request(srv.app)
      .post('/api/posts')
      .set('Cookie', ryanCookies)
      .set('Sec-Fetch-Site', 'same-origin')
      .send({ type: 'discussion', text: 'Missing header' })
      .expect(403);

    // Same-origin with X-Bits-Client: 1 succeeds
    await request(srv.app)
      .post('/api/posts')
      .set('Cookie', ryanCookies)
      .set('Sec-Fetch-Site', 'same-origin')
      .set('X-Bits-Client', '1')
      .send({ type: 'discussion', text: 'Legit browser post' })
      .expect(201);

    // M2 DNS IP validator
    expect(isBlockedPushIp('127.0.0.1')).toBe(true);
    expect(isBlockedPushIp('10.0.0.5')).toBe(true);
    expect(isBlockedPushIp('169.254.169.254')).toBe(true);
    expect(isBlockedPushIp('192.168.1.10')).toBe(true);
    expect(isBlockedPushIp('::ffff:127.0.0.1')).toBe(true);
    expect(isBlockedPushIp('::1')).toBe(true);
    expect(isBlockedPushIp('fc00::1')).toBe(true);
    expect(isBlockedPushIp('142.250.80.10')).toBe(false);
  });

  it('Pass 2 (C-P2-3, H-P2-1, H-P2-2, H-P2-4): verifies client<->server PQ handshake, videoEdit ranges, media kind binding, and circle-filtered comments', async () => {
    // C-P2-3: Real browser pqcClient establishPqcSession() against live server verifies AES-256-GCM confirm!
    const { establishPqcSession } = await import('../../src/crypto/pqcClient.ts');
    const session = await establishPqcSession(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();
      const hdrs = new Headers(init?.headers);
      let req =
        method === 'POST'
          ? request(srv.app).post(url).send(init?.body ? JSON.parse(String(init.body)) : {})
          : request(srv.app).get(url);
      req = req.set('Cookie', ryanCookies).set('Sec-Fetch-Site', 'same-origin');
      hdrs.forEach((v, k) => {
        req = req.set(k, v);
      });
      const res = await req;
      return new Response(JSON.stringify(res.body), {
        status: res.status,
        headers: { 'content-type': 'application/json' },
      });
    });
    expect(session.verified).toBe(true);
    expect(session.keyId).toBe(srv.pqcIdentity.keyId);

    // H-P2-2: Uploading an unverified MP4 as kind='audio' MUST be rejected when attached as videoKey!
    const fakeMp4 = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]),
      Buffer.from('ftypisom00000000', 'ascii'),
    ]);
    const audioUp = await request(srv.app)
      .post('/api/media/upload')
      .set('Cookie', ryanCookies)
      .send({ kind: 'audio', mimeType: 'audio/mp4', dataBase64: fakeMp4.toString('base64') })
      .expect(201);

    await request(srv.app)
      .post('/api/posts')
      .set('Cookie', ryanCookies)
      .send({ type: 'video', videoKey: audioUp.body.mediaKey })
      .expect(400);

    // H-P2-1: videoEdit keeps neutral 0 brightness/contrast and preserves overlayText & overlayTextY!
    const photoUp = await request(srv.app)
      .post('/api/media/upload')
      .set('Cookie', ryanCookies)
      .send({ kind: 'photo', mimeType: 'image/jpeg', dataBase64: makeSignedFakeJpeg().toString('base64') })
      .expect(201);

    const styled = await request(srv.app)
      .post('/api/posts')
      .set('Cookie', ryanCookies)
      .send({
        type: 'video',
        mediaKey: photoUp.body.mediaKey,
        videoEdit: {
          brightness: 0,
          contrast: -10,
          overlayText: 'Sunday walk',
          overlayTextY: 42,
          resolutionLabel: '720p',
        },
      })
      .expect(201);
    expect(styled.body.post.videoEdit.brightness).toBe(0);
    expect(styled.body.post.videoEdit.contrast).toBe(-10);
    expect(styled.body.post.videoEdit.overlayText).toBe('Sunday walk');
    expect(styled.body.post.videoEdit.overlayTextY).toBe(42);

    // H-P2-4: Jordan (connected to Maya, NOT Ryan) comments on Maya's post -> hidden from Ryan in BOTH count and list!
    const mayaPost = await request(srv.app)
      .post('/api/posts')
      .set('Cookie', mayaCookies)
      .send({ type: 'discussion', text: 'Shared with both Ryan and Jordan' })
      .expect(201);

    await request(srv.app)
      .post(`/api/posts/${mayaPost.body.post.id}/comments`)
      .set('Cookie', jordanCookies)
      .send({ type: 'text', text: 'Stranger comment Ryan must not see' })
      .expect(201);

    const ryanFeed = await request(srv.app).get('/api/feed').set('Cookie', ryanCookies).expect(200);
    const seenPost = ryanFeed.body.posts.find((p: { id: string }) => p.id === mayaPost.body.post.id);
    expect(seenPost.commentCount).toBe(0);

    const ryanComments = await request(srv.app)
      .get(`/api/posts/${mayaPost.body.post.id}/comments`)
      .set('Cookie', ryanCookies)
      .expect(200);
    expect(ryanComments.body.comments).toHaveLength(0);

    // Meanwhile Maya sees Jordan's comment (count = 1)!
    const mayaComments = await request(srv.app)
      .get(`/api/posts/${mayaPost.body.post.id}/comments`)
      .set('Cookie', mayaCookies)
      .expect(200);
    expect(mayaComments.body.comments).toHaveLength(1);
  });

  it('Privacy Audit: enforces no-store on private APIs & ephemeral prompt media, Clear-Site-Data on logout, and earliest chain start in newTokenArrived', async () => {
    const feed = await request(srv.app).get('/api/feed').set('Cookie', ryanCookies).expect(200);
    expect(feed.headers['cache-control']).toBe('no-store');

    const circle = await request(srv.app).get('/api/circle').set('Cookie', ryanCookies).expect(200);
    expect(circle.headers['cache-control']).toBe('no-store');

    const inv = await request(srv.app).post('/api/nfc/invites').set('Cookie', ryanCookies).send({}).expect(201);
    const preview = await request(srv.app).get(`/api/nfc/invites/${inv.body.invite.code}`).expect(200);
    expect(preview.headers['cache-control']).toBe('no-store');
    expect(preview.headers['vary']).toContain('Cookie');

    // Ephemeral Daily Prompt media MUST be served private, no-store (never immutable!)
    const trig = await request(srv.app).post('/api/prompt/trigger').set('Cookie', ryanCookies).expect(201);
    const promptId = trig.body.id;
    const up = await request(srv.app)
      .post('/api/media/upload')
      .set('Cookie', ryanCookies)
      .send({ kind: 'photo', mimeType: 'image/jpeg', dataBase64: makeSignedFakeJpeg().toString('base64') })
      .expect(201);
    await request(srv.app)
      .post(`/api/prompt/${promptId}/responses`)
      .set('Cookie', ryanCookies)
      .send({ mediaType: 'photo', mediaKey: up.body.mediaKey })
      .expect(201);

    const promptMedia = await request(srv.app).get(`/media/${up.body.mediaKey}`).set('Cookie', ryanCookies).expect(200);
    expect(promptMedia.headers['cache-control']).toBe('private, no-store');

    // Logout clears browser HTTP media cache via Clear-Site-Data
    const logout = await request(srv.app).post('/api/auth/logout').set('Cookie', jordanCookies).expect(200);
    expect(logout.headers['clear-site-data']).toBe('"cache"');

    // Multi-hop replaced token chain (H1 -> H2 -> H3) must return the EARLIEST 'everything' start time
    const [h1, h2, h3] = [
      `audit_h1_${Date.now()}`,
      `audit_h2_${Date.now()}`,
      `audit_h3_${Date.now()}`,
    ];
    const tBefore = Date.now();
    rememberReplaced(h1, h2, 'everything', 60_000);
    await new Promise((r) => setTimeout(r, 15));
    const tBetween = Date.now();
    rememberReplaced(h2, h3, 'everything', 60_000);
    const since = newTokenArrived(h3);
    expect(since).toBeDefined();
    expect(since!).toBeGreaterThanOrEqual(tBefore);
    expect(since!).toBeLessThan(tBetween);
  });
});
