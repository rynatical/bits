import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { PASSWORD, World } from './world.ts';

let w: World;
beforeEach(async () => {
  w = await World.create();
});
afterEach(() => w.close());

/** As long as the app shows room for. The spaces around it are not counted and not kept. */
const just = (length: number) => `  ${'ä'.repeat(length)}\n`;
const refused = (res: request.Response, what: string, over: number, most: number) =>
  expect(res.body.error).toBe(`${what} is ${over} ${over === 1 ? 'character' : 'characters'} too long. The most is ${most}.`);

describe('text that is too long is refused with a reason, never cut', () => {
  it('in a Talk and a caption', async () => {
    const send = (body: Record<string, unknown>) => w.call(w.ana, 'post', '/api/posts').send(body);
    refused(await send({ type: 'discussion', text: just(1201) }).expect(400), 'Your Talk', 1, 1200);
    const talk = await send({ type: 'discussion', text: just(1200) }).expect(201);
    expect(talk.body.post.text).toHaveLength(1200);

    const mediaKey = await w.upload(w.ana, 'photo');
    refused(await send({ type: 'photo', mediaKey, caption: just(450) }).expect(400), 'The caption', 50, 400);
    const photo = await send({ type: 'photo', mediaKey, caption: just(400) }).expect(201);
    expect(photo.body.post.caption).toHaveLength(400);
    expect(w.count('posts')).toBe(2);
  });

  it('when a post is changed, which leaves the post as it was', async () => {
    const talk = await w.post(w.ana, { type: 'discussion', text: 'Same' });
    const photo = await w.post(w.ana, { type: 'photo', mediaKey: await w.upload(w.ana, 'photo'), caption: 'Mine' });
    const change = (id: string, body: object) => w.call(w.ana, 'patch', `/api/posts/${id}`).send(body);
    refused(await change(talk, { text: just(1300) }).expect(400), 'Your Talk', 100, 1200);
    refused(await change(photo, { caption: just(401) }).expect(400), 'The caption', 1, 400);
    const read = (id: string) => w.call(w.ana, 'get', `/api/posts/${id}`).expect(200);
    expect((await read(talk)).body.post).toMatchObject({ text: 'Same' });
    expect((await read(talk)).body.post).not.toHaveProperty('editedAt');
    expect((await read(photo)).body.post).toMatchObject({ caption: 'Mine' });
  });

  it('in a comment', async () => {
    const postId = await w.post(w.ana, { type: 'discussion', text: 'Hi' });
    const send = (text: string) => w.call(w.ben, 'post', `/api/posts/${postId}/comments`).send({ type: 'text', text });
    refused(await send(just(903)).expect(400), 'Your comment', 303, 600);
    expect((await send(just(600)).expect(201)).body.comment.text).toHaveLength(600);
    expect(w.count('comments')).toBe(1);
  });

  it('in a profile, where nothing else is saved either', async () => {
    const save = (body: object) => w.call(w.ana, 'patch', '/api/profile').send(body);
    const me = async () => (await w.call(w.ana, 'get', '/api/auth/me').expect(200)).body.user;
    const before = await me();
    refused(await save({ bio: just(221), currentVibe: 'Busy' }).expect(400), 'Your text about you', 1, 220);
    refused(await save({ currentVibe: just(60) }).expect(400), 'Your vibe', 20, 40);
    refused(await save({ displayName: just(41) }).expect(400), 'Your name', 1, 40);
    expect(await me()).toEqual(before);

    await save({ bio: just(220), currentVibe: just(40), displayName: just(40) }).expect(200);
    expect(await me()).toMatchObject({ bio: 'ä'.repeat(220), currentVibe: 'ä'.repeat(40), displayName: 'ä'.repeat(40) });
  });

  it('in the name of a new account', async () => {
    const join = (displayName: string, inviteCode: string) =>
      request(w.srv.app).post('/api/auth/register').send({ handle: 'eve', displayName, password: PASSWORD, inviteCode });
    const code = await w.invite(w.ana);
    refused(await join(just(41), code).expect(400), 'Your name', 1, 40);
    expect(w.count('users', 'handle = ?', 'eve')).toBe(0);
    await join(just(40), code).expect(201); // the invite was not used up by the refusal
  });

  it('in the words on a video', async () => {
    const send = async (overlayText: string) =>
      w
        .call(w.ana, 'post', '/api/posts')
        .send({ type: 'video', videoKey: await w.upload(w.ana, 'video'), videoEdit: { overlayText } });
    const tooLong = await send(just(121));
    expect(tooLong.status).toBe(400);
    refused(tooLong, 'The text on your video', 1, 120);
    const fits = await send(just(120));
    expect(fits.status).toBe(201);
    expect(fits.body.post.videoEdit.overlayText).toHaveLength(120);
  });
});

describe('quotes that are only the start say so', () => {
  const long = `Dinner ${'x'.repeat(100)}`;

  it('in a notification', async () => {
    const postId = await w.post(w.ana, { type: 'discussion', text: 'Hi' });
    await w.comment(w.ben, postId, long);
    await w.comment(w.ben, postId, 'Short one');
    const bodies = (await w.activity(w.ana)).notifications.map((n) => n.body);
    expect(bodies).toContain(`Ben Friend commented: "${long.slice(0, 59)}…"`);
    expect(bodies).toContain('Ben Friend commented: "Short one"');
  });

  it('above a video reply', async () => {
    const snippetOf = async (text: string) => {
      const replyingToPostId = await w.post(w.ana, { type: 'discussion', text });
      const videoKey = await w.upload(w.ben, 'video');
      const reply = await w.post(w.ben, { type: 'video-reply', videoKey, replyingToPostId });
      return (await w.call(w.ana, 'get', `/api/posts/${reply}`).expect(200)).body.post.replyingTo.snippet;
    };
    expect(await snippetOf(long)).toBe(`${long.slice(0, 61)}…`);
    expect(await snippetOf('Short one')).toBe('Short one');
  });
});
