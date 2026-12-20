import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { vi } from 'vitest';
import { BitsServerInstance, createBitsServer } from '../../server/app.ts';
import { registerUnconnected } from './helpers.ts';

export const PASSWORD = 'Password123!';

export interface Person {
  id: string;
  handle: string;
  cookies: string[];
}

export interface Push {
  to: string;
  title: string;
  body: string;
  tag: string;
  url: string;
  account: string;
}

/** A phone photo small enough for a test: JPEG start, the bits mark, JPEG end. */
export function tinyPhoto(): Buffer {
  const mark = Buffer.from('BITS_VERIFIED_V1|test', 'ascii');
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xfe, 0, mark.length + 2]),
    mark,
    Buffer.from([0xff, 0xd9]),
  ]);
}

function tinyClip(brand: string): Buffer {
  return Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from(`ftyp${brand}00000000 BITS_VERIFIED_V1|`, 'ascii')]);
}

export const FILES = {
  photo: { mimeType: 'image/jpeg', bytes: tinyPhoto },
  video: { mimeType: 'video/mp4', bytes: () => tinyClip('isom') },
  audio: { mimeType: 'audio/mp4', bytes: () => tinyClip('M4A ') },
} as const;

/**
 * Ana runs the server. Ana, Ben and Cleo are all friends with each other.
 * Dan is friends with Ben only, so to Ana he is a stranger.
 */
export class World {
  readonly dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-world-'));
  srv!: BitsServerInstance;
  ana!: Person;
  ben!: Person;
  cleo!: Person;
  dan!: Person;

  static async create(): Promise<World> {
    const w = new World();
    w.srv = createBitsServer({ dataDir: w.dir, pushOffline: true });
    const first = await request(w.srv.app)
      .post('/api/auth/register')
      .send({ handle: 'ana', displayName: 'Ana Host', password: PASSWORD })
      .expect(201);
    w.ana = { id: first.body.user.id, handle: 'ana', cookies: cookiesOf(first) };
    w.ben = await w.join('ben', 'Ben Friend');
    w.cleo = await w.join('cleo', 'Cleo Friend');
    w.dan = await w.join('dan', 'Dan Stranger');
    await w.befriend(w.ana, w.ben);
    await w.befriend(w.ana, w.cleo);
    await w.befriend(w.ben, w.cleo);
    await w.befriend(w.ben, w.dan);
    w.srv.db.prepare('DELETE FROM notifications').run();
    return w;
  }

  async join(handle: string, displayName: string): Promise<Person> {
    const res = await registerUnconnected(this.srv, { handle, displayName, password: PASSWORD });
    return { id: res.body.user.id, handle, cookies: cookiesOf(res) };
  }

  async close() {
    await this.srv.close();
    fs.rmSync(this.dir, { recursive: true, force: true });
  }

  /** A request as this person, or signed out when `who` is null. A new cookie in the answer is kept, as a phone does. */
  call(who: Person | null, method: 'get' | 'post' | 'patch' | 'put' | 'delete', url: string) {
    const req = request(this.srv.app)[method](url);
    const check = req.assert.bind(req);
    // "expected 201, got 500" alone cannot be explained afterwards, so a failure also says what came back
    req.assert = (failed, res, done) =>
      check(failed, res, (error, answer) => {
        if (error) error.message += `\n${method.toUpperCase()} ${url} as ${who?.handle} answered ${res?.status}: ${res?.text}`;
        done?.(error, answer);
      });
    if (!who) return req;
    req.on('response', (res: request.Response) => {
      if (cookiesOf(res)?.[0].match(/^bits_session=[^;]/)) who.cookies = cookiesOf(res);
    });
    return req.set('Cookie', who.cookies);
  }

  /**
   * Gives each of these people a phone with notifications on and collects what arrives, as it was
   * sent. `deliver` can hold a push back or make it fail.
   */
  phones(people: Person[], deliver: (to: string) => Promise<void> = async () => {}): Push[] {
    const arrived: Push[] = [];
    (this.srv.push as unknown as { offline: boolean }).offline = false;
    vi.spyOn(this.srv.push, 'deliver').mockImplementation(async (phone, content) => {
      const to = phone.endpoint.match(/phone-(\w+)-/)![1];
      arrived.push({ to, ...JSON.parse(content) });
      await deliver(to);
    });
    const add = this.srv.db.prepare(
      `INSERT INTO push_subscriptions (id, endpoint, endpoint_key, p256dh, auth, user_id, label, created_at, updated_at)
       VALUES (?, ?, ?, 'p', 'a', ?, 'phone', 1, 1)`
    );
    people.forEach((who, i) => {
      add.run(`dev_${i}`, `https://web.push.apple.com/phone-${who.handle}-${i}`, `key${i}`, who.id);
    });
    return arrived;
  }

  /** Every route of the server, such as "GET /api/feed". The one that is no plain path is the app itself. */
  routes(): string[] {
    const { stack } = (this.srv.app as unknown as { router: { stack: Array<{ route?: any }> } }).router;
    return stack
      .filter((layer) => layer.route && !(layer.route.path instanceof RegExp && layer.route.path.test('/connect/x')))
      .flatMap((layer) => Object.keys(layer.route.methods).map((m) => `${m.toUpperCase()} ${layer.route.path}`));
  }

