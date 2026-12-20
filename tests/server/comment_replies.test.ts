import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PASSWORD, Person, World } from './world.ts';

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

  it('names a hidden conversation differently for everybody, so that two people cannot find out it is the same', async () => {
    await reply(w.ben, await w.comment(w.dan, postId, 'One'), 'a');
    const nameFor = async (who: Person) => (await comments(who))[0].threadId;
    expect(await nameFor(w.ana)).toBe(await nameFor(w.ana));
    expect(await nameFor(w.ana)).not.toBe(await nameFor(w.cleo));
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

  it('never points to a comment under another post', async () => {
    const elsewhere = await w.comment(w.cleo, await w.post(w.ben, { type: 'discussion', text: 'Other' }), 'Over here');
    w.srv.db.exec('DELETE FROM notifications');
    const sent = await w
      .call(w.ana, 'post', `/api/posts/${postId}/comments`)
      .send({ type: 'text', text: 'Hm', replyToCommentId: elsewhere })
      .expect(201);
    expect([sent.body.comment.replyTo, sent.body.comment.threadId]).toEqual([undefined, sent.body.comment.id]);
    expect((await w.activity(w.cleo)).notifications).toEqual([]);
  });

  it('does not tell somebody who sees "someone" that this person deleted the comment or the account', async () => {
    const dan1 = await w.comment(w.dan, postId, 'One');
    await reply(w.ben, dan1, 'Yes');
    await reply(w.ben, await w.comment(w.dan, postId, 'Two'), 'And yes');
    const before = (await read(w.ana)).text;
    await w.call(w.dan, 'delete', `/api/posts/${postId}/comments/${dan1}`).expect(200);
    expect((await read(w.ana)).text).toBe(before);
    expect((await comments(w.ben))[0].replyTo).toEqual({ kind: 'deleted' });
    await w.call(w.dan, 'post', '/api/account/delete').send({ password: PASSWORD }).expect(200);
    expect((await read(w.ana)).text).toBe(before);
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

  it('leaves your own words, other words with an @, and ordinary email addresses as they were typed', async () => {
    await w.comment(w.ana, postId, 'Ask @dan or @nobody_here, or write to soup@kitchen.example');
    // Ana typed it herself. Changing it would tell her that a person called dan exists.
    expect((await comments(w.ana))[0]).toMatchObject({
      text: 'Ask @dan or @nobody_here, or write to soup@kitchen.example',
      mentions: [],
    });
    expect((await comments(w.cleo))[0].text).toBe('Ask @someone or @nobody_here, or write to soup@kitchen.example');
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

/**
 * The version before kept only the top comment of a conversation with a reply, and the first name
 * of whoever was answered. The app put "@handle " in front of the text, which people could remove.
 */
describe('Who a reply from the version before was for', () => {
  let w: World;
  let postId: string;
  let clock = 1000;
  beforeEach(async () => {
    w = await World.create();
    await w.befriend(w.cleo, w.dan); // so Dan is a stranger to Ana only
    postId = await w.post(w.ben, { type: 'discussion', text: 'Who is coming?' });
  });
  afterEach(() => w.close());

  /** Stores a comment the way that version did. */
  const old = (who: Person, text: string | null, top?: string, name?: string) => {
    const id = `cmt_old${clock}`;
    w.srv.db
      .prepare(
        `INSERT INTO comments (id, post_id, author_id, type, text, mentions_json, reply_to_comment_id, reply_to_name, audio_json, gif_json, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL, ?)`
      )
      .run(
        id, postId, who.id, text === null ? 'audio' : 'text', text, top ?? null, name ?? null,
        text === null ? '{"audioUrl":"/media/x.m4a","durationSec":2,"bars":[]}' : null, clock++
      );
    return id;
  };
  const labelsFor = async (who: Person) =>
    Object.fromEntries(
      (await w.call(who, 'get', `/api/posts/${postId}/comments`).expect(200)).body.comments.map((c: any) => [c.id, c.replyTo])
    );
  const to = (commentId: string, who: Person) => ({ kind: 'visible', commentId, authorId: who.id });
  const someone = { kind: 'hidden' };

  it('is the person who was named, not the one who started the conversation', async () => {
    const cleo1 = old(w.cleo, 'Me');
    const ben1 = old(w.ben, '@cleo great', cleo1, 'Cleo');
    const dan1 = old(w.dan, '@ben me too', cleo1, 'Ben');
    const ana1 = old(w.ana, 'And me', cleo1, 'Ben'); // took the handle out
    const ben2 = old(w.ben, null, cleo1, 'Dan'); // a recording
    const cleo2 = old(w.cleo, 'So many!', cleo1, 'yourself');

    expect(await labelsFor(w.cleo)).toEqual({
      [cleo1]: undefined,
      [ben1]: to(cleo1, w.cleo),
      [dan1]: to(ben1, w.ben),
      [ana1]: to(ben1, w.ben),
      [ben2]: to(dan1, w.dan),
      [cleo2]: to(cleo1, w.cleo),
    });
    // Ana does not know Dan
    expect(await labelsFor(w.ana)).toEqual({
      [cleo1]: undefined,
      [ben1]: to(cleo1, w.cleo),
      [ana1]: to(ben1, w.ben),
      [ben2]: someone,
      [cleo2]: to(cleo1, w.cleo),
    });
  });

  it('is found by the last thing that person said before it', async () => {
    const cleo1 = old(w.cleo, 'Me');
    old(w.ben, 'One', cleo1, 'Cleo');
    const ben2 = old(w.ben, 'Two', cleo1, 'Cleo');
    const ana1 = old(w.ana, '@ben both?', cleo1, 'Ben');
    old(w.ben, 'Three', cleo1, 'Ana');
    expect((await labelsFor(w.ana))[ana1]).toEqual(to(ben2, w.ben));
  });

  it('is left open when two people fit, and the handle settles it when it is there', async () => {
    const other = await w.join('benny', 'Ben Other');
    await w.befriend(w.ben, other);
    await w.befriend(w.ana, other);
    const cleo1 = old(w.cleo, 'Me');
    old(w.ben, 'Hi', cleo1, 'Cleo');
    const benny1 = old(other, 'Ho', cleo1, 'Cleo');
    const which = old(w.ana, 'Nice', cleo1, 'Ben');
    const clear = old(w.ana, '@benny nice', cleo1, 'Ben');
    const labels = await labelsFor(w.ana);
    expect([labels[which], labels[clear]]).toEqual([undefined, to(benny1, other)]);
  });

  it('is left open when the name and the handle do not fit together, or nothing fits', async () => {
    const cleo1 = old(w.cleo, 'Me');
    const ben1 = old(w.ben, 'Hi', cleo1, 'Cleo');
    const both = old(w.ana, '@ben look what she wrote', cleo1, 'Cleo');
    const nobody = old(w.ana, 'Hm', cleo1, 'Zoe');
    const renamed = old(w.ana, '@ben Hm', cleo1, 'Benjamin'); // he has changed his name since
    const labels = await labelsFor(w.ana);
    expect([labels[both], labels[nobody], labels[renamed]]).toEqual([undefined, undefined, to(ben1, w.ben)]);
  });

  it('stays the same when what it answers is deleted: nobody else takes that place', async () => {
    const other = await w.join('benny', 'Ben Other');
    await w.befriend(w.ben, other);
    await w.befriend(w.ana, other);
    const cleo1 = old(w.cleo, 'Me');
    const ben1 = old(w.ben, 'Hi', cleo1, 'Cleo');
    const dan1 = old(w.dan, 'Hey', cleo1, 'Cleo');
    old(other, 'Ho', cleo1, 'Cleo');
    const toBen = old(w.ana, '@ben nice', cleo1, 'Ben');
    const unclear = old(w.ana, 'Nice', cleo1, 'Ben');
    const toCleo = old(w.ben, '@cleo nice', cleo1, 'Cleo');
    const toDan = old(w.cleo, '@dan nice', cleo1, 'Dan');
    for (const [who, id] of [[w.ben, ben1], [w.dan, dan1], [w.cleo, cleo1]] as const) {
      await w.call(who, 'delete', `/api/posts/${postId}/comments/${id}`).expect(200);
    }
    const deleted = { kind: 'deleted' };
    const anas = await labelsFor(w.ana);
    expect([anas[toBen], anas[unclear], anas[toCleo]]).toEqual([deleted, someone, deleted]);
    expect(anas[toDan]).toEqual(someone); // she does not know him, so she does not learn that he deleted something
    expect((await labelsFor(w.ben))[toDan]).toEqual(deleted);
  });

  it('stays the same when that person deletes their account', async () => {
    const other = await w.join('benny', 'Ben Other');
    for (const friend of [w.ben, w.ana, w.cleo]) await w.befriend(friend, other);
    const cleo1 = old(w.cleo, 'Me');
    old(other, 'Ho', cleo1, 'Cleo');
    old(w.dan, 'Hey', cleo1, 'Cleo');
    const toBenny = old(w.ana, '@benny nice', cleo1, 'Ben');
    const toDan = old(w.cleo, 'Nice', cleo1, 'Dan');
    const newToBenny = await w.comment(w.ana, postId, {
      type: 'text', text: 'New', replyToCommentId: await w.comment(other, postId, 'New one'),
    });
    old(w.ben, 'I am the other one', cleo1, 'Cleo');
    for (const who of [other, w.dan]) {
      await w.call(who, 'post', '/api/account/delete').send({ password: PASSWORD }).expect(200);
    }
    const labels = await labelsFor(w.cleo);
    expect([labels[toBenny], labels[toDan], labels[newToBenny]]).toEqual([someone, someone, someone]);
  });

  it('is found at once for an app that is still the old one', async () => {
    const cleo1 = await w.comment(w.cleo, postId, 'Me');
    const ana1 = await w.comment(w.ana, postId, { type: 'text', text: 'Me too', replyToCommentId: cleo1 });
    w.srv.db.exec('DELETE FROM notifications');
    const send = async (text: string, replyToName: string) =>
      (
        await w
          .call(w.ben, 'post', `/api/posts/${postId}/comments`)
          .send({ type: 'text', text, replyToCommentId: cleo1, replyToName })
          .expect(201)
      ).body.comment;

    expect((await send('@ana great', 'Ana')).replyTo).toEqual(to(ana1, w.ana));
    expect((await send('Great', 'Cleo')).replyTo).toEqual(to(cleo1, w.cleo));
    const unclear = await send('Hm', 'Zoe');
    expect([unclear.replyTo, unclear.threadId]).toEqual([undefined, cleo1]);
    const heard = async (who: Person) => (await w.activity(who)).notifications.map((n) => n.body);
    expect(await heard(w.ana)).toEqual(['Ben Friend mentioned you in a comment']);
    expect(await heard(w.cleo)).toEqual(['Ben Friend replied to your comment: "Great"']);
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

  it('shows circle-visible video replies inside Comments, hides strangers video replies, and redacts stranger mentions', async () => {
    const anasPost = await w.post(w.ana, { type: 'discussion', text: 'Anyone up for ramen?' });
    const bensReply = await w.post(w.ben, {
      type: 'video-reply',
      mediaKey: await w.upload(w.ben, 'photo'),
      videoKey: await w.upload(w.ben, 'video'),
      durationSec: 11,
      caption: 'Heading over with @dan and @ana',
      replyingToPostId: anasPost,
    });
    // Dan is only connected to Ben, so let's connect Dan to Ana (still a stranger to Cleo)
    await w.befriend(w.ana, w.dan);
    const dansReply = await w.post(w.dan, {
      type: 'video-reply',
      videoKey: await w.upload(w.dan, 'video'),
      durationSec: 7,
      caption: 'Count me in!',
      replyingToPostId: anasPost,
    });

    // Ana knows both Ben and Dan -> sees both video replies in Comments and commentCount === 2
    const anaPostRes = await w.call(w.ana, 'get', `/api/posts/${anasPost}`).expect(200);
    expect(anaPostRes.body.post.commentCount).toBe(2);
    const anaComments = await w.call(w.ana, 'get', `/api/posts/${anasPost}/comments`).expect(200);
    expect(anaComments.body.videoReplies.map((v: { id: string }) => v.id)).toEqual([bensReply, dansReply]);
    expect(anaComments.body.videoReplies[0].caption).toBe('Heading over with @dan and @ana');
    expect(anaComments.body.videoReplies[0].durationSec).toBe(11);

    // Cleo knows Ana and Ben, NOT Dan -> sees ONLY Ben's video reply, commentCount === 1, and @dan is redacted
    const cleoPostRes = await w.call(w.cleo, 'get', `/api/posts/${anasPost}`).expect(200);
    expect(cleoPostRes.body.post.commentCount).toBe(1);
    const cleoComments = await w.call(w.cleo, 'get', `/api/posts/${anasPost}/comments`).expect(200);
    expect(cleoComments.body.videoReplies.map((v: { id: string }) => v.id)).toEqual([bensReply]);
    expect(cleoComments.body.videoReplies[0].caption).toBe('Heading over with @someone and @ana');
    expect(cleoComments.text.toLowerCase()).not.toContain('dan');
    expect(cleoComments.text).not.toContain(dansReply);

    // Deleting Ben's video reply immediately removes it from Comments and drops Cleo's commentCount to 0
    await w.call(w.ben, 'delete', `/api/posts/${bensReply}`).expect(200);
    const afterDelete = await w.call(w.cleo, 'get', `/api/posts/${anasPost}/comments`).expect(200);
    expect(afterDelete.body.videoReplies).toEqual([]);
    const postAfterDelete = await w.call(w.cleo, 'get', `/api/posts/${anasPost}`).expect(200);
    expect(postAfterDelete.body.post.commentCount).toBe(0);
  });

  it('marks posts from yesterday as isOlder even if posted less than 18 hours ago', async () => {
    const yesterdayPost = await w.post(w.ben, { type: 'discussion', text: 'Posted last night' });
    const todayPost = await w.post(w.ben, { type: 'discussion', text: 'Posted today' });
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    w.srv.db.prepare('UPDATE posts SET created_at = ? WHERE id = ?').run(startOfToday - 60_000, yesterdayPost);

    const feed = await w.call(w.ana, 'get', '/api/feed').expect(200);
    const byId = (id: string) => feed.body.posts.find((p: { id: string }) => p.id === id);
    expect(byId(yesterdayPost).isOlder).toBe(true);
    expect(byId(todayPost).isOlder).toBe(false);
  });
});
