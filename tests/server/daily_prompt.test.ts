import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBitsServer } from '../../server/app.ts';
import { type Person, World } from './world.ts';

let w: World;
beforeEach(async () => {
  w = await World.create();
});
afterEach(() => w.close());

const today = async (who: Person) => (await w.call(who, 'get', '/api/prompt/today').expect(200)).body.prompt;
const media = (who: Person, key: string) => w.call(who, 'get', `/media/${key}`);
const tryReply = async (who: Person, responseId: string) =>
  w
    .call(who, 'post', `/api/prompt/responses/${responseId}/replies`)
    .send({ mediaType: 'photo', mediaKey: await w.upload(who, 'photo') });
const tryAnswer = async (who: Person, promptId: string) =>
  w
    .call(who, 'post', `/api/prompt/${promptId}/responses`)
    .send({ mediaType: 'photo', mediaKey: await w.upload(who, 'photo') });

describe('before you have answered', () => {
  it('says who has answered, and nothing more than that', async () => {
    const promptId = await w.startPrompt();
    const bens = await w.answer(w.ben, promptId);
    await w.answer(w.ana, promptId);
    await w.replyToAnswer(w.ana, bens.id);

    const prompt = await today(w.cleo);

    expect(prompt).toEqual({
      id: promptId,
      question: expect.any(String),
      windowMinutes: 10,
      secondsRemaining: expect.any(Number),
      locked: true,
      answeredBy: [w.ana.id, w.ben.id], // by name: not who was first
      responses: [],
    });
    expect((await today(w.dan)).answeredBy).toEqual([w.ben.id]); // Ana is a stranger to him
    expect((await today(w.ana)).locked).toBe(false);
  });

  it('keeps the pictures back, also from somebody who knows the address', async () => {
    const promptId = await w.startPrompt();
    const bens = await w.answer(w.ben, promptId);
    const anas = await w.answer(w.ana, promptId);
    const reply = await w.replyToAnswer(w.ana, bens.id);

    for (const key of [bens.mediaKey, anas.mediaKey, reply.mediaKey]) {
      const refused = await media(w.cleo, key).expect(403);
      expect(refused.body.error).toBe("Answer today's prompt first to see this");
    }
    await media(w.ben, bens.mediaKey).expect(200);
    await media(w.ben, reply.mediaKey).expect(200);
  });

  it('never keeps back a picture that is also in a post', async () => {
    const promptId = await w.startPrompt();
    const { mediaKey } = await w.answer(w.ben, promptId);
    await w.post(w.ben, { type: 'photo', mediaKey });
    const other = await w.upload(w.ben, 'photo');
    await w.post(w.ben, { type: 'photo', mediaKey: other });

    await media(w.cleo, mediaKey).expect(200);
    await media(w.cleo, other).expect(200);
  });

  it('gives nothing away in any other answer, number, live event or notification', async () => {
    const promptId = await w.startPrompt();
    const pushes = w.phones([w.cleo]);
    const { bootId, seq } = w.srv.bus.since();
    const talk = await w.post(w.ben, { type: 'discussion', text: 'Hi' });
    const code = await w.invite(w.ben);
    const bens = await w.answer(w.ben, promptId);
    const anas = await w.answer(w.ana, promptId);
    const heldBack = [bens.id, bens.mediaKey, anas.id, anas.mediaKey];

    /** Everything there is to read for Cleo, but for clocks and the running number of live events. */
    const everything = async () => {
      const urls = w.routes().flatMap((route) => {
        const [method, url] = route.split(' ');
        if (method !== 'GET') return [];
        if (url === '/api/live') return [`${url}?since=${bootId}:${seq}`];
        if (url === '/api/feed') return [url, ...[w.ana, w.ben, w.cleo].map((who) => `${url}?author=${who.id}`)];
        if (url === '/media/:mediaKey') return heldBack.filter((id) => id.includes('.')).map((key) => `/media/${key}`);
        return [url.replace(':id', talk).replace(':code', code).replace(':clientId', 'send-00000001')];
      });
      expect(urls.filter((url) => url.includes(':') && !url.includes('since='))).toEqual([]);
      const read: Record<string, string> = {};
      for (const url of urls) {
        const res = await w.call(w.cleo, 'get', url);
        const clocks = /"(seq|secondsRemaining|uptimeSec|refreshedAt|lastSeenAt)":\d+/g;
        read[url] = `${res.status} ${(res.text ?? res.body.toString('latin1')).replace(clocks, '')}`;
      }
      return read;
    };
    const given = (read: Record<string, string>) =>
      Object.entries(read).filter(([, text]) => heldBack.some((id) => text.includes(id))).map(([url]) => url);

    const before = await everything();
    expect(given(before)).toEqual([]);
    for (const key of [bens.mediaKey, anas.mediaKey]) expect(before[`/media/${key}`]).toMatch(/^403 /);

    const reply = await w.replyToAnswer(w.ana, bens.id);
    heldBack.push(reply.id);
    expect(await everything()).toEqual(before); // nor that somebody replied
    expect(pushes.filter((push) => push.url.startsWith('/prompt'))).toEqual([]);

    await w.answer(w.cleo, promptId);
    const after = await everything();
    expect(given(after)).toEqual(['/api/prompt/today']);
    expect(after[`/media/${bens.mediaKey}`]).toMatch(/^200 /);
  });

  it('refuses a reply to an answer you cannot see yet', async () => {
    const bens = await w.answer(w.ben, await w.startPrompt());

    const refused = await tryReply(w.cleo, bens.id);

    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe("Answer today's prompt first, then you can reply");
    expect(w.count('prompt_visual_replies')).toBe(0);
  });

  it('hears live who answers, and nothing about replies', async () => {
    const promptId = await w.startPrompt();
    const [cleo, ana] = await (async () => {
      await w.answer(w.ana, promptId);
      return w.liveDuring([w.cleo, w.ana], async () => {
        const bens = await w.answer(w.ben, promptId);
        const reply = await w.replyToAnswer(w.ana, bens.id);
        await w.call(w.ana, 'delete', `/api/prompt/replies/${reply.id}`).expect(200);
      });
    })();
    const event = { type: 'prompt.answers', payload: { promptId, authorId: w.ben.id } };
    expect(cleo).toEqual([event]);
    expect(ana).toEqual([event, event, event]);
  });

  it('opens at once with your own answer, and closes again when you delete it', async () => {
    const promptId = await w.startPrompt();
    const bens = await w.answer(w.ben, promptId);
    const mine = await w.answer(w.cleo, promptId);

    expect(await today(w.cleo)).toMatchObject({ locked: false, responses: [{ authorId: w.cleo.id }, { authorId: w.ben.id }] });
    await media(w.cleo, bens.mediaKey).expect(200);
    expect((await tryReply(w.cleo, bens.id)).status).toBe(201);

    await w.call(w.cleo, 'delete', `/api/prompt/responses/${mine.id}`).expect(200);
    expect(await today(w.cleo)).toMatchObject({ locked: true, responses: [] });
    await media(w.cleo, bens.mediaKey).expect(403);
  });

  it('opens for everybody when the time is up', async () => {
    const promptId = await w.startPrompt();
    const bens = await w.answer(w.ben, promptId);
    w.closePrompt(promptId);

    expect(await today(w.cleo)).toMatchObject({ locked: false, responses: [{ id: bens.id }] });
    await media(w.cleo, bens.mediaKey).expect(200);
    expect((await tryReply(w.cleo, bens.id)).status).toBe(201);
  });
});

