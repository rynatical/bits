import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Person, World } from './world.ts';

describe('Friends, invites, activity and live news', () => {
  let w: World;
  beforeEach(async () => {
    w = await World.create();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    return w.close();
  });

  const circleOf = async (who: typeof w.ana): Promise<string[]> =>
    (await w.call(who, 'get', '/api/circle').expect(200)).body.friends.map((f: { handle: string }) => f.handle).sort();

  describe('removing a friend', () => {
    it('ends it for both at once, without telling the other person', async () => {
      const photo = await w.upload(w.ben, 'photo');
      const bens = await w.post(w.ben, { type: 'photo', mediaKey: photo });
      const anas = await w.post(w.ana, { type: 'discussion', text: 'Hello' });
      await w.comment(w.ben, anas, 'A comment Ana no longer sees');
      const cleos = await w.comment(w.cleo, bens, 'Look at this @ana');
      expect(cleos).toBeTruthy();
      expect((await w.activity(w.ana)).notifications).toHaveLength(2);

      await w.call(w.ana, 'delete', `/api/circle/${w.ben.id}`).expect(200, { ok: true });

      expect(await circleOf(w.ana)).toEqual(['cleo']);
      expect(await circleOf(w.ben)).toEqual(['cleo', 'dan']);
      expect(await w.feedIds(w.ana)).toEqual([anas]);
      expect(await w.feedIds(w.ben)).toEqual([bens]);
      await w.call(w.ana, 'get', `/media/${photo}`).expect(403);
      const comments = await w.call(w.ana, 'get', `/api/posts/${anas}/comments`).expect(200);
      expect(comments.body.comments).toEqual([]);
      // Neither what he wrote to her nor where others mentioned her on his posts
      expect(await w.activity(w.ana)).toEqual({ unread: 0, notifications: [] });
      expect((await w.activity(w.ben)).notifications.some((n) => n.actorId === w.ana.id)).toBe(false);
      expect(w.count('notifications', 'user_id = ?', w.ben.id)).toBe(1); // Cleo's comment on his post
    });

    it('keeps no notification of one about the other, on either side', async () => {
      await w.comment(w.ben, await w.post(w.ana, { type: 'discussion', text: 'Hi' }), 'Hello');
      await w.comment(w.ana, await w.post(w.ben, { type: 'discussion', text: 'Hi' }), 'Hello');
      const between = () =>
        w.count('notifications', '(user_id = ? AND actor_id = ?) OR (actor_id = ? AND user_id = ?)', w.ana.id, w.ben.id, w.ana.id, w.ben.id);
      expect(between()).toBe(2);
      await w.call(w.ana, 'delete', `/api/circle/${w.ben.id}`).expect(200);
      expect(between()).toBe(0);
    });

    it('answers the same for somebody who is no friend and somebody who does not exist', async () => {
      const stranger = await w.call(w.ana, 'delete', `/api/circle/${w.dan.id}`).expect(404);
      const missing = await w.call(w.ana, 'delete', '/api/circle/u_nobody').expect(404);
      const self = await w.call(w.ana, 'delete', `/api/circle/${w.ana.id}`).expect(404);
      expect(stranger.body).toEqual(missing.body);
      expect(self.body).toEqual(missing.body);
      await w.call(null, 'delete', `/api/circle/${w.ben.id}`).expect(401);
      expect(await circleOf(w.ana)).toEqual(['ben', 'cleo']);
    });

    it('needs a new invite to connect again: one from before does not work any more', async () => {
      const oldInvite = await w.invite(w.ana);
      await w.call(w.ana, 'delete', `/api/circle/${w.ben.id}`).expect(200);

      const refused = await w.call(w.ben, 'post', `/api/nfc/invites/${oldInvite}/accept`).expect(404);
      const missing = await w.call(w.ben, 'post', '/api/nfc/invites/nope/accept').expect(404);
      expect(refused.body).toEqual(missing.body);
      await w.call(w.dan, 'post', `/api/nfc/invites/${oldInvite}/accept`).expect(200); // for others it still works

      await w.befriend(w.ana, w.ben);
      expect(await circleOf(w.ben)).toContain('ana');
    });

    it('changes nothing when it is asked for twice, not even a new invite made in between', async () => {
      await w.call(w.ana, 'delete', `/api/circle/${w.ben.id}`).expect(200);
      const invite = await w.call(w.ben, 'post', '/api/nfc/invites').send({}).expect(201);
      const [live] = await w.liveDuring([w.ben], async () => {
        await w.call(w.ana, 'delete', `/api/circle/${w.ben.id}`).expect(404);
        await w.call(w.ben, 'delete', `/api/circle/${w.ana.id}`).expect(404);
      });
      expect(live).toEqual([]);
      expect(w.count('connections')).toBe(3);
      await w.call(w.ana, 'post', `/api/nfc/invites/${invite.body.invite.code}/accept`).expect(200);
      expect(w.count('connections')).toBe(4);
    });

    it('reaches only the two people, live', async () => {
      const [ana, ben, cleo] = await w.liveDuring([w.ana, w.ben, w.cleo], () =>
        w.call(w.ana, 'delete', `/api/circle/${w.ben.id}`).expect(200)
      );
      expect(ana.map((e) => e.type)).toEqual(['circle.disconnected']);
      expect(ben).toEqual(ana);
      expect(Object.values(ana[0].payload).sort()).toEqual([w.ana.id, w.ben.id].sort());
      expect(cleo).toEqual([]);
    });
  });

  describe('open invites', () => {
    it('lists only your own that still work, newest first, with the same link as when it was made', async () => {
      w.srv.db.prepare('DELETE FROM nfc_invites').run();
      const made = await w.call(w.ana, 'post', '/api/nfc/invites').send({ label: 'Picnic' }).expect(201);
      const used = await w.invite(w.ana);
      const expired = await w.invite(w.ana);
      const second = await w.invite(w.ana);
      await w.invite(w.ben);
      const set = (code: string, sql: string) => w.srv.db.prepare(`UPDATE nfc_invites SET ${sql} WHERE code = ?`).run(code);
      set(made.body.invite.code, 'created_at = created_at - 5000, uses = 2');
      set(used, 'uses = max_uses');
      set(expired, 'expires_at = 1');

      const { invites } = (await w.call(w.ana, 'get', '/api/nfc/invites').expect(200)).body;

      expect(invites.map((i: { code: string }) => i.code)).toEqual([second, made.body.invite.code]);
      expect(invites[1]).toEqual({
        ...made.body.invite,
        url: expect.stringMatching(new RegExp(`^http://127\\.0\\.0\\.1:\\d+/connect/${made.body.invite.code}$`)),
        label: 'Picnic',
        uses: 2,
        maxUses: 25,
        waiting: 0,
        createdAt: expect.any(Number),
      });
      await w.call(null, 'get', '/api/nfc/invites').expect(401);
    });

    it('cancels one or all of your own, and nobody else can', async () => {
      w.srv.db.prepare('DELETE FROM nfc_invites').run();
      const [a, b, c] = [await w.invite(w.ana), await w.invite(w.ana), await w.invite(w.ana)];
      const bens = await w.invite(w.ben);

      const notMine = await w.call(w.ben, 'delete', `/api/nfc/invites/${a}`).expect(404);
      const missing = await w.call(w.ben, 'delete', '/api/nfc/invites/nope').expect(404);
      expect(notMine.body).toEqual(missing.body);
      await w.call(null, 'delete', `/api/nfc/invites/${a}`).expect(401);

      await w.call(w.ana, 'delete', `/api/nfc/invites/${a}`).expect(200, { ok: true });
      await w.call(null, 'get', `/api/nfc/invites/${a}`).expect(404);
      await w.call(w.dan, 'post', `/api/nfc/invites/${a}/accept`).expect(404);
      await w.call(null, 'get', `/api/nfc/invites/${b}`).expect(200);

      await w.call(w.ana, 'delete', '/api/nfc/invites').expect(200, { ok: true, cancelled: 2 });
      await w.call(null, 'get', `/api/nfc/invites/${c}`).expect(404);
      await w.call(null, 'get', `/api/nfc/invites/${bens}`).expect(200);
    });
  });

  describe('opening the invite sheet', () => {
    const open = (who: Person) => w.call(who, 'post', '/api/nfc/invites').send({ reuse: true });
    beforeEach(() => void w.srv.db.prepare('DELETE FROM nfc_invites').run());

    it('shows the same link again as long as nobody used it', async () => {
      const first = (await open(w.ana).expect(201)).body.invite;
      const again = (await open(w.ana).expect(200)).body.invite;
      const { url, ...rest } = first; // the test server has another port for every request
      expect(again).toMatchObject(rest);
      expect(new URL(again.url).pathname).toBe(new URL(url).pathname);
      expect((await open(w.ben).expect(201)).body.invite.code).not.toBe(first.code);

      await w.call(w.dan, 'post', `/api/nfc/invites/${first.code}/accept`).expect(200);
      expect((await open(w.ana).expect(201)).body.invite.code).not.toBe(first.code);
    });

    it('makes a new one when the last one was cancelled or is about to end', async () => {
      const first = (await open(w.ana).expect(201)).body.invite.code;
      await w.call(w.ana, 'delete', `/api/nfc/invites/${first}`).expect(200);
      const second = (await open(w.ana).expect(201)).body.invite.code;
      w.srv.db.prepare('UPDATE nfc_invites SET expires_at = ?').run(Date.now() + 3600_000);
      expect((await open(w.ana).expect(201)).body.invite.code).not.toBe(second);
    });

    it('makes a new one after a friend was removed, because an older one cannot bring them back', async () => {
      await open(w.ana).expect(201);
      await w.call(w.ben, 'delete', `/api/circle/${w.ana.id}`).expect(200);
      const { code } = (await open(w.ana).expect(201)).body.invite;
      await w.call(w.ben, 'post', `/api/nfc/invites/${code}/accept`).expect(200);
      expect(await circleOf(w.ana)).toContain('ben');
    });

    it('still makes another one when asked for one', async () => {
      const first = (await open(w.ana).expect(201)).body.invite.code;
      const other = await w.call(w.ana, 'post', '/api/nfc/invites').send({ label: 'Picnic' }).expect(201);
      expect(other.body.invite.code).not.toBe(first);
    });
  });

  describe('the activity list', () => {
    it('says what to open for every kind, newest first, with how many are unread', async () => {
      const postId = await w.post(w.ana, { type: 'discussion', text: 'Hello' });
      const comment = await w.comment(w.ben, postId, 'Hi');
      const mention = await w.comment(w.cleo, postId, 'Yes @ana');
      const reply = await w.post(w.ben, {
        type: 'video-reply',
        videoKey: await w.upload(w.ben, 'video'),
        replyingToPostId: postId,
      });
      await w.startPrompt();
      const promptId = await w.startPrompt();
      const answer = await w.answer(w.ana, promptId);
      w.closePrompt(promptId);
      const toAnswer = await w.replyToAnswer(w.cleo, answer.id);
      const eva = await w.join('eva', 'Eva New');
      await w.befriend(w.ana, eva);

      const { unread, notifications } = await w.activity(w.ana);

      expect(notifications.map((n) => [n.kind, n.url])).toEqual([
        ['nfc_connect', `/friend/${eva.id}`],
        ['comment_reply', `/prompt?answer=${answer.id}&reply=${toAnswer.id}`],
        ['daily_prompt', '/prompt'], // one: yesterday's prompt is over
        ['video_reply', `/post/${reply}`],
        ['mention', `/post/${postId}?comment=${mention}`],
        ['comment_reply', `/post/${postId}?comment=${comment}`],
      ]);
      expect(notifications[1]).toMatchObject({
        actorId: w.cleo.id,
        targetResponseId: answer.id,
        targetReplyId: toAnswer.id,
        readAt: null,
      });
      expect(notifications[5]).toMatchObject({ actorId: w.ben.id, targetPostId: postId, targetCommentId: comment });
      expect(unread).toBe(5); // answering the prompt counts as having seen it
    });

    it('never shows or counts an entry about somebody outside the circle, wherever it came from', async () => {
      const post = await w.post(w.ana, { type: 'discussion', text: 'Hi' });
      const add = w.srv.db.prepare(
        "INSERT INTO notifications (id, user_id, kind, actor_id, target_post_id, title, body, created_at) VALUES (?, ?, ?, ?, ?, 'bits', 'x', 1)"
      );
      add.run('ntf_stranger', w.ana.id, 'mention', w.dan.id, post);
      add.run('ntf_joined', w.ana.id, 'nfc_connect', w.dan.id, null);
      expect(await w.activity(w.ana)).toEqual({ unread: 0, notifications: [] });
      add.run('ntf_friend', w.ana.id, 'mention', w.ben.id, post);
      expect((await w.activity(w.ana)).unread).toBe(1);
    });

    it('counts exactly what the list can show, so that the number goes away when all of it was read', async () => {
      const post = await w.post(w.ana, { type: 'discussion', text: 'Hi' });
      const add = w.srv.db.prepare(
        "INSERT INTO notifications (id, user_id, kind, actor_id, target_post_id, title, body, created_at) VALUES (?, ?, 'mention', ?, ?, 'bits', 'x', ?)"
      );
      for (let i = 0; i < 45; i++) add.run(`ntf_${i}`, w.ana.id, w.ben.id, post, 100 + (i % 3)); // several at the same moment
      add.run('ntf_stranger', w.ana.id, w.dan.id, post, 200);

      const { unread, notifications } = await w.activity(w.ana);
      expect([unread, notifications.length]).toEqual([40, 40]);
      expect((await w.call(w.ana, 'get', '/api/live').expect(200)).body.unread).toBe(40);
      const ids = notifications.map((n) => n.id);
      await w.call(w.ana, 'post', '/api/notifications/read').send({ ids: ids.slice(1) }).expect(200, { unread: 1 });
      await w.call(w.ana, 'post', '/api/notifications/read').send({ ids }).expect(200, { unread: 0 });
    });

    it('reads an old entry the way the circle is today', async () => {
      await w.comment(w.cleo, await w.post(w.ana, { type: 'discussion', text: 'Hi' }), 'Ask @ben');
      const body = async () => (await w.activity(w.ana)).notifications[0].body;
      expect(await body()).toBe('Cleo Friend commented: "Ask @ben"');
      await w.call(w.ana, 'delete', `/api/circle/${w.ben.id}`).expect(200);
      expect(await body()).toBe('Cleo Friend commented: "Ask @someone"');
    });

    it('marks as read by entry, by post, or everything, only for yourself', async () => {
      const one = await w.post(w.ana, { type: 'discussion', text: 'One' });
      const two = await w.post(w.ana, { type: 'discussion', text: 'Two' });
      for (const post of [one, one, two, two]) await w.comment(w.ben, post, 'Hi');
      await w.comment(w.ana, await w.post(w.ben, { type: 'discussion', text: 'Three' }), 'Hi');
      const read = (who: typeof w.ana | null, body: unknown) =>
        w.call(who, 'post', '/api/notifications/read').send(body as object);
      const { unread, notifications } = await w.activity(w.ana);
      expect(unread).toBe(4);

      await read(w.ben, { ids: [notifications[0].id] }).expect(200, { unread: 1 });
      await read(w.ana, { ids: [notifications[0].id] }).expect(200, { unread: 3 });
      await read(w.ana, { postId: one }).expect(200, { unread: 1 });
      await read(w.ana, {}).expect(400);
      await read(null, { all: true }).expect(401);
      await read(w.ana, { all: true }).expect(200, { unread: 0 });
      expect((await w.activity(w.ana)).notifications.every((n) => n.readAt > 0)).toBe(true);
      expect((await w.activity(w.ben)).unread).toBe(1);
    });

    it('drops a prompt reply once the next prompt has cleared it away', async () => {
      const promptId = await w.startPrompt();
      const answer = await w.answer(w.ana, promptId);
      w.closePrompt(promptId);
      await w.replyToAnswer(w.ben, answer.id);
      expect((await w.activity(w.ana)).notifications.map((n) => n.kind)).toContain('comment_reply');
      await w.startPrompt();
      expect((await w.activity(w.ana)).notifications.map((n) => n.kind)).toEqual(['daily_prompt']);
    });

    it('brings the unread count along with the live news', async () => {
      const postId = await w.post(w.ana, { type: 'discussion', text: 'Hello' });
      await w.comment(w.ben, postId, 'Hi');
      expect((await w.call(w.ana, 'get', '/api/live').expect(200)).body.unread).toBe(1);
      expect((await w.call(w.ben, 'get', '/api/live').expect(200)).body.unread).toBe(0);
    });
  });

  it('does not make a comment or a prompt reply wait for the phone it is announced on', async () => {
    const postId = await w.post(w.ana, { type: 'discussion', text: 'Hello' });
    const promptId = await w.startPrompt();
    const answer = await w.answer(w.ana, promptId);
    w.closePrompt(promptId);
    const arrived = w.phones([w.ana, w.cleo], () => new Promise(() => {}));
    const top = await w.comment(w.cleo, postId, 'Hi');
    await w.comment(w.ben, postId, { type: 'text', text: 'Yes @ana', replyToCommentId: top });
    await w.replyToAnswer(w.ben, answer.id);
    expect(arrived.map((p) => p.to)).toEqual(['ana', 'ana', 'cleo', 'ana']);
    expect((await w.activity(w.ana)).unread).toBe(3);
  });

  it('tells the phone what each push is about and whose it is', async () => {
    const sent = w.phones([w.ana]);
    const postId = await w.post(w.ana, { type: 'discussion', text: 'Hello' });
    const comment = await w.comment(w.ben, postId, 'Hi');
    const promptId = await w.startPrompt();
    const answer = await w.answer(w.ana, promptId);
    w.closePrompt(promptId);
    const reply = await w.replyToAnswer(w.ben, answer.id);

    expect(sent.map((p) => p.url)).toEqual([
      `/post/${postId}?comment=${comment}`,
      '/prompt',
      `/prompt?answer=${answer.id}&reply=${reply.id}`,
    ]);
    expect(sent.every((p) => p.account === w.ana.id)).toBe(true);
  });
});