  async signInAgain(who: Person, userAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X)'): Promise<Person> {
    const res = await request(this.srv.app)
      .post('/api/auth/login')
      .set('User-Agent', userAgent)
      .send({ handle: who.handle, password: PASSWORD })
      .expect(200);
    return { ...who, cookies: cookiesOf(res) };
  }

  async invite(from: Person, label?: string): Promise<string> {
    return (await this.call(from, 'post', '/api/nfc/invites').send({ label }).expect(201)).body.invite.code;
  }

  async befriend(a: Person, b: Person) {
    await this.call(b, 'post', `/api/nfc/invites/${await this.invite(a)}/accept`).expect(200);
  }

  async upload(who: Person, kind: keyof typeof FILES): Promise<string> {
    const { mimeType, bytes } = FILES[kind];
    const res = await this.call(who, 'post', '/api/media/upload')
      .send({ kind, mimeType, dataBase64: bytes().toString('base64') })
      .expect(201);
    return res.body.mediaKey;
  }

  async post(who: Person, body: Record<string, unknown>): Promise<string> {
    return (await this.call(who, 'post', '/api/posts').send(body).expect(201)).body.post.id;
  }

  async comment(who: Person, postId: string, body: Record<string, unknown> | string): Promise<string> {
    const payload = typeof body === 'string' ? { type: 'text', text: body } : body;
    return (await this.call(who, 'post', `/api/posts/${postId}/comments`).send(payload).expect(201)).body.comment.id;
  }

  async startPrompt(): Promise<string> {
    return (await this.srv.promptScheduler.triggerNow()).id;
  }

  closePrompt(promptId: string) {
    this.srv.db.prepare('UPDATE daily_prompts SET expires_at = ? WHERE id = ?').run(Date.now() - 1, promptId);
  }

  async answer(who: Person, promptId: string): Promise<{ id: string; mediaKey: string }> {
    const mediaKey = await this.upload(who, 'photo');
    const res = await this.call(who, 'post', `/api/prompt/${promptId}/responses`)
      .send({ mediaType: 'photo', mediaKey })
      .expect(201);
    return { id: res.body.response.id, mediaKey };
  }

  async replyToAnswer(who: Person, responseId: string): Promise<{ id: string; mediaKey: string }> {
    const mediaKey = await this.upload(who, 'photo');
    const res = await this.call(who, 'post', `/api/prompt/responses/${responseId}/replies`)
      .send({ mediaType: 'photo', mediaKey })
      .expect(201);
    return { id: res.body.reply.id, mediaKey };
  }

  onDisk(mediaKey: string): boolean {
    return fs.existsSync(path.join(this.dir, 'media', mediaKey));
  }

  /** True when the file and its record are both gone. */
  isGone(mediaKey: string): boolean {
    const row = this.srv.db.prepare('SELECT 1 FROM media_objects WHERE media_key = ?').get(mediaKey);
    return !row && !this.onDisk(mediaKey);
  }

  count(table: string, where = '1', ...params: string[]): number {
    return (this.srv.db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE ${where}`).get(...params) as { c: number }).c;
  }

  async activity(who: Person): Promise<{ unread: number; notifications: Array<Record<string, any>> }> {
    return (await this.call(who, 'get', '/api/notifications').expect(200)).body;
  }

  async feedIds(who: Person): Promise<string[]> {
    const res = await this.call(who, 'get', '/api/feed?limit=30').expect(200);
    return res.body.posts.map((p: { id: string }) => p.id);
  }

  /** Everything /api/live tells this person about what `work` did. */
  async liveDuring(who: Person[], work: () => Promise<unknown>): Promise<Array<Array<{ type: string; payload: any }>>> {
    const { bootId, seq } = this.srv.bus.since();
    await work();
    return Promise.all(
      who.map(async (p) => {
        const res = await this.call(p, 'get', `/api/live?since=${bootId}:${seq}`).expect(200);
        return res.body.events.map((e: { type: string; payload: unknown }) => ({ type: e.type, payload: e.payload }));
      })
    );
  }
}

/**
 * Stops the server in the middle of something: the next check or hashing of this password or code
 * waits until `goOn`. Everything else goes on, also another one with the same secret.
 */
export function holdNext(secret: string): { reached: Promise<void>; goOn: () => void } {
  const scrypt = crypto.scrypt as (...args: any[]) => void;
  let arrived = () => {};
  let goOn = () => {};
  const reached = new Promise<void>((done) => (arrived = done));
  const released = new Promise<void>((done) => (goOn = done));
  let taken = false;
  vi.spyOn(crypto, 'scrypt').mockImplementation(((text: string, salt: unknown, size: number, options: unknown, done: any) => {
    const isIt = !taken && text === secret;
    taken ||= isIt;
    scrypt(text, salt, size, options, (...result: unknown[]) => {
      if (!isIt) return done(...result);
      arrived();
      void released.then(() => done(...result));
    });
  }) as never);
  return { reached, goOn };
}

export function cookiesOf(res: request.Response): string[] {
  return res.headers['set-cookie'] as unknown as string[];
}