describe('who may answer, see and reply', () => {
  it('shows an answer to friends only, and takes replies from friends only', async () => {
    const promptId = await w.startPrompt();
    const anas = await w.answer(w.ana, promptId);
    await w.answer(w.dan, promptId); // a stranger to Ana, and not locked any more

    expect((await today(w.dan)).responses.map((r: { authorId: string }) => r.authorId)).toEqual([w.dan.id]);
    expect((await today(w.ana)).responses.map((r: { authorId: string }) => r.authorId)).toEqual([w.ana.id]);
    expect((await tryReply(w.dan, anas.id)).status).toBe(403);
    await media(w.dan, anas.mediaKey).expect(403);
    expect(w.count('prompt_visual_replies')).toBe(0);
  });

  it('takes one answer per person', async () => {
    const promptId = await w.startPrompt();
    const first = await w.answer(w.ana, promptId);

    expect((await tryAnswer(w.ana, promptId)).status).toBe(409);

    expect(w.count('prompt_responses')).toBe(1);
    expect((await today(w.ana)).responses[0].id).toBe(first.id);
  });

  it('answers the same when the phone sends an answer again because it heard nothing back', async () => {
    const promptId = await w.startPrompt();
    const body = { mediaType: 'photo', mediaKey: await w.upload(w.ana, 'photo') };
    const send = () => w.call(w.ana, 'post', `/api/prompt/${promptId}/responses`).send(body);

    const first = await send().expect(201);
    const again = await send().expect(200);

    expect(again.body.response).toMatchObject({ id: first.body.response.id, mediaUrl: first.body.response.mediaUrl });
    expect(w.count('prompt_responses')).toBe(1);
  });

  it('tells everybody, live and in the activity list, that a prompt has started', async () => {
    const started = await w.liveDuring([w.ben, w.dan], () => w.startPrompt());
    for (const heard of started) expect(heard.map((e) => e.type)).toEqual(['prompt.triggered']);
    for (const who of [w.ana, w.ben, w.cleo, w.dan]) {
      const { notifications, unread } = await w.activity(who);
      expect(notifications.map((n) => [n.kind, n.url])).toEqual([['daily_prompt', '/prompt']]);
      expect(unread).toBe(1);
    }
  });
});

