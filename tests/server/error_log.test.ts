import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jpeg } from './helpers.ts';
import { Person, tinyPhoto, World } from './world.ts';

/** In everything that is sent here. None of it may ever be in the log. */
const SECRET = 'Hunter2-tell-nobody';

describe('What the server writes down when something goes wrong', () => {
  let w: World;
  let written: string[];
  beforeEach(async () => {
    w = await World.create();
    w.srv.app.set('env', 'production'); // Express itself is silent in tests only
    written = [];
    const keep = (text: unknown) => (written.push(String(text).trimEnd()), true);
    vi.spyOn(process.stdout, 'write').mockImplementation(keep as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(keep as never);
    for (const level of ['log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, level).mockImplementation((...parts) => void written.push(parts.map((p) => (typeof p === 'string' ? p : inspect(p))).join(' ')));
    }
  });
  afterEach(() => {
    vi.restoreAllMocks();
    return w.close();
  });

  const send = (who: Person | null, method: 'post' | 'patch' | 'put' | 'delete', url: string, raw: string) =>
    w.call(who, method, url).set('Content-Type', 'application/json').send(raw);

  it.each([
    ['a word without quotes', `{"handle":"ana","password":${SECRET}}`],
    ['an end that is missing', `{"handle":"ana","password":"${SECRET}`],
    ['something behind the end', `{"password":"x"}${SECRET}`],
    ['no JSON at all', SECRET],
  ])('is the route, the status and the kind for broken JSON: %s', async (_what, raw) => {
    const cases = [
      [null, 'post', '/api/auth/login'],
      [null, 'post', '/api/auth/register'],
      [w.ana, 'post', '/api/auth/password'],
      [w.ana, 'post', '/api/posts'],
      [w.ana, 'post', '/api/media/upload'],
      [w.ana, 'patch', '/api/profile'],
      [w.ana, 'put', '/api/profile/avatar'],
      [w.ana, 'delete', '/api/profile/avatar'],
    ] as const;
    for (const [who, method, url] of cases) {
      const res = await send(who, method, url, raw);
      expect([res.status, res.body]).toEqual([400, { error: 'bits could not read that. Please try again.' }]);
    }
    expect(written).toEqual(cases.map(([, method, url]) => `[bits] ${method.toUpperCase()} ${url}: 400 SyntaxError entity.parse.failed`));
  });

  it('is the kind of address, not the address or what was searched for', async () => {
    await send(null, 'post', `/api/nfc/invites/${SECRET}/accept?name=${SECRET}`, SECRET).expect(400);
    await send(null, 'post', `/${SECRET}?name=${SECRET}`, SECRET).expect(400);
    await w.call(w.ana, 'get', `/media/${SECRET}%E0%A4%A`).expect(400);
    await send(w.ana, 'post', '/api/posts', JSON.stringify({ text: SECRET.repeat(20_000) })).expect(413);
    expect(written).toEqual([
      '[bits] POST /api/nfc/invites/:code/accept: 400 SyntaxError entity.parse.failed',
      '[bits] POST (no such route): 400 SyntaxError entity.parse.failed',
      '[bits] GET /media/:mediaKey: 400 URIError',
      '[bits] POST /api/posts: 413 PayloadTooLargeError entity.too.large',
    ]);
  });

  /** As errors are that quote what they could not handle, in the message and beside it */
  const quoting = () => Object.assign(new TypeError(`cannot use ${SECRET}\n    at ${SECRET}`), { code: 'ERR_TEST', body: SECRET, input: { text: SECRET } });
  const breaks: Record<string, { by: () => Promise<unknown>; says: RegExp }> = {
    'sharing a post': {
      by: async () => {
        vi.spyOn(w.srv.bus, 'publish').mockImplementation(() => {
          throw quoting();
        });
        await w.call(w.ana, 'post', '/api/posts').send({ type: 'discussion', text: SECRET }).expect(500);
      },
      says: /^\[bits\] POST \/api\/posts: 500 TypeError ERR_TEST\n    at .*error_log\.test\.ts:\d+:\d+/,
    },
    'a table that is missing': {
      by: async () => {
        w.srv.db.exec('ALTER TABLE muted_posters RENAME TO muted_elsewhere');
        await w.call(w.ana, 'get', `/api/notifications/prefs?q=${SECRET}`).expect(500);
        w.srv.db.exec('ALTER TABLE muted_elsewhere RENAME TO muted_posters');
      },
      says: /^\[bits\] GET \/api\/notifications\/prefs: 500 Error ERR_SQLITE_ERROR SQL logic error\n    at .*newPosts\.ts:\d+:\d+/,
    },
    'saving a file': {
      by: async () => {
        vi.spyOn(w.srv.storage, 'saveVerifiedMedia').mockRejectedValue(quoting());
        const dataBase64 = tinyPhoto().toString('base64');
        const res = await w.call(w.ana, 'post', '/api/media/upload').send({ kind: 'photo', mimeType: 'image/jpeg', dataBase64, name: SECRET });
        expect([res.status, res.body]).toEqual([500, { error: 'The upload did not work. Please try again.' }]);
      },
      says: /^\[bits\] POST \/api\/media\/upload: 500 TypeError ERR_TEST\n    at /,
    },
    'saving a profile picture': {
      by: async () => {
        vi.spyOn(w.srv.storage, 'saveVerifiedMedia').mockRejectedValue(quoting());
        const res = await w.call(w.ana, 'put', `/api/profile/avatar?name=${SECRET}`).set('Content-Type', 'image/jpeg').send(jpeg({ note: SECRET }));
        expect([res.status, res.body]).toEqual([500, { error: "Your picture couldn't be saved. Try again." }]);
      },
      says: /^\[bits\] PUT \/api\/profile\/avatar: 500 TypeError ERR_TEST\n    at /,
    },
    'a notification': {
      by: async () => {
        vi.spyOn(w.srv.push, 'notifyUser').mockRejectedValue(quoting());
        const talk = await w.post(w.ana, { type: 'discussion', text: 'Hi' });
        await w.comment(w.ben, talk, SECRET);
      },
      says: /^\[push\] TypeError ERR_TEST/,
    },
  };
  it.each(Object.keys(breaks))('is the place in the code when it is our own mistake: %s', async (what) => {
    await breaks[what].by();
    await vi.waitFor(() => expect(written.length).toBeGreaterThan(0));
    expect(written[0]).toMatch(breaks[what].says);
    expect(written.join('\n')).not.toContain(SECRET);
  });

  it('ends the connection, and says the same, when the answer had already begun', async () => {
    vi.spyOn(w.srv.storage, 'serveMedia').mockImplementation(async (_key, _req, res) => {
      res.status(200).write('half a pic');
      throw quoting();
    });
    const mediaKey = await w.upload(w.ana, 'photo');
    await expect(w.call(w.ana, 'get', `/media/${mediaKey}`)).rejects.toThrow('aborted');
    expect(written).toHaveLength(1);
    expect(written[0]).toMatch(/^\[bits\] GET \/media\/:mediaKey: 200 TypeError ERR_TEST\n    at /);
    expect(written[0]).not.toContain(SECRET);
  });

  it('is no more than that when bits stops because of it', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-crash-'));
    const file = (name: string) => fileURLToPath(new URL(name, import.meta.url));
    const child = spawn(process.execPath, ['--import', 'tsx', '--import', file('./fixtures/unexpected_error.ts'), file('../../server/index.ts')], {
      env: { ...process.env, VITEST: '1', NODE_ENV: 'production', BITS_DATA_DIR: dataDir, PORT: '0', HOST: '127.0.0.1', SECRET },
    });
    let output = '';
    let asked = false;
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (chunk) => {
        output += chunk;
        if (!asked && output.includes('listening')) asked = child.kill('SIGUSR2');
      });
    }
    const code = await new Promise((done) => child.on('exit', done));
    fs.rmSync(dataDir, { recursive: true, force: true });
    expect(code).toBe(1);
    expect(output).toMatch(/\[bits\] Stopped: SyntaxError\n    at /);
    expect(output).not.toContain(SECRET);
  }, 60_000);
});
