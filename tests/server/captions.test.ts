import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { createBitsServer } from '../../server/app.ts';
import { registerUnconnected, uploadVoice } from './helpers.ts';

type Srv = ReturnType<typeof createBitsServer>;

describe('real captions on voice-only Talk posts', () => {
  let dir: string;
  let srv: Srv;
  let speech: http.Server;
  let heard: Buffer[];
  let answer: () => { status: number; body: string };
  let ana: string[];

  const open = (options: { atRestPqc?: boolean } = {}) =>
    createBitsServer({
      dataDir: dir,
      pushOffline: true,
      captionsUrl: `http://127.0.0.1:${(speech.address() as AddressInfo).port}`,
      ...options,
    });
  const says = (text: string) => {
    answer = () => ({ status: 200, body: JSON.stringify({ text }) });
  };
  const signUp = async (s: Srv) => {
    const res = await request(s.app)
      .post('/api/auth/register')
      .send({ handle: 'ana', displayName: 'Ana', password: 'Password123!' })
      .expect(201);
    return res.headers['set-cookie'] as unknown as string[];
  };
  const talk = async (extra: Record<string, unknown> = {}) => {
    const audioKey = await uploadVoice(srv, ana);
    const res = await request(srv.app)
      .post('/api/posts')
      .set('Cookie', ana)
      .send({ type: 'discussion', voiceMemo: { audioKey, durationSec: 5, bars: [40] }, ...extra })
      .expect(201);
    return res.body.post.id as string;
  };
  const captionOf = async (postId: string, cookies = ana) =>
    (await request(srv.app).get(`/api/posts/${postId}`).set('Cookie', cookies).expect(200)).body.post.voiceMemo.autoCaption;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-captions-'));
    heard = [];
    says('Running ten minutes late.');
    speech = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        heard.push(Buffer.concat(chunks));
        const a = answer();
        res.writeHead(a.status, { 'Content-Type': 'application/json' }).end(a.body);
      });
    });
    await new Promise<void>((resolve) => speech.listen(0, '127.0.0.1', resolve));
    srv = open();
    ana = await signUp(srv);
  });
  afterEach(async () => {
    await srv.close();
    await new Promise((resolve) => speech.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('writes down what was said and shows it under the recording', async () => {
    says(' Running ten minutes late.\n Order me a coffee.\n');
    const id = await talk();
    await srv.captions.idle();

    expect(await captionOf(id)).toBe('Running ten minutes late. Order me a coffee.');
    expect(heard).toHaveLength(1);
    expect(heard[0].includes('ftypM4A')).toBe(true); // the recording itself was sent
  });

  it('keeps every word of a minute of fast speech, and shows when an even longer text goes on', async () => {
    const minute = Array(220).fill('quickly').join(' '); // 1759 characters
    says(minute);
    const all = await talk();
    await srv.captions.idle();
    expect(await captionOf(all)).toBe(minute);

    says(minute.repeat(3));
    const start = await talk();
    await srv.captions.idle();
    expect(await captionOf(start)).toMatch(/^quickly .*[a-z]…$/);
  });

  it('follows the words of an edited Talk: none next to text, and one as soon as only the recording is left', async () => {
    const edit = (id: string, text: string) =>
      request(srv.app).patch(`/api/posts/${id}`).set('Cookie', ana).send({ text }).expect(200);

    const withText = await talk({ text: 'Listen to this' });
    await srv.captions.idle();
    expect(heard).toHaveLength(0);
    await edit(withText, '');
    await srv.captions.idle();
    expect(await captionOf(withText)).toBe('Running ten minutes late.');

    const edited = await edit(withText, 'Words of my own');
    expect(edited.body.post.voiceMemo.autoCaption).toBeUndefined();
    expect(await captionOf(withText)).toBeUndefined();
    await edit(withText, '');
    await srv.captions.idle();
    expect(await captionOf(withText)).toBe('Running ten minutes late.');
    expect(heard).toHaveLength(1); // it was written down already
  });

  it('sends the readable recording when files are stored encrypted', async () => {
    await srv.close();
    srv = open({ atRestPqc: true });
    await talk();
    await srv.captions.idle();

    expect(heard[0].includes('ftypM4A')).toBe(true);
  });

  it('leaves Talk posts with typed text and voice comments alone', async () => {
    const id = await talk({ text: 'Listen to this' });
    await request(srv.app)
      .post(`/api/posts/${id}/comments`)
      .set('Cookie', ana)
      .send({ type: 'audio', audioKey: await uploadVoice(srv, ana), audioDurationSec: 4, audioBars: [40] })
      .expect(201);
    await srv.captions.idle();

    expect(heard).toHaveLength(0);
    expect(await captionOf(id)).toBeUndefined();
  });

  it('shows no caption when nobody spoke, and does not ask again', async () => {
    says(' [BLANK_AUDIO]\n (wind blowing)\n');
    const id = await talk();
    await srv.captions.idle();
    srv.captions.sweep();
    await srv.captions.idle();

    expect(await captionOf(id)).toBeUndefined();
    expect(heard).toHaveLength(1);
  });

  it('posts normally while the speech service is down, and catches up after a restart', async () => {
    answer = () => ({ status: 503, body: 'loading model' });
    const id = await talk();
    await srv.captions.idle();
    expect(await captionOf(id)).toBeUndefined();

    says('Back again.');
    await srv.close();
    srv = open();
    await srv.captions.idle();
    expect(await captionOf(id)).toBe('Back again.');
  });

  it('never writes what was said into the server log', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    answer = () => ({ status: 200, body: 'Meet me at the old harbour' });
    const id = await talk();
    await srv.captions.idle();
    answer = () => ({ status: 503, body: 'Meet me at the old harbour' });
    srv.captions.sweep();
    await srv.captions.idle();
    const lines = log.mock.calls.map((parts) => parts.join(' '));
    log.mockRestore();
    expect(lines).toEqual([`[captions] ${id}: SyntaxError`, `[captions] ${id}: Error answered 503`]);
  });

  it('one unreadable recording does not hold up the next', async () => {
    answer = () => ({ status: 500, body: '{"error":"could not read audio"}' });
    const broken = await talk();
    await srv.captions.idle();

    // The broken recording is tried first again, and fails again.
    let calls = 0;
    answer = () => (calls++ === 0 ? { status: 500, body: '{}' } : { status: 200, body: '{"text":"This one is fine."}' });
    const good = await talk();
    await srv.captions.idle();

    expect(await captionOf(broken)).toBeUndefined();
    expect(await captionOf(good)).toBe('This one is fine.');
  });

  it('tells the phones of friends, and nobody else, that the post changed', async () => {
    const bo = (await registerUnconnected(srv, { handle: 'bo', displayName: 'Bo', password: 'Password123!' })).headers[
      'set-cookie'
    ] as unknown as string[];
    const live = async (cookies: string[], since?: string) =>
      (await request(srv.app).get('/api/live').query(since ? { since } : {}).set('Cookie', cookies).expect(200)).body;
    const start = await live(ana);
    const since = `${start.bootId}:${start.seq}`;

    const id = await talk();
    await srv.captions.idle();

    const mine = (await live(ana, since)).events.find((e: { type: string }) => e.type === 'post.updated');
    expect(mine.payload).toMatchObject({ postId: id });
    expect((await live(bo, since)).events.map((e: { type: string }) => e.type)).not.toContain('post.updated');
  });

  it('does nothing when no speech service is set up, and lets the app know', async () => {
    const writesCaptions = async () => (await request(srv.app).get('/healthz').expect(200)).body.writesCaptions;
    expect(await writesCaptions()).toBe(true);
    await srv.close();
    srv = createBitsServer({ dataDir: dir, pushOffline: true });
    expect(await writesCaptions()).toBe(false);
    const id = await talk();
    await srv.captions.idle();

    expect(heard).toHaveLength(0);
    expect(await captionOf(id)).toBeUndefined();
  });
});