describe('when the next prompt starts', () => {
  it('deletes the answers, the replies and all their files for good', async () => {
    const promptId = await w.startPrompt();
    const answer = await w.answer(w.ana, promptId);
    await w.answer(w.ben, promptId);
    const reply = await w.replyToAnswer(w.ben, answer.id);
    const [clip, cover] = [await w.upload(w.cleo, 'video'), await w.upload(w.cleo, 'photo')];
    await w
      .call(w.cleo, 'post', `/api/prompt/${promptId}/responses`)
      .send({ mediaType: 'video', videoKey: clip, mediaKey: cover, durationSec: 4 })
      .expect(201);

    const next = await w.startPrompt();

    for (const key of [answer.mediaKey, reply.mediaKey, clip, cover]) {
      expect(w.isGone(key)).toBe(true);
      await media(w.ben, key).expect(404);
    }
    expect(w.count('prompt_responses')).toBe(0);
    expect(w.count('prompt_visual_replies')).toBe(0);
    expect((await today(w.ana)).id).toBe(next);
  });

  it('takes nothing else: posts, comments and a picture that is also in a post stay', async () => {
    const promptId = await w.startPrompt();
    const { mediaKey } = await w.answer(w.ana, promptId);
    const shared = await w.post(w.ana, { type: 'photo', mediaKey });
    const voice = await w.upload(w.ben, 'audio');
    await w.comment(w.ben, shared, { type: 'audio', audioKey: voice, audioDurationSec: 3 });
    const clip = await w.upload(w.cleo, 'video');
    await w.post(w.cleo, { type: 'video-reply', videoKey: clip, replyingToPostId: shared });
    const unposted = await w.upload(w.cleo, 'photo'); // about to be posted

    await w.startPrompt();

    for (const key of [mediaKey, voice, clip, unposted]) expect(w.isGone(key)).toBe(false);
    expect([w.count('posts'), w.count('comments'), w.count('prompt_responses')]).toEqual([2, 1, 0]);
    expect(w.count('daily_prompts')).toBe(2); // the questions are remembered, so that none comes back too soon
    await media(w.ben, mediaKey).expect(200);
  });

  it('refuses what comes too late for the earlier prompt, even while its 10 minutes still ran', async () => {
    const old = await w.startPrompt();
    const answer = await w.answer(w.ana, old);
    const next = await w.startPrompt(); // an admin trying one out

    const late = await tryAnswer(w.ben, old);
    expect(late.status).toBe(410);
    expect(late.body.error).toBe('The next prompt has started, so this one is closed');
    const reply = await tryReply(w.ben, answer.id);
    expect(reply.status).toBe(404);
    expect(reply.body.error).toBe("This answer isn't available any more.");

    expect(w.count('prompt_responses')).toBe(0);
    expect((await tryAnswer(w.ben, next)).status).toBe(201);
  });
});

