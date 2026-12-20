import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BitsServerInstance, createBitsServer } from '../../server/app.ts';
import { cleanAvatarJpeg, MAX_AVATAR_BYTES } from '../../server/avatars.ts';
import { openBitsDatabase } from '../../server/db.ts';
import { jpeg, registerUnconnected, segment } from './helpers.ts';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);

describe('Profile pictures', () => {
  let tmpDir: string;
  let srv: BitsServerInstance;
  let noor: string[];
  let noorId: string;
  let maya: string[];
  let stranger: string[];

  const cookiesOf = (res: request.Response) => res.headers['set-cookie'] as unknown as string[];
  const inviteFrom = async (cookies: string[]) =>
    (await request(srv.app).post('/api/nfc/invites').set('Cookie', cookies).send({}).expect(201)).body.invite
      .code as string;
  const put = (cookies: string[], body: Buffer, type = 'image/jpeg') =>
    request(srv.app).put('/api/profile/avatar').set('Cookie', cookies).set('Content-Type', type).send(body);
  const setPicture = async (cookies: string[], note = 'a') =>
    (await put(cookies, jpeg({ note })).expect(200)).body.user.avatarUrl as string;
  const me = async (cookies: string[]) =>
    (await request(srv.app).get('/api/auth/me').set('Cookie', cookies).expect(200)).body.user;
  const files = () => fs.readdirSync(path.join(tmpDir, 'media'));
  const records = () => srv.db.prepare('SELECT COUNT(*) AS c FROM media_objects').get();

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-avatar-test-'));
    srv = createBitsServer({ dataDir: tmpDir, pushOffline: true });
    const first = await request(srv.app)
      .post('/api/auth/register')
      .send({ handle: 'noor', displayName: 'Noor', password: 'Password123!' })
      .expect(201);
    noor = cookiesOf(first);
    noorId = first.body.user.id;
    maya = cookiesOf(
      await request(srv.app)
        .post('/api/auth/register')
        .send({ handle: 'maya', displayName: 'Maya', password: 'Password123!', inviteCode: await inviteFrom(noor) })
        .expect(201)
    );
    stranger = cookiesOf(
      await registerUnconnected(srv, { handle: 'alex', displayName: 'Alex', password: 'Password123!' })
    );
  });

  afterEach(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('has none until one is set, then reports it on every route that returns the person', async () => {
    expect(await me(noor)).not.toHaveProperty('avatarUrl');

    const url = await setPicture(noor);

    expect(url).toMatch(/^\/media\/[a-f0-9]{32}\.jpg$/);
    expect((await me(noor)).avatarUrl).toBe(url);
    const login = await request(srv.app)
      .post('/api/auth/login')
      .send({ handle: 'noor', password: 'Password123!' })
      .expect(200);
    expect(login.body.user.avatarUrl).toBe(url);
    const bio = await request(srv.app).patch('/api/profile').set('Cookie', noor).send({ bio: 'Hi' }).expect(200);
    expect(bio.body.user.avatarUrl).toBe(url);
    const circle = await request(srv.app).get('/api/circle').set('Cookie', maya).expect(200);
    expect(circle.body.friends).toMatchObject([{ handle: 'noor', avatarUrl: url }]);
  });

  it('still reports it after the account is recovered', async () => {
    const signup = await request(srv.app)
      .post('/api/auth/register')
      .send({ handle: 'sam', displayName: 'Sam', password: 'Password123!', inviteCode: await inviteFrom(noor) })
      .expect(201);
    const url = await setPicture(cookiesOf(signup));

    const recovered = await request(srv.app)
      .post('/api/auth/recover')
      .send({ handle: 'sam', recoveryCode: signup.body.recoveryCode, newPassword: 'Password456!' })
      .expect(200);

    expect(recovered.body.user.avatarUrl).toBe(url);
  });

  it('gives a new picture a new address and deletes the old file and record', async () => {
    const oldUrl = await setPicture(noor, 'old');

    const newUrl = await setPicture(noor, 'new');

    expect(newUrl).not.toBe(oldUrl);
    expect(files()).toEqual([path.basename(newUrl)]);
    expect(records()).toEqual({ c: 1 });
    await request(srv.app).get(oldUrl).set('Cookie', noor).expect(404);
    const shown = await request(srv.app).get(newUrl).set('Cookie', noor).expect(200);
    expect(shown.body.includes('pixels-new')).toBe(true);
  });

  it('leaves exactly one picture when two are saved at the same moment', async () => {
    await Promise.all([setPicture(noor, 'one'), setPicture(noor, 'two')]);

    expect(files()).toEqual([path.basename((await me(noor)).avatarUrl)]);
    expect(records()).toEqual({ c: 1 });
  });

  it('says which save made the current picture, so a phone without an answer can tell its own from another one', async () => {
    const current = async () =>
      (await request(srv.app).get('/api/profile/avatar').set('Cookie', noor).expect(200).expect('Cache-Control', 'no-store')).body;
    expect((await current()).saveId).toBeUndefined();

    const one = await put(noor, jpeg({ note: 'one' })).set('X-Bits-Save-Id', 'phone-one-1').expect(200);
    expect(one.body.saveId).toBe('phone-one-1');
    expect(await current()).toEqual(one.body);
    expect(one.body.user).toEqual(await me(noor));

    await srv.close(); // an update restarts the server, which is when answers get lost
    srv = createBitsServer({ dataDir: tmpDir, pushOffline: true });
    expect((await current()).saveId).toBe('phone-one-1');

    const two = await put(noor, jpeg({ note: 'two' })).set('X-Bits-Save-Id', 'phone-two-1').expect(200);
    expect(await current()).toMatchObject({ saveId: 'phone-two-1', user: { avatarUrl: two.body.user.avatarUrl } });

    const removed = await request(srv.app).delete('/api/profile/avatar').set('Cookie', noor).expect(200);
    expect(removed.body).not.toHaveProperty('saveId');
    expect(await current()).toEqual(removed.body);
  });

  it.each([
    ['an older version of the app, which sends no id', undefined],
    ['something that is not an id', 'x'.repeat(65)],
    ['something that is not an id', 'a id; with=more'],
  ])('saves the picture of %s, without taking it for the save before', async (_who, id) => {
    await put(noor, jpeg({ note: 'one' })).set('X-Bits-Save-Id', 'phone-one-1').expect(200);
    const next = put(noor, jpeg({ note: 'two' }));
    const { body } = await (id ? next.set('X-Bits-Save-Id', id) : next).expect(200);

    expect(body.user.avatarUrl).toBe((await me(noor)).avatarUrl);
    expect(body).not.toHaveProperty('saveId');
  });

  it('tells only the person themselves which save it was', async () => {
    await put(noor, jpeg()).set('X-Bits-Save-Id', 'phone-one-1').expect(200);

    await request(srv.app).get('/api/profile/avatar').expect(401);
    for (const path of ['/api/circle', '/api/live?since=x:0', '/api/auth/me', `/api/nfc/invites/${await inviteFrom(noor)}`]) {
      const seen = await request(srv.app).get(path).set('Cookie', maya).expect(200);
      expect(JSON.stringify(seen.body)).not.toContain('phone-one-1');
    }
    expect((await request(srv.app).get('/api/profile/avatar').set('Cookie', maya).expect(200)).body.user.handle).toBe('maya');
  });

  it('goes back to initials when removed, and deletes the file and record', async () => {
    const url = await setPicture(noor);

    const removed = await request(srv.app).delete('/api/profile/avatar').set('Cookie', noor).expect(200);

    expect(removed.body.user).not.toHaveProperty('avatarUrl');
    expect(await me(noor)).not.toHaveProperty('avatarUrl');
    expect(files()).toEqual([]);
    expect(records()).toEqual({ c: 0 });
    await request(srv.app).get(url).set('Cookie', noor).expect(404);
    await request(srv.app).delete('/api/profile/avatar').set('Cookie', noor).expect(200); // nothing left to remove
  });

  it('refuses other file types, disguised files and damaged pictures, and keeps the old picture', async () => {
    const url = await setPicture(noor);
    const whole = jpeg();

    const refused = [
      await put(noor, PNG, 'image/png'),
      await put(noor, PNG),
      await put(noor, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')),
      await put(noor, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('<script>alert(1)</script>')])),
      await put(noor, whole.subarray(0, whole.length - 2)),
      await put(noor, jpeg({ width: 60_000, height: 60_000 })),
      await put(noor, Buffer.alloc(0)),
      await request(srv.app).put('/api/profile/avatar').set('Cookie', noor).send({ dataBase64: 'abcd' }),
    ];

    expect(refused.map((r) => r.status)).toEqual(refused.map(() => 400));
    for (const r of refused) expect(r.body.error).toMatch(/picture/);
    expect((await me(noor)).avatarUrl).toBe(url);
    expect(files()).toEqual([path.basename(url)]);
  });

  it('refuses a picture that is too large with a message a person can read', async () => {
    const res = await put(noor, jpeg({ extra: [], note: 'x'.repeat(MAX_AVATAR_BYTES) })).expect(413);

    expect(res.body.error).toMatch(/too large/);
    expect(files()).toEqual([]);
  });

  it('limits how often the picture can be changed', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) statuses.push((await put(noor, jpeg({ note: String(i) }))).status);

    expect(statuses.slice(0, 20)).toEqual(Array(20).fill(200));
    expect(statuses[20]).toBe(429);
    await request(srv.app).delete('/api/profile/avatar').set('Cookie', noor).expect(200);
  });

  it('shows the picture to the person and their circle only', async () => {
    const url = await setPicture(noor);

    await request(srv.app).get(url).expect(401);
    await request(srv.app).get(url).set('Cookie', stranger).expect(404);
    const seen = await request(srv.app).get(url).set('Cookie', maya).expect(200);
    expect(seen.headers['content-type']).toBe('image/jpeg');
    await request(srv.app).put('/api/profile/avatar').set('Content-Type', 'image/jpeg').send(jpeg()).expect(401);
    await request(srv.app).delete('/api/profile/avatar').expect(401);
  });

  it('shows the picture to someone holding a valid invite, and to nobody once it expires or is used up', async () => {
    const code = await inviteFrom(noor);
    const pictureUrl = `/api/nfc/invites/${code}/avatar`;
    const preview = () => request(srv.app).get(`/api/nfc/invites/${code}`);

    expect((await preview().expect(200)).body.inviter).not.toHaveProperty('avatarUrl');
    await request(srv.app).get(pictureUrl).expect(404);

    await setPicture(noor, 'invite');

    expect((await preview().expect(200)).body.inviter.avatarUrl).toBe(pictureUrl);
    const seen = await request(srv.app).get(pictureUrl).expect(200);
    expect(seen.headers['content-type']).toBe('image/jpeg');
    expect(seen.headers['cache-control']).toContain('no-store');
    expect(seen.body.includes('pixels-invite')).toBe(true);

    srv.db.prepare('UPDATE nfc_invites SET uses = max_uses WHERE code = ?').run(code);
    await request(srv.app).get(pictureUrl).expect(404);
    srv.db.prepare('UPDATE nfc_invites SET uses = 0, expires_at = ? WHERE code = ?').run(Date.now() - 1, code);
    await request(srv.app).get(pictureUrl).expect(404);
    await request(srv.app).get(`/api/nfc/invites/${noorId}/avatar`).expect(404);
  });

  it('cannot be used as post, video layer or Daily Prompt media', async () => {
    const url = await setPicture(noor);
    const mediaKey = path.basename(url);
    const post = (body: Record<string, unknown>) => request(srv.app).post('/api/posts').set('Cookie', noor).send(body);

    await post({ type: 'photo', mediaKey }).expect(400);
    await post({ type: 'photo', mediaUrl: url }).expect(400);
    await post({ type: 'video', videoKey: mediaKey }).expect(400);
    const talk = await post({ type: 'discussion', text: 'hi', videoEdit: { secondLayerUrl: url } }).expect(201);
    expect(talk.body.post.videoEdit?.secondLayerUrl).toBeUndefined();

    const prompt = await request(srv.app).post('/api/prompt/trigger').set('Cookie', noor).expect(201);
    await request(srv.app)
      .post(`/api/prompt/${prompt.body.id}/responses`)
      .set('Cookie', noor)
      .send({ mediaType: 'photo', mediaKey })
      .expect(400);
  });

  it('tells the circle, and only the circle, that a picture changed', async () => {
    const start = (await request(srv.app).get('/api/live').set('Cookie', maya).expect(200)).body;
    const eventsFor = async (cookies: string[]) =>
      (
        await request(srv.app).get(`/api/live?since=${start.bootId}:${start.seq}`).set('Cookie', cookies).expect(200)
      ).body.events.map((e: { type: string }) => e.type);

    await setPicture(noor);
    await request(srv.app).delete('/api/profile/avatar').set('Cookie', noor).expect(200);

    expect(await eventsFor(maya)).toEqual(['profile.updated', 'profile.updated']);
    expect(await eventsFor(noor)).toEqual(['profile.updated', 'profile.updated']);
    expect(await eventsFor(stranger)).toEqual([]);
  });

  it('never stores where a photo was taken, or anything else hidden in the file', async () => {
    const hidden = [
      segment(0xe1, 'Exif\0\0GPSLatitude 37.0000'),
      segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>GPSLongitude</x:xmpmeta>'),
      segment(0xe2, 'MPF\0second photo'),
      segment(0xed, 'Photoshop 3.0\0City'),
      segment(0xfe, 'a comment'),
      // Words in a block that only looks like one a decoder needs
      segment(0xed, 'Adobe_Photoshop2.5:City'),
      segment(0xed, 'Adobe\0d\0\0\0\0\x01'),
      segment(0xee, 'Adobe GPSLatitude 37.0000'),
      segment(0xe0, 'JFIF\0\x01\x01\0\0\x01\0\x01\x05\x02 a whole second picture as a thumbnail'),
      segment(0xe1, 'JFIF\0\x01\x01\0\0\x01\0\x01\0\0'),
      segment(0xe2, 'ICC_PROFILE\0\x01\x01copyright, or a place'),
      // Markers without a meaning
      segment(0x02, 'GPSLatitude'),
      segment(0xc8, 'GPSLatitude'),
      segment(0xf0, 'GPSLatitude'),
    ];
    const withTail = Buffer.concat([jpeg({ extra: hidden }), Buffer.from('ftypmp42 the moving part of a live photo')]);

    const url = (await put(noor, withTail).expect(200)).body.user.avatarUrl;

    const seen = await request(srv.app).get(url).set('Cookie', noor).expect(200);
    expect(seen.body.equals(jpeg())).toBe(true);
  });

  it('keeps what a decoder needs: tables, restarts, every scan, and how the colours are stored', () => {
    const extra = [segment(0xee, Buffer.from('Adobe\0d\0\0\0\0\x01', 'latin1')), segment(0xdd, '\0\x08')];
    const secondScan = Buffer.concat([segment(0xc4, Buffer.alloc(20)), segment(0xda, Buffer.alloc(10)), Buffer.from('finer detail')]);
    const picture = jpeg({ extra });
    const progressive = Buffer.concat([picture.subarray(0, -2), secondScan, picture.subarray(-2)]);

    expect(cleanAvatarJpeg(progressive)?.equals(progressive)).toBe(true);
  });

  it('adds the picture columns to a schema v4 database without touching the people and media in it', () => {
    const dir = path.join(tmpDir, 'v4');
    fs.mkdirSync(dir);
    const v4 = new DatabaseSync(path.join(dir, 'bits.db'));
    v4.exec(`CREATE TABLE users (
      id TEXT PRIMARY KEY, handle TEXT NOT NULL UNIQUE COLLATE NOCASE, display_name TEXT NOT NULL,
      bio TEXT NOT NULL DEFAULT '', current_vibe TEXT NOT NULL DEFAULT '', avatar_gradient TEXT NOT NULL DEFAULT 'grey',
      password_hash TEXT NOT NULL, recovery_code_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member',
      notif_prefs_json TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE media_objects (
        media_key TEXT PRIMARY KEY, owner_id TEXT NOT NULL, kind TEXT NOT NULL, mime_type TEXT NOT NULL,
        auth_source TEXT NOT NULL, size_bytes INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
      INSERT INTO users (id, handle, display_name, bio, password_hash, recovery_code_hash, notif_prefs_json, created_at)
      VALUES ('u1', 'maya', 'Maya', 'Hello', 'x', 'y', '{}', 7);
      INSERT INTO media_objects VALUES ('a.jpg', 'u1', 'photo', 'image/jpeg', 'camera', 9, 7);
      PRAGMA user_version = 4;`);
    const before = v4.prepare('SELECT * FROM users').all();
    const media = v4.prepare('SELECT * FROM media_objects').all();
    v4.close();

    openBitsDatabase(dir).close();
    const db = openBitsDatabase(dir); // and opening it again must not fail

    expect(db.prepare('SELECT * FROM users').all()).toEqual(before.map((row) => ({ ...row, avatar_key: null })));
    expect(db.prepare('SELECT * FROM media_objects').all()).toEqual(media.map((row) => ({ ...row, client_id: null })));
    db.close();
  });
});
