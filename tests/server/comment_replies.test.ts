import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Person, World } from './world.ts';

/**
 * Ben knows Ana and Dan. Ana and Dan do not know each other, so on Ben's posts each of them
 * sees Ben talking to "someone" when he answers the other.
 */
describe('Replies between people who do not share the same friends', () => {
  let w: World;
  let postId: string;
  beforeEach(async () => {
    w = await World.create();
    postId = await w.post(w.ben, { type: 'discussion', text: 'Soup tonight?' });
  });
  afterEach(() => w.close());

  const read = (who: Person, id = postId) => w.call(who, 'get', `/api/posts/${id}/comments`).expect(200);
  const comments = async (who: Person, id = postId): Promise<Array<Record<string, any>>> =>
    (await read(who, id)).body.comments;
  const reply = (who: Person, to: string, text: string, id = postId) =>
    w.comment(who, id, { type: 'text', text, replyToCommentId: to });
  const count = async (who: Person) =>
    (await w.call(who, 'get', `/api/posts/${postId}`).expect(200)).body.post.commentCount;

  it('shows each side their own conversation and "someone" for the rest', async () => {
    const dan1 = await w.comment(w.dan, postId, 'I bring bread');
    const ben1 = await reply(w.ben, dan1, '@dan perfect');

    // Ana: Ben talks to someone. Nothing in the answer says who.
    const first = await read(w.ana);
    expect(first.body.comments).toHaveLength(1);
    const [seen] = first.body.comments;
    expect(seen).toMatchObject({ id: ben1, authorId: w.ben.id, text: '@someone perfect', mentions: [] });
    expect(seen.replyTo).toEqual({ kind: 'hidden' });
    expect(seen).not.toHaveProperty('replyToCommentId');
    expect(seen).not.toHaveProperty('replyToName');
    for (const secret of ['dan', w.dan.id, dan1]) expect(first.text.toLowerCase()).not.toContain(secret.toLowerCase());
    expect(await count(w.ana)).toBe(1);

    // Ana answers Ben. Ben sees it in that conversation; for Dan nothing changes.
    const danBefore = (await read(w.dan)).text;
    const [danNews] = await w.liveDuring([w.dan], () => reply(w.ana, ben1, 'Me too!'));
    const ana1 = (await comments(w.ana))[1].id;
    expect(danNews).toEqual([]);
    expect((await read(w.dan)).text).toBe(danBefore);
    expect(await count(w.dan)).toBe(2);
    expect((await w.activity(w.dan)).notifications.filter((n) => n.actorId === w.ana.id)).toEqual([]);

    // Ben answers Ana: now Dan is the one who sees "someone".
    const ben2 = await reply(w.ben, ana1, '@ana great');
    const dans = await read(w.dan);
    expect(dans.body.comments.map((c: any) => [c.id, c.replyTo, c.threadId])).toEqual([
      [dan1, undefined, dan1],
      [ben1, { kind: 'visible', commentId: dan1, authorId: w.dan.id }, dan1],
      [ben2, { kind: 'hidden' }, dan1],
    ]);
    expect(dans.body.comments[2].text).toBe('@someone great');
    for (const secret of ['ana', w.ana.id, ana1]) expect(dans.text.toLowerCase()).not.toContain(secret.toLowerCase());

    // Ben wrote the post and knows both: he sees who answered whom, in one conversation.
    expect((await comments(w.ben)).map((c) => [c.id, c.replyTo, c.threadId])).toEqual([
      [dan1, undefined, dan1],
      [ben1, { kind: 'visible', commentId: dan1, authorId: w.dan.id }, dan1],
      [ana1, { kind: 'visible', commentId: ben1, authorId: w.ben.id }, dan1],
      [ben2, { kind: 'visible', commentId: ana1, authorId: w.ana.id }, dan1],
    ]);

    // Ana: the whole exchange stays together, under a name for the conversation that tells her nothing.
    const anas = await read(w.ana);
    expect(anas.body.comments.map((c: any) => [c.id, c.replyTo])).toEqual([
      [ben1, { kind: 'hidden' }],
      [ana1, { kind: 'visible', commentId: ben1, authorId: w.ben.id }],
      [ben2, { kind: 'visible', commentId: ana1, authorId: w.ana.id }],
    ]);
    expect(new Set(anas.body.comments.map((c: any) => c.threadId)).size).toBe(1);
    for (const secret of ['dan', w.dan.id, dan1]) expect(anas.text.toLowerCase()).not.toContain(secret.toLowerCase());
  });

  it('keeps two hidden conversations apart', async () => {
    const one = await w.comment(w.dan, postId, 'One');
    const two = await w.comment(w.dan, postId, 'Two');
    await reply(w.ben, one, 'a');
    await reply(w.ben, two, 'b');
    await reply(w.ben, one, 'c');
    const [a, b, c] = (await comments(w.ana)).map((x) => x.threadId);
    expect(a).toBe(c);
    expect(a).not.toBe(b);
  });

  it('remembers who was answered in a reply to a reply', async () => {
    const cleo1 = await w.comment(w.cleo, postId, 'Hi');
    const ana1 = await reply(w.ana, cleo1, 'Hello');
    const sent = await w
      .call(w.ben, 'post', `/api/posts/${postId}/comments`)
      .send({ type: 'text', text: 'Hey you', replyToCommentId: ana1, replyToName: 'Somebody Else' })
      .expect(201);

    const expected = {
      replyTo: { kind: 'visible', commentId: ana1, authorId: w.ana.id },
      threadId: cleo1,
      replyToCommentId: cleo1,
    };
    expect(sent.body.comment).toMatchObject(expected);
    expect((await comments(w.cleo))[2]).toMatchObject(expected);
    // The name the phone sent along is not believed, kept or passed on
    expect((await read(w.cleo)).text).not.toContain('Somebody Else');
    expect(w.count('comments', 'reply_to_name IS NOT NULL')).toBe(0);
  });

  it('treats a reply to a comment you cannot see like a reply to nothing', async () => {
    const hidden = await w.comment(w.dan, postId, 'Secret');
    const send = async (replyToCommentId: string) => {
      const res = await w
        .call(w.ana, 'post', `/api/posts/${postId}/comments`)
        .send({ type: 'text', text: 'Hm', replyToCommentId })
        .expect(201);
      const { id, threadId, createdAt, ...rest } = res.body.comment;
      expect(threadId).toBe(id);
      return rest;
    };
    expect(await send(hidden)).toEqual(await send('cmt_doesnotexist'));
    expect((await w.activity(w.dan)).notifications).toEqual([]);
  });

  it('says so when the original was deleted, and keeps the rest of the conversation together', async () => {
    const cleo1 = await w.comment(w.cleo, postId, 'Hi');
    const ben1 = await reply(w.ben, cleo1, 'Hello');
    const ana1 = await reply(w.ana, ben1, 'Hey');
    await w.call(w.cleo, 'delete', `/api/posts/${postId}/comments/${cleo1}`).expect(200);

    const left = await comments(w.ana);
    expect(left.map((c) => [c.id, c.replyTo])).toEqual([
      [ben1, { kind: 'deleted' }],
      [ana1, { kind: 'visible', commentId: ben1, authorId: w.ben.id }],
    ]);
    expect(left[0].threadId).toBe(left[1].threadId);

    // The conversation can go on
    const ben2 = await reply(w.ben, ana1, 'Still here');
    const after = await comments(w.ana);
    expect(after[2]).toMatchObject({ id: ben2, threadId: after[0].threadId });
  });

  it('turns a removed friend into someone from then on', async () => {
    const anas = await w.post(w.ana, { type: 'discussion', text: 'Hello' });
    const ben1 = await w.comment(w.ben, anas, 'Hi');
    await reply(w.cleo, ben1, '@ben and (@ben) hello', anas);
    expect((await comments(w.ana, anas))[1]).toMatchObject({
      text: '@ben and (@ben) hello',
      mentions: ['ben'],
      replyTo: { kind: 'visible', commentId: ben1, authorId: w.ben.id },
    });

    await w.call(w.ana, 'delete', `/api/circle/${w.ben.id}`).expect(200);

    const res = await read(w.ana, anas);
    expect(res.body.comments).toHaveLength(1);
    expect(res.body.comments[0]).toMatchObject({
      text: '@someone and (@someone) hello',
      mentions: [],
      replyTo: { kind: 'hidden' },
    });
    for (const secret of ['ben', w.ben.id, ben1]) expect(res.text.toLowerCase()).not.toContain(secret.toLowerCase());
  });

  it('leaves your own words, other words with an @, and email addresses as they were typed', async () => {
    await w.comment(w.ana, postId, 'Ask @dan or @nobody_here, or write to soup@dan.example');
    // Ana typed it herself. Changing it would tell her that a person called dan exists.
    expect((await comments(w.ana))[0]).toMatchObject({
      text: 'Ask @dan or @nobody_here, or write to soup@dan.example',
      mentions: [],
    });
    expect((await comments(w.cleo))[0].text).toBe('Ask @someone or @nobody_here, or write to soup@dan.example');
    expect((await comments(w.ben))[0].mentions).toEqual(['dan']);
  });

  it('tells the person who was answered, once, and never names a stranger in a notification', async () => {
    const anas = await w.post(w.ana, { type: 'discussion', text: 'Hello' });
    const cleo1 = await w.comment(w.cleo, anas, 'Hi');
    await reply(w.ben, cleo1, '@dan should see this', anas);

    expect((await w.activity(w.cleo)).notifications.map((n) => n.body)).toEqual([
      'Ben Friend replied to your comment: "@someone should see this"',
    ]);
    expect((await w.activity(w.ana)).notifications.map((n) => n.body)).toEqual([
      'Ben Friend commented: "@someone should see this"',
      'Cleo Friend commented: "Hi"',
    ]);
    expect((await w.activity(w.dan)).notifications).toEqual([]);

    // Answered and mentioned at once, or answered by the post's author: one notification
    w.srv.db.prepare('DELETE FROM notifications').run();
    await reply(w.ana, cleo1, '@cleo hi', anas);
    expect((await w.activity(w.cleo)).notifications.map((n) => n.kind)).toEqual(['mention']);
  });

  it('does not tell somebody about an answer on a post they can no longer open', async () => {
    const cleo1 = await w.comment(w.cleo, postId, 'Hi');
    await w.call(w.ben, 'delete', `/api/circle/${w.cleo.id}`).expect(200);
    await reply(w.ana, cleo1, 'Hello');
    expect((await w.activity(w.cleo)).notifications).toEqual([]);
    expect(w.count('notifications', 'user_id = ?', w.cleo.id)).toBe(0);
  });

  it('removes the name of a deleted account from the words of others', async () => {
    await w.comment(w.ben, postId, 'Bye @dan');
    await w.call(w.dan, 'post', '/api/account/delete').send({ password: 'Password123!' }).expect(200);
    expect((await comments(w.ana))[0].text).toBe('Bye @someone');
  });

  it('does not hand out the name "someone"', async () => {
    const res = await w
      .call(null, 'post', '/api/auth/register')
      .send({ handle: 'Someone', displayName: 'X', password: 'Password123!', inviteCode: await w.invite(w.ana) });
    expect(res.status).toBe(409);
  });
});