describe('starting the server', () => {
  /** Stops the server and starts it again with the same data, as an update does. */
  const restart = async () => {
    await w.srv.close();
    w.srv = createBitsServer({ dataDir: w.dir, pushOffline: true });
  };

  it("keeps the current prompt's answers and replies, also when its time is long up", async () => {
    const promptId = await w.startPrompt();
    const answer = await w.answer(w.ana, promptId);
    await w.answer(w.ben, promptId);
    const reply = await w.replyToAnswer(w.ben, answer.id);
    const day = 26 * 3_600_000;
    w.srv.db.prepare('UPDATE daily_prompts SET triggered_at = triggered_at - ?, expires_at = expires_at - ?').run(day, day);

    await restart();
    await restart();

    const [, anas] = (await today(w.cleo)).responses;
    expect(anas).toMatchObject({ id: answer.id, visualReplies: [{ id: reply.id }] });
    await media(w.cleo, answer.mediaKey).expect(200);
    await media(w.cleo, reply.mediaKey).expect(200);
  });

  it('clears away what earlier versions left of earlier prompts, and nothing else', async () => {
    const DAY = 24 * 3_600_000;
    const files: Record<string, string> = {};
    const db = () => w.srv.db;
    // Three prompts with answers, the way the version before this one left them
    for (const [n, name] of ['oldest', 'older', 'current'].entries()) {
      const at = Date.now() - (3 - n) * DAY;
      db().prepare('INSERT INTO daily_prompts VALUES (?, ?, 10, ?, ?)').run(name, `Question ${n}`, at, at + 600_000);
      for (const who of [w.ana, w.ben]) {
        const key = (files[`${name}-${who.handle}`] = await w.upload(who, 'photo'));
        db()
          .prepare('INSERT INTO prompt_responses (id, prompt_id, author_id, media_type, media_url, created_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(`${name}-${who.handle}`, name, who.id, 'photo', `/media/${key}`, at + 1000);
      }
    }
    files.reply = await w.upload(w.cleo, 'photo');
    files.currentReply = await w.upload(w.cleo, 'photo');
    const reply = db().prepare(
      'INSERT INTO prompt_visual_replies (id, response_id, author_id, media_type, media_url, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    );
    reply.run('r-old', 'older-ana', w.cleo.id, 'photo', `/media/${files.reply}`, 5);
    reply.run('r-now', 'current-ana', w.cleo.id, 'photo', `/media/${files.currentReply}`, 6);
    const post = await w.post(w.ana, { type: 'photo', mediaKey: files['oldest-ana'], caption: 'Also a post' });

    await restart();

    const left = db().prepare('SELECT id FROM prompt_responses ORDER BY id').all().map((r) => r.id);
    expect(left).toEqual(['current-ana', 'current-ben']);
    expect(db().prepare('SELECT id FROM prompt_visual_replies').all().map((r) => r.id)).toEqual(['r-now']);
    await expect.poll(() => Object.keys(files).filter((name) => w.isGone(files[name])).sort()).toEqual([
      'older-ana', 'older-ben', 'oldest-ben', 'reply',
    ]);
    expect(await w.feedIds(w.ben)).toEqual([post]);
    await media(w.ben, files['oldest-ana']).expect(200);
    expect(w.count('daily_prompts')).toBe(3);
  });

  it('leaves a server alone that has had no prompt yet', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-no-prompt-'));
    for (const _ of [1, 2]) {
      const srv = createBitsServer({ dataDir: dir, pushOffline: true });
      await srv.close();
    }
    const db = new DatabaseSync(path.join(dir, 'bits.db'));
    expect(db.prepare('SELECT COUNT(*) AS c FROM daily_prompts').get()).toEqual({ c: 0 });
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
