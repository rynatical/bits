import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BitsServerInstance, createBitsServer } from '../../server/app.ts';
import { cleanAvatarJpeg, MAX_AVATAR_BYTES } from '../../server/avatars.ts';
import { openBitsDatabase } from '../../server/db.ts';
import { registerUnconnected } from './helpers.ts';

const segment = (marker: number, payload: Buffer | string) => {
  const body = Buffer.from(payload);
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
};
const JFIF = segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1'));
const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);

/** A JPEG with the right structure. `note` makes two of them differ; `extra` goes before the image data. */
function jpeg({ width = 512, height = 512, note = 'a', extra = [] as Buffer[] } = {}) {
  const size = Buffer.alloc(15);
  size[0] = 8;
  size.writeUInt16BE(height, 1);
  size.writeUInt16BE(width, 3);
  return Buffer.concat([
    SOI,
    JFIF,
    ...extra,
    segment(0xdb, Buffer.alloc(65, 1)),
    segment(0xc0, size),
    segment(0xc4, Buffer.alloc(20)),
    segment(0xda, Buffer.alloc(10)),
    Buffer.from(`pixels-${note}`),
    Buffer.from([0xff, 0x00, 0xff, 0xd0, 0x12]), // escaped 0xff and a restart marker inside the image data
    EOI,
  ]);
}

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);

