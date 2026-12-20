import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { World } from './world.ts';

/** The phone got no answer, the person changed what they made and sent it again: "<id>", "<id>-v2", "<id>-v3". */
describe('something that was changed after its answer got lost', () => {
  let w: World;
  beforeEach(async () => {
    w = await World.create();
  });
  afterEach(() => w.close());

  const ID = '0123456789abcdef01234567';
  const talk = (text: string, clientId: string, who = w.ana) =>
    w.call(who, 'post', '/api/posts').send({ type: 'discussion', text, clientId });
  const whatWentOut = (id: string, who = w.ana) => w.call(who, 'get', `/api/posts/sent/${id}`).expect(200);

  it('is not posted a second time, and the phone hears which version is out', async () => {
    const first = await talk('Dinner?', ID).expect(201);
    const changed = await talk('Lunch?', `${ID}-v2`).expect(200);
    expect(changed.body).toMatchObject({ sentAs: ID, post: { id: first.body.post.id, text: 'Dinner?' } });
    expect((await talk('Lunch?', `${ID}-v3`).expect(200)).body.sentAs).toBe(ID);
    expect(w.count('posts')).toBe(1);
  });

  it('is posted when the first never arrived, and then that one can not come later', async () => {
    const changed = await talk('Lunch?', `${ID}-v2`).expect(201);
    const late = await talk('Dinner?', ID).expect(200);
    expect(late.body).toMatchObject({ sentAs: `${ID}-v2`, post: { id: changed.body.post.id, text: 'Lunch?' } });
    expect(w.count('posts')).toBe(1);
  });

  it('can take the place of the first once that is deleted', async () => {
    const first = await talk('Dinner?', ID).expect(201);
    await w.call(w.ana, 'delete', `/api/posts/${first.body.post.id}`).expect(200);
    await talk('Lunch?', `${ID}-v2`).expect(201);
    expect((await whatWentOut(ID)).body.post.text).toBe('Lunch?');
  });

  it('is told apart from what others sent, and from ids that only begin alike', async () => {
    await talk('Dinner?', ID).expect(201);
    await talk('Lunch?', `${ID}-v2`, w.ben).expect(201);
    await talk('Coffee?', `${ID}9-v2`).expect(201);
    await talk('Tea?', `${ID}-x`).expect(201);
    expect(w.count('posts')).toBe(4);
  });

  it('can be asked for: the post that is out, or nothing', async () => {
    expect((await whatWentOut(ID)).body).toEqual({ post: null });
    const { post } = (await talk('Lunch?', `${ID}-v2`).expect(201)).body;
    expect((await whatWentOut(ID)).body).toEqual({ post, sentAs: `${ID}-v2` });
    expect((await whatWentOut(`${ID}-v3`)).body.post.id).toBe(post.id);
    expect((await whatWentOut(ID, w.ben)).body).toEqual({ post: null }); // a friend, but not the sender
    await w.call(null, 'get', `/api/posts/sent/${ID}`).expect(401);
  });

  it('works the same for a reply to a prompt answer', async () => {
    const promptId = await w.startPrompt();
    const answer = await w.answer(w.ana, promptId);
    w.closePrompt(promptId);
    const reply = async (clientId: string) =>
      w
        .call(w.ben, 'post', `/api/prompt/responses/${answer.id}/replies`)
        .send({ mediaType: 'photo', mediaKey: await w.upload(w.ben, 'photo'), clientId });
    const first = (await reply(ID)).body.reply;
    const again = await reply(`${ID}-v2`);
    expect([again.status, again.body]).toEqual([200, { sentAs: ID, reply: first }]);
    expect(w.count('prompt_visual_replies')).toBe(1);
  });
});
