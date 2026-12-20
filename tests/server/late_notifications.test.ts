import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PASSWORD, Push, World } from './world.ts';

describe('A notification that is still going out', () => {
  let w: World;
  let arrived: Push[];
  let goOn: () => void;
  beforeEach(async () => {
    w = await World.create();
    // Six phones, four at a time: the last two wait until the first four are done
    const held = new Promise<void>((done) => (goOn = done));
    arrived = w.phones([w.ana, w.ana, w.ana, w.ana, w.ana, w.ana], () => held);
  });
  afterEach(() => {
    goOn();
    vi.restoreAllMocks();
    return w.close();
  });

  /** Does `work` while the first four phones have it, and says how many have it in the end. */
  const phonesAfter = async (work: () => Promise<unknown>) => {
    await vi.waitFor(() => expect(arrived).toHaveLength(4));
    await work();
    goOn();
    await new Promise((done) => setTimeout(done, 50));
    return arrived.length;
  };
  const commentByBen = async (text: object = { type: 'text', text: 'Private words' }) => {
    const postId = await w.post(w.ana, { type: 'discussion', text: 'Hi' });
    return { postId, commentId: await w.comment(w.ben, postId, text) };
  };
  const unfriend = () => w.call(w.ben, 'delete', `/api/circle/${w.ana.id}`).expect(200);

  it('reaches every phone when nothing happens', async () => {
    await commentByBen();
    expect(await phonesAfter(async () => {})).toBe(6);
  });

  it('stops when the comment is deleted', async () => {
    const { postId, commentId } = await commentByBen();
    expect(await phonesAfter(() => w.call(w.ben, 'delete', `/api/posts/${postId}/comments/${commentId}`).expect(200))).toBe(4);
  });

  it('stops when the post is deleted', async () => {
    const { postId } = await commentByBen();
    expect(await phonesAfter(() => w.call(w.ana, 'delete', `/api/posts/${postId}`).expect(200))).toBe(4);
  });

  it('stops when the two are no friends any more', async () => {
    await commentByBen();
    expect(await phonesAfter(unfriend)).toBe(4);
  });

  it('stops when whoever wrote it deletes their account', async () => {
    await commentByBen();
    expect(
      await phonesAfter(() => w.call(w.ben, 'post', '/api/account/delete').send({ password: PASSWORD }).expect(200))
    ).toBe(4);
  });

  it('stops when that kind is switched off', async () => {
    await commentByBen();
    expect(
      await phonesAfter(() => w.call(w.ana, 'patch', '/api/notifications/prefs').send({ replies: false }).expect(200))
    ).toBe(4);
  });

  it('stops when a reply to a prompt answer is deleted', async () => {
    w.srv.db.prepare('UPDATE users SET notif_prefs_json = ?').run('{"dailyPrompt":false}');
    const promptId = await w.startPrompt();
    const answer = await w.answer(w.ana, promptId);
    await w.answer(w.ben, promptId); // or he could not see hers yet
    const reply = await w.replyToAnswer(w.ben, answer.id);
    expect(await phonesAfter(() => w.call(w.ben, 'delete', `/api/prompt/replies/${reply.id}`).expect(200))).toBe(4);
  });

  it('keeps going when it was only read on another phone', async () => {
    await commentByBen();
    expect(await phonesAfter(() => w.call(w.ana, 'post', '/api/notifications/read').send({ all: true }).expect(200))).toBe(6);
  });

  it('does not name somebody who left the circle meanwhile', async () => {
    await commentByBen({ type: 'text', text: 'Ask @cleo' });
    await phonesAfter(() => w.call(w.ana, 'delete', `/api/circle/${w.cleo.id}`).expect(200));
    expect(arrived.map((push) => push.body)).toEqual([
      ...Array(4).fill('Ben Friend commented: "Ask @cleo"'),
      ...Array(2).fill('Ben Friend commented: "Ask @someone"'),
    ]);
  });

  describe('about a new post of a friend', () => {
    it.each([
      ['the post is deleted', (id: string) => w.call(w.ben, 'delete', `/api/posts/${id}`).expect(200)],
      ['the two are no friends any more', unfriend],
      [
        'that friend is switched off',
        () => w.call(w.ana, 'put', `/api/notifications/prefs/friends/${w.ben.id}`).send({ posts: false }).expect(200),
      ],
    ])('stops when %s', async (_what, end) => {
      const id = await w.post(w.ben, { type: 'discussion', text: 'News' });
      expect(await phonesAfter(() => end(id) as unknown as Promise<unknown>)).toBe(4);
    });
  });
});