describe('Profile pictures', () => {
  let tmpDir: string;
  let srv: BitsServerInstance;
  let ryan: string[];
  let ryanId: string;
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
      .send({ handle: 'ryan', displayName: 'Ryan', password: 'Password123!' })
      .expect(201);
    ryan = cookiesOf(first);
    ryanId = first.body.user.id;
    maya = cookiesOf(
      await request(srv.app)
        .post('/api/auth/register')
        .send({ handle: 'maya', displayName: 'Maya', password: 'Password123!', inviteCode: await inviteFrom(ryan) })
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
    expect(await me(ryan)).not.toHaveProperty('avatarUrl');

    const url = await setPicture(ryan);

    expect(url).toMatch(/^\/media\/[a-f0-9]{32}\.jpg$/);
    expect((await me(ryan)).avatarUrl).toBe(url);
    const login = await request(srv.app)
      .post('/api/auth/login')
      .send({ handle: 'ryan', password: 'Password123!' })
      .expect(200);
    expect(login.body.user.avatarUrl).toBe(url);
    const bio = await request(srv.app).patch('/api/profile').set('Cookie', ryan).send({ bio: 'Hi' }).expect(200);
    expect(bio.body.user.avatarUrl).toBe(url);
    const circle = await request(srv.app).get('/api/circle').set('Cookie', maya).expect(200);
    expect(circle.body.friends).toMatchObject([{ handle: 'ryan', avatarUrl: url }]);
  });

  it('still reports it after the account is recovered', async () => {
    const signup = await request(srv.app)
      .post('/api/auth/register')
      .send({ handle: 'sam', displayName: 'Sam', password: 'Password123!', inviteCode: await inviteFrom(ryan) })
      .expect(201);
    const url = await setPicture(cookiesOf(signup));

    const recovered = await request(srv.app)
      .post('/api/auth/recover')
      .send({ handle: 'sam', recoveryCode: signup.body.recoveryCode, newPassword: 'Password456!' })
      .expect(200);

    expect(recovered.body.user.avatarUrl).toBe(url);
  });

  it('gives a new picture a new address and deletes the old file and record', async () => {
    const oldUrl = await setPicture(ryan, 'old');

    const newUrl = await setPicture(ryan, 'new');

    expect(newUrl).not.toBe(oldUrl);
    expect(files()).toEqual([path.basename(newUrl)]);
    expect(records()).toEqual({ c: 1 });
    await request(srv.app).get(oldUrl).set('Cookie', ryan).expect(404);
    const shown = await request(srv.app).get(newUrl).set('Cookie', ryan).expect(200);
    expect(shown.body.includes('pixels-new')).toBe(true);
  });

  it('leaves exactly one picture when two are saved at the same moment', async () => {
    await Promise.all([setPicture(ryan, 'one'), setPicture(ryan, 'two')]);

    expect(files()).toEqual([path.basename((await me(ryan)).avatarUrl)]);
    expect(records()).toEqual({ c: 1 });
  });

  it('goes back to initials when removed, and deletes the file and record', async () => {
    const url = await setPicture(ryan);

    const removed = await request(srv.app).delete('/api/profile/avatar').set('Cookie', ryan).expect(200);

    expect(removed.body.user).not.toHaveProperty('avatarUrl');
    expect(await me(ryan)).not.toHaveProperty('avatarUrl');
    expect(files()).toEqual([]);
    expect(records()).toEqual({ c: 0 });
    await request(srv.app).get(url).set('Cookie', ryan).expect(404);
    await request(srv.app).delete('/api/profile/avatar').set('Cookie', ryan).expect(200); // nothing left to remove
  });

  it('refuses other file types, disguised files and damaged pictures, and keeps the old picture', async () => {
    const url = await setPicture(ryan);
    const whole = jpeg();

    const refused = [
      await put(ryan, PNG, 'image/png'),
      await put(ryan, PNG),
      await put(ryan, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')),
      await put(ryan, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('<script>alert(1)</script>')])),
      await put(ryan, whole.subarray(0, whole.length - 2)),
      await put(ryan, jpeg({ width: 60_000, height: 60_000 })),
      await put(ryan, Buffer.alloc(0)),
      await request(srv.app).put('/api/profile/avatar').set('Cookie', ryan).send({ dataBase64: 'abcd' }),
    ];

    expect(refused.map((r) => r.status)).toEqual(refused.map(() => 400));
    for (const r of refused) expect(r.body.error).toMatch(/picture/);
    expect((await me(ryan)).avatarUrl).toBe(url);
    expect(files()).toEqual([path.basename(url)]);
  });

  it('refuses a picture that is too large with a message a person can read', async () => {
    const res = await put(ryan, jpeg({ extra: [], note: 'x'.repeat(MAX_AVATAR_BYTES) })).expect(413);

    expect(res.body.error).toMatch(/too large/);
    expect(files()).toEqual([]);
  });

  it('limits how often the picture can be changed', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) statuses.push((await put(ryan, jpeg({ note: String(i) }))).status);

    expect(statuses.slice(0, 20)).toEqual(Array(20).fill(200));
    expect(statuses[20]).toBe(429);
    await request(srv.app).delete('/api/profile/avatar').set('Cookie', ryan).expect(200);
  });

  it('shows the picture to the person and their circle only', async () => {
    const url = await setPicture(ryan);

    await request(srv.app).get(url).expect(401);
    await request(srv.app).get(url).set('Cookie', stranger).expect(403);
    const seen = await request(srv.app).get(url).set('Cookie', maya).expect(200);
    expect(seen.headers['content-type']).toBe('image/jpeg');
    await request(srv.app).put('/api/profile/avatar').set('Content-Type', 'image/jpeg').send(jpeg()).expect(401);
    await request(srv.app).delete('/api/profile/avatar').expect(401);
  });

  it('shows the picture to someone holding a valid invite, and to nobody once it expires or is used up', async () => {
    const code = await inviteFrom(ryan);
    const pictureUrl = `/api/nfc/invites/${code}/avatar`;
    const preview = () => request(srv.app).get(`/api/nfc/invites/${code}`);

    expect((await preview().expect(200)).body.inviter).not.toHaveProperty('avatarUrl');
    await request(srv.app).get(pictureUrl).expect(404);

    await setPicture(ryan, 'invite');

    expect((await preview().expect(200)).body.inviter.avatarUrl).toBe(pictureUrl);
    const seen = await request(srv.app).get(pictureUrl).expect(200);
    expect(seen.headers['content-type']).toBe('image/jpeg');
    expect(seen.headers['cache-control']).toContain('no-store');
    expect(seen.body.includes('pixels-invite')).toBe(true);

    srv.db.prepare('UPDATE nfc_invites SET uses = max_uses WHERE code = ?').run(code);
    await request(srv.app).get(pictureUrl).expect(404);
    srv.db.prepare('UPDATE nfc_invites SET uses = 0, expires_at = ? WHERE code = ?').run(Date.now() - 1, code);
    await request(srv.app).get(pictureUrl).expect(404);
    await request(srv.app).get(`/api/nfc/invites/${ryanId}/avatar`).expect(404);
  });

  it('cannot be used as post, video layer or Daily Prompt media', async () => {
    const url = await setPicture(ryan);
    const mediaKey = path.basename(url);
    const post = (body: Record<string, unknown>) => request(srv.app).post('/api/posts').set('Cookie', ryan).send(body);

    await post({ type: 'photo', mediaKey }).expect(400);
    await post({ type: 'photo', mediaUrl: url }).expect(400);
    await post({ type: 'video', videoKey: mediaKey }).expect(400);
    const talk = await post({ type: 'discussion', text: 'hi', videoEdit: { secondLayerUrl: url } }).expect(201);
    expect(talk.body.post.videoEdit?.secondLayerUrl).toBeUndefined();

    const prompt = await request(srv.app).post('/api/prompt/trigger').set('Cookie', ryan).expect(201);
    await request(srv.app)
      .post(`/api/prompt/${prompt.body.id}/responses`)
      .set('Cookie', ryan)
      .send({ mediaType: 'photo', mediaKey })
      .expect(400);
  });

  it('tells the circle, and only the circle, that a picture changed', async () => {
    const start = (await request(srv.app).get('/api/live').set('Cookie', maya).expect(200)).body;
    const eventsFor = async (cookies: string[]) =>
      (
        await request(srv.app).get(`/api/live?since=${start.bootId}:${start.seq}`).set('Cookie', cookies).expect(200)
      ).body.events.map((e: { type: string }) => e.type);

    await setPicture(ryan);
    await request(srv.app).delete('/api/profile/avatar').set('Cookie', ryan).expect(200);

    expect(await eventsFor(maya)).toEqual(['profile.updated', 'profile.updated']);
    expect(await eventsFor(ryan)).toEqual(['profile.updated', 'profile.updated']);
    expect(await eventsFor(stranger)).toEqual([]);
  });

  it('never stores where a photo was taken, or anything else hidden in the file', async () => {
    const hidden = [
      segment(0xe1, 'Exif\0\0GPSLatitude 37.0000'),
      segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>GPSLongitude</x:xmpmeta>'),
      segment(0xe2, 'MPF\0second photo'),
      segment(0xed, 'Photoshop 3.0\0City'),
      segment(0xfe, 'a comment'),
    ];
    const withTail = Buffer.concat([jpeg({ extra: hidden }), Buffer.from('ftypmp42 the moving part of a live photo')]);

    const url = (await put(ryan, withTail).expect(200)).body.user.avatarUrl;

    const seen = await request(srv.app).get(url).set('Cookie', ryan).expect(200);
    expect(seen.body.equals(jpeg())).toBe(true);
  });

  it('keeps what a decoder needs: colour profile and colour transform', () => {
    const extra = [segment(0xe2, 'ICC_PROFILE\0\x01\x01profile'), segment(0xee, 'Adobe\0d\0\0\0\0\x01')];

    expect(cleanAvatarJpeg(jpeg({ extra }))?.equals(jpeg({ extra }))).toBe(true);
  });

  it('adds the picture column to a schema v4 database without touching the people in it', () => {
    const dir = path.join(tmpDir, 'v4');
    fs.mkdirSync(dir);
    const v4 = new DatabaseSync(path.join(dir, 'bits.db'));
    v4.exec(`CREATE TABLE users (
      id TEXT PRIMARY KEY, handle TEXT NOT NULL UNIQUE COLLATE NOCASE, display_name TEXT NOT NULL,
      bio TEXT NOT NULL DEFAULT '', current_vibe TEXT NOT NULL DEFAULT '', avatar_gradient TEXT NOT NULL DEFAULT 'grey',
      password_hash TEXT NOT NULL, recovery_code_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member',
      notif_prefs_json TEXT NOT NULL, created_at INTEGER NOT NULL);
      INSERT INTO users (id, handle, display_name, bio, password_hash, recovery_code_hash, notif_prefs_json, created_at)
      VALUES ('u1', 'maya', 'Maya', 'Hello', 'x', 'y', '{}', 7);
      PRAGMA user_version = 4;`);
    const before = v4.prepare('SELECT * FROM users').all();
    v4.close();

    openBitsDatabase(dir).close();
    const db = openBitsDatabase(dir); // and opening it again must not fail

    expect(db.prepare('SELECT * FROM users').all()).toEqual(before.map((row) => ({ ...row, avatar_key: null })));
    db.close();
  });
});