describe('Posts that name or answer somebody the reader does not know', () => {
  let w: World;
  beforeEach(async () => {
    w = await World.create();
  });
  afterEach(() => w.close());

  it('shows handles of strangers in Talks and captions as "someone", and leaves your own words alone', async () => {
    const talk = await w.post(w.ben, { type: 'discussion', text: 'Dinner with @dan and @ana' });
    const photo = await w.post(w.ben, {
      type: 'photo',
      mediaKey: await w.upload(w.ben, 'photo'),
      caption: 'Photo by @Dan',
    });
    const reply = await w.post(w.cleo, {
      type: 'video-reply',
      videoKey: await w.upload(w.cleo, 'video'),
      replyingToPostId: talk,
    });

    const feed = await w.call(w.ana, 'get', '/api/feed').expect(200);
    const byId = (id: string) => feed.body.posts.find((p: { id: string }) => p.id === id);
    expect(byId(talk).text).toBe('Dinner with @someone and @ana');
    expect(byId(photo).caption).toBe('Photo by @someone');
    expect(byId(reply).replyingTo.snippet).toBe('Dinner with @someone and @ana');
    expect(feed.text.toLowerCase()).not.toContain('dan');

    const own = await w.call(w.ben, 'get', `/api/posts/${photo}`).expect(200);
    expect(own.body.post.caption).toBe('Photo by @Dan');
    await w.call(w.dan, 'post', '/api/account/delete').send({ password: 'Password123!' }).expect(200);
    expect((await w.call(w.ana, 'get', `/api/posts/${talk}`)).body.post.text).toBe('Dinner with @someone and @ana');
  });

  it('does not say which post a reply answers when you cannot see that post', async () => {
    const dans = await w.post(w.dan, { type: 'discussion', text: 'Only for my friends' });
    const reply = await w.post(w.ben, {
      type: 'video-reply',
      videoKey: await w.upload(w.ben, 'video'),
      replyingToPostId: dans,
    });
    const res = await w.call(w.ana, 'get', `/api/posts/${reply}`).expect(200);
    expect(res.body.post.replyingTo).toEqual({ originalInCircle: false });
    for (const secret of [dans, w.dan.id, 'dan']) expect(res.text.toLowerCase()).not.toContain(secret.toLowerCase());
  });
});
