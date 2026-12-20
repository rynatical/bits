import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PASSWORD, World } from './world.ts';

describe('Deleting and editing what you shared', () => {
  let w: World;
  beforeEach(async () => {
    w = await World.create();
  });
  afterEach(() => w.close());

  describe('posts', () => {
    it('removes a video post, its comments, their files and the notifications about them', async () => {
      const poster = await w.upload(w.ana, 'photo');
      const video = await w.upload(w.ana, 'video');
      const layer = await w.upload(w.ana, 'photo');
      const benVoice = await w.upload(w.ben, 'audio');
      const postId = await w.post(w.ana, {
        type: 'video',
        mediaKey: poster,
        videoKey: video,
        videoEdit: { secondLayerUrl: `/media/${layer}` },
      });
      await w.comment(w.ben, postId, { type: 'audio', audioKey: benVoice, audioDurationSec: 3 });
      await w.comment(w.cleo, postId, 'Lovely @ana');
      expect((await w.activity(w.ana)).notifications).toHaveLength(2);

      await w.call(w.ana, 'delete', `/api/posts/${postId}`).expect(200, { ok: true });

      for (const key of [poster, video, layer, benVoice]) expect(w.isGone(key)).toBe(true);
      expect(w.count('posts')).toBe(0);
      expect(w.count('comments')).toBe(0);
      expect(w.count('notifications')).toBe(0);
      expect((await w.activity(w.ana)).notifications).toEqual([]);
      expect(await w.feedIds(w.ben)).not.toContain(postId);
      await w.call(w.ben, 'get', `/api/posts/${postId}`).expect(404);
      await w.call(w.ana, 'get', `/media/${video}`).expect(404);
    });

    it('removes a Talk with its recording, and a photo', async () => {
      const voice = await w.upload(w.ana, 'audio');
      const photo = await w.upload(w.ana, 'photo');
      const talk = await w.post(w.ana, { type: 'discussion', voiceMemo: { audioKey: voice, durationSec: 4 } });
      const pic = await w.post(w.ana, { type: 'photo', mediaKey: photo });

      await w.call(w.ana, 'delete', `/api/posts/${talk}`).expect(200);
      expect(w.isGone(voice)).toBe(true);
      expect(w.onDisk(photo)).toBe(true);
      await w.call(w.ana, 'delete', `/api/posts/${pic}`).expect(200);
      expect(w.isGone(photo)).toBe(true);
    });

    it('keeps a file that another post, voice post, comment or prompt answer still uses', async () => {
      const photo = await w.upload(w.ana, 'photo');
      const voice = await w.upload(w.ana, 'audio');
      const first = await w.post(w.ana, { type: 'photo', mediaKey: photo });
      const layered = await w.post(w.ana, {
        type: 'video',
        videoKey: await w.upload(w.ana, 'video'),
        videoEdit: { secondLayerUrl: `/media/${photo}` },
      });
      const promptId = await w.startPrompt();
      const answer = await w
        .call(w.ana, 'post', `/api/prompt/${promptId}/responses`)
        .send({ mediaType: 'photo', mediaKey: photo })
        .expect(201);
      w.closePrompt(promptId);
      const talk = await w.post(w.ana, { type: 'discussion', voiceMemo: { audioKey: voice, durationSec: 4 } });
      const other = await w.post(w.ana, { type: 'discussion', text: 'Listen' });
      const voiceComment = await w.comment(w.ana, other, { type: 'audio', audioKey: voice, audioDurationSec: 4 });

      await w.call(w.ana, 'delete', `/api/posts/${first}`).expect(200);
      expect(w.onDisk(photo)).toBe(true);
      await w.call(w.ana, 'delete', `/api/posts/${layered}`).expect(200);
      expect(w.onDisk(photo)).toBe(true);
      await w.call(w.ben, 'get', `/media/${photo}`).expect(200);
      await w.call(w.ana, 'delete', `/api/prompt/responses/${answer.body.response.id}`).expect(200);
      expect(w.isGone(photo)).toBe(true);

      await w.call(w.ana, 'delete', `/api/posts/${talk}`).expect(200);
      expect(w.onDisk(voice)).toBe(true);
      await w.call(w.ana, 'delete', `/api/posts/${other}/comments/${voiceComment}`).expect(200);
      expect(w.isGone(voice)).toBe(true);
    });

    it("cannot be tricked into deleting someone else's file by writing its address in a post", async () => {
      const bens = await w.upload(w.ben, 'photo');
      await w.post(w.ben, { type: 'photo', mediaKey: bens });
      const mine = await w.post(w.ana, {
        type: 'video',
        videoKey: await w.upload(w.ana, 'video'),
        caption: `/media/${bens}`,
        videoEdit: { overlayText: `/media/${bens}`, secondLayerUrl: `/media/${bens}` },
      });

      await w.call(w.ana, 'delete', `/api/posts/${mine}`).expect(200);
      expect(w.onDisk(bens)).toBe(true);
      await w.call(w.cleo, 'get', `/media/${bens}`).expect(200);
    });

    it("never deletes someone else's file, even if a row names one in the place where its own would be", async () => {
      const bens = await w.upload(w.ben, 'photo'); // nothing of his uses it yet, so only its owner protects it
      const bensVoice = await w.upload(w.ben, 'audio');
      const photo = await w.post(w.ana, { type: 'photo', mediaKey: await w.upload(w.ana, 'photo') });
      const comment = await w.comment(w.ana, photo, { type: 'audio', audioKey: await w.upload(w.ana, 'audio'), audioDurationSec: 2 });
      w.srv.db.prepare('UPDATE posts SET media_key = ?, media_url = ? WHERE id = ?').run(bens, `/media/${bens}`, photo);
      w.srv.db.prepare('UPDATE comments SET audio_json = ? WHERE id = ?').run(JSON.stringify({ audioUrl: `/media/${bensVoice}` }), comment);
      await w.call(w.ana, 'delete', `/api/posts/${photo}/comments/${comment}`).expect(200);
      await w.call(w.ana, 'delete', `/api/posts/${photo}`).expect(200);
      expect([w.onDisk(bens), w.onDisk(bensVoice)]).toEqual([true, true]);
      await w.post(w.ben, { type: 'photo', mediaKey: bens });
    });

    it('is refused to friends, and a stranger cannot tell the post exists', async () => {
      const photo = await w.upload(w.cleo, 'photo');
      const postId = await w.post(w.cleo, { type: 'photo', mediaKey: photo });

      // Ana is a friend and the admin. That gives her no say over Cleo's post.
      await w.call(w.ana, 'delete', `/api/posts/${postId}`).expect(403);
      await w.call(null, 'delete', `/api/posts/${postId}`).expect(401);
      const stranger = await w.call(w.dan, 'delete', `/api/posts/${postId}`).expect(404);
      const missing = await w.call(w.dan, 'delete', '/api/posts/post_doesnotexist').expect(404);
      expect(stranger.body).toEqual(missing.body);
      expect(w.onDisk(photo)).toBe(true);
      expect(await w.feedIds(w.ana)).toContain(postId);
    });

    it('leaves a video reply in place and says that the original is gone', async () => {
      const original = await w.post(w.ana, { type: 'discussion', text: 'Who wants soup?' });
      const reply = await w.post(w.ben, {
        type: 'video-reply',
        videoKey: await w.upload(w.ben, 'video'),
        replyingToPostId: original,
      });
      await w.call(w.ana, 'delete', `/api/posts/${original}`).expect(200);

      const seen = async (who: typeof w.ana) =>
        (await w.call(who, 'get', `/api/posts/${reply}`).expect(200)).body.post.replyingTo;
      expect(await seen(w.cleo)).toEqual({
        postId: original,
        authorId: w.ana.id,
        authorName: 'Ana',
        originalInCircle: true,
        originalDeleted: true,
      });
      // Dan does not know Ana: he learns what he learned before, nothing.
      expect(await seen(w.dan)).toEqual({ originalInCircle: false });
    });

    it('says nothing new about a stranger who deletes the account', async () => {
      const dans = await w.post(w.dan, { type: 'discussion', text: 'Who wants soup?' });
      const reply = await w.post(w.ben, { type: 'video-reply', videoKey: await w.upload(w.ben, 'video'), replyingToPostId: dans });
      const seen = async (who: typeof w.ana) =>
        (await w.call(who, 'get', `/api/posts/${reply}`).expect(200)).body.post.replyingTo;
      expect(await seen(w.ana)).toEqual({ originalInCircle: false });
      await w.call(w.dan, 'post', '/api/account/delete').send({ password: PASSWORD }).expect(200);
      expect(await seen(w.ana)).toEqual({ originalInCircle: false });
      expect(await seen(w.ben)).toEqual({ originalInCircle: false });
    });

    it('tells only the circle, live', async () => {
      const postId = await w.post(w.ana, { type: 'discussion', text: 'Soon gone' });
      const [ben, dan] = await w.liveDuring([w.ben, w.dan], () =>
        w.call(w.ana, 'delete', `/api/posts/${postId}`).expect(200)
      );
      expect(ben).toEqual([{ type: 'post.deleted', payload: { postId, authorId: w.ana.id } }]);
      expect(dan).toEqual([]);
    });
  });

  describe('editing', () => {
    it('changes the words of a Talk and marks it as edited', async () => {
      const postId = await w.post(w.ana, { type: 'discussion', text: 'Dinner at 8' });
      expect((await w.call(w.ben, 'get', `/api/posts/${postId}`)).body.post).not.toHaveProperty('editedAt');

      const res = await w.call(w.ana, 'patch', `/api/posts/${postId}`).send({ text: ' Dinner at 7 ' }).expect(200);
      expect(res.body.post).toMatchObject({ id: postId, text: 'Dinner at 7', editedAt: expect.any(Number) });
      const seen = await w.call(w.ben, 'get', `/api/posts/${postId}`).expect(200);
      expect(seen.body.post).toMatchObject({ text: 'Dinner at 7', editedAt: res.body.post.editedAt });
    });

    it('changes or clears the caption of a photo', async () => {
      const postId = await w.post(w.ana, {
        type: 'photo',
        mediaKey: await w.upload(w.ana, 'photo'),
        caption: 'Teh view',
      });
      const fixed = await w.call(w.ana, 'patch', `/api/posts/${postId}`).send({ caption: 'The view' }).expect(200);
      expect(fixed.body.post.caption).toBe('The view');
      const cleared = await w.call(w.ana, 'patch', `/api/posts/${postId}`).send({ caption: '' }).expect(200);
      expect(cleared.body.post).not.toHaveProperty('caption');
      expect(cleared.body.post.mediaUrl).toBe(fixed.body.post.mediaUrl);
    });

    it('does not mark a post as edited when nothing changed', async () => {
      const postId = await w.post(w.ana, { type: 'discussion', text: 'Same' });
      const same = await w.call(w.ana, 'patch', `/api/posts/${postId}`).send({ text: 'Same' }).expect(200);
      expect(same.body.post).not.toHaveProperty('editedAt');
    });

    it('does not let a Talk end up empty, unless a recording is left', async () => {
      const words = await w.post(w.ana, { type: 'discussion', text: 'Only words' });
      await w.call(w.ana, 'patch', `/api/posts/${words}`).send({ text: '  ' }).expect(400);
      await w.call(w.ana, 'patch', `/api/posts/${words}`).send({}).expect(400);
      await w.call(w.ana, 'patch', `/api/posts/${words}`).send({ caption: 'Not for a Talk' }).expect(400);

      const both = await w.post(w.ana, {
        type: 'discussion',
        text: 'Words and voice',
        voiceMemo: { audioKey: await w.upload(w.ana, 'audio'), durationSec: 4 },
      });
      const res = await w.call(w.ana, 'patch', `/api/posts/${both}`).send({ text: '' }).expect(200);
      expect(res.body.post).not.toHaveProperty('text');
      expect(res.body.post.voiceMemo.durationSec).toBe(4);
    });

    it('is refused to friends, strangers and signed-out visitors', async () => {
      const postId = await w.post(w.cleo, { type: 'discussion', text: 'Mine' });
      await w.call(w.ana, 'patch', `/api/posts/${postId}`).send({ text: 'Hacked' }).expect(403);
      await w.call(null, 'patch', `/api/posts/${postId}`).send({ text: 'Hacked' }).expect(401);
      const stranger = await w.call(w.dan, 'patch', `/api/posts/${postId}`).send({ text: 'Hacked' }).expect(404);
      const missing = await w.call(w.dan, 'patch', '/api/posts/post_nope').send({ text: 'Hacked' }).expect(404);
      expect(stranger.body).toEqual(missing.body);
      expect((await w.call(w.ana, 'get', `/api/posts/${postId}`)).body.post.text).toBe('Mine');
    });

    it('tells only the circle, live', async () => {
      const postId = await w.post(w.ana, { type: 'discussion', text: 'One' });
      const [ben, dan] = await w.liveDuring([w.ben, w.dan], () =>
        w.call(w.ana, 'patch', `/api/posts/${postId}`).send({ text: 'Two' }).expect(200)
      );
      expect(ben).toEqual([{ type: 'post.updated', payload: { postId, authorId: w.ana.id } }]);
      expect(dan).toEqual([]);
    });
  });

  it('slows down somebody who deletes and edits without end', async () => {
    const id = await w.post(w.ana, { type: 'discussion', text: 'Hi' });
    const statuses = new Set<number>();
    for (let i = 0; i < 30; i++) {
      statuses.add((await w.call(w.ana, 'patch', `/api/posts/${id}`).send({ text: `Hi ${i}` })).status);
      statuses.add((await w.call(w.ana, 'delete', '/api/posts/post_none')).status);
    }
    expect([...statuses]).toEqual([200, 404]);
    for (const [method, url] of [
      ['patch', `/api/posts/${id}`],
      ['delete', `/api/posts/${id}`],
      ['delete', `/api/posts/${id}/comments/x`],
      ['delete', '/api/prompt/responses/x'],
      ['delete', '/api/prompt/replies/x'],
      ['put', '/api/notifications/prefs/friends/x'],
    ] as const) {
      const res = await w.call(w.ana, method, url).send({ text: 'x' });
      expect([url, res.status, res.headers['retry-after'] !== undefined]).toEqual([url, 429, true]);
    }
    expect((await w.call(w.ben, 'delete', '/api/posts/post_none')).status).toBe(404); // only herself
  });

  describe('comments', () => {
    it('lets the writer delete a comment, with its recording and its notification, and keeps the replies to it', async () => {
      const postId = await w.post(w.ana, { type: 'discussion', text: 'Hello' });
      const voice = await w.upload(w.ben, 'audio');
      const root = await w.comment(w.ben, postId, { type: 'audio', audioKey: voice, audioDurationSec: 3 });
      const reply = await w.comment(w.cleo, postId, { type: 'text', text: 'Ha!', replyToCommentId: root });

      const res = await w.call(w.ben, 'delete', `/api/posts/${postId}/comments/${root}`).expect(200);

      expect(res.body).toEqual({ ok: true, commentCount: 1 });
      expect(w.isGone(voice)).toBe(true);
      const left = await w.call(w.ana, 'get', `/api/posts/${postId}/comments`).expect(200);
      expect(left.body.comments.map((c: { id: string }) => c.id)).toEqual([reply]);
      const { notifications } = await w.activity(w.ana);
      expect(notifications.map((n) => n.targetCommentId)).toEqual([reply]);
      expect(w.count('notifications', 'target_comment_id = ?', root)).toBe(0); // gone, and not only left out of the list
    });

    it('is refused to the author of the post: a comment belongs to whoever wrote it', async () => {
      const postId = await w.post(w.ben, { type: 'discussion', text: 'Hello' });
      const voice = await w.upload(w.cleo, 'audio');
      const cleos = await w.comment(w.cleo, postId, { type: 'audio', audioKey: voice, audioDurationSec: 3 });
      const before = await w.activity(w.ben);

      const [live] = await w.liveDuring([w.cleo], async () => {
        const res = await w.call(w.ben, 'delete', `/api/posts/${postId}/comments/${cleos}`).expect(403);
        expect(res.body).toEqual({ error: 'Only the person who shared this can do that' });
      });

      expect(live).toEqual([]);
      expect(w.count('comments')).toBe(1);
      expect(w.isGone(voice)).toBe(false);
      expect(await w.activity(w.ben)).toEqual(before);
      // Deleting the whole post still takes its comments along
      await w.call(w.ben, 'delete', `/api/posts/${postId}`).expect(200);
      expect(w.count('comments')).toBe(0);
      expect(w.isGone(voice)).toBe(true);
    });

    it('is refused to the admin, under the post of a friend and under the own one', async () => {
      expect((await w.call(w.ana, 'get', '/api/auth/me').expect(200)).body.user.role).toBe('admin');
      for (const author of [w.ben, w.ana]) {
        const postId = await w.post(author, { type: 'discussion', text: 'Hello' });
        const cleos = await w.comment(w.cleo, postId, 'Hi');
        await w.call(w.ana, 'delete', `/api/posts/${postId}/comments/${cleos}`).expect(403);
      }
      expect(w.count('comments')).toBe(2);
    });

    it('looks like it does not exist once its writer left the circle of the post author', async () => {
      const postId = await w.post(w.ben, { type: 'discussion', text: 'Hello' });
      const cleos = await w.comment(w.cleo, postId, 'Hi');
      await w.call(w.ben, 'delete', `/api/circle/${w.cleo.id}`).expect(200);
      await w.call(w.ben, 'delete', `/api/posts/${postId}/comments/${cleos}`).expect(404, { error: 'Comment not found' });
      // The writer can still take it back, without learning how many comments there are by now
      await w.call(w.cleo, 'delete', `/api/posts/${postId}/comments/${cleos}`).expect(200, { ok: true, commentCount: 0 });
    });

    it('is refused to other friends, and a stranger cannot tell the comment exists', async () => {
      const postId = await w.post(w.ben, { type: 'discussion', text: 'Hello' });
      const cleos = await w.comment(w.cleo, postId, 'Hi');
      await w.call(w.ana, 'delete', `/api/posts/${postId}/comments/${cleos}`).expect(403);
      await w.call(null, 'delete', `/api/posts/${postId}/comments/${cleos}`).expect(401);
      const missing = await w.call(w.dan, 'delete', `/api/posts/${postId}/comments/cmt_nope`).expect(404);
      // Dan sees Ben's post but not the comment of Cleo, whom he does not know.
      const hidden = await w.call(w.dan, 'delete', `/api/posts/${postId}/comments/${cleos}`).expect(404);
      expect(hidden.body).toEqual(missing.body);

      const anas = await w.post(w.ana, { type: 'discussion', text: 'Private' });
      const onAnas = await w.comment(w.ben, anas, 'Hey');
      const outside = await w.call(w.dan, 'delete', `/api/posts/${anas}/comments/${onAnas}`).expect(404);
      expect(outside.body).toEqual(missing.body);
      // The comment has to belong to the post in the address
      await w.call(w.ben, 'delete', `/api/posts/${anas}/comments/${cleos}`).expect(404);
      expect(w.count('comments')).toBe(2);
    });

    it('tells the circle of the post, live, when a comment is added or deleted', async () => {
      const postId = await w.post(w.ana, { type: 'discussion', text: 'Hello' });
      let id = '';
      const [cleo, dan] = await w.liveDuring([w.cleo, w.dan], async () => {
        id = await w.comment(w.ben, postId, 'Hi');
        await w.call(w.ben, 'delete', `/api/posts/${postId}/comments/${id}`).expect(200);
      });
      const event = { type: 'post.comments', payload: { postId, authorId: w.ana.id } };
      expect(cleo).toEqual([event, event]);
      expect(dan).toEqual([]);
    });

    it('tells nobody live who does not know the writer, although they see the post: no number changes for them', async () => {
      const postId = await w.post(w.ben, { type: 'discussion', text: 'Hello' });
      let id = '';
      const added = await w.liveDuring([w.ben, w.ana, w.dan], async () => (id = await w.comment(w.cleo, postId, 'Hi')));
      const event = { type: 'post.comments', payload: { postId, authorId: w.ben.id } };
      expect(added).toEqual([[event], [event], []]);
      const remove = () => w.call(w.cleo, 'delete', `/api/posts/${postId}/comments/${id}`).expect(200);
      expect(await w.liveDuring([w.ben, w.ana, w.dan], remove)).toEqual([[event], [event], []]);
    });
  });

  describe('the Daily Prompt', () => {
    it('lets people delete their answer and answer again while the time runs, and never after', async () => {
      const promptId = await w.startPrompt();
      const first = await w.answer(w.ana, promptId);
      await w.answer(w.ben, promptId); // or he could not see hers yet
      const reply = await w.replyToAnswer(w.ben, first.id);
      expect((await w.activity(w.ana)).notifications.map((n) => n.kind)).toContain('comment_reply');

      await w.call(w.ana, 'delete', `/api/prompt/responses/${first.id}`).expect(200, { ok: true, canAnswerAgain: true });

      expect(w.isGone(first.mediaKey)).toBe(true);
      expect(w.isGone(reply.mediaKey)).toBe(true);
      expect(w.count('prompt_visual_replies')).toBe(0);
      expect((await w.activity(w.ana)).notifications.map((n) => n.kind)).not.toContain('comment_reply');
      const second = await w.answer(w.ana, promptId);

      w.closePrompt(promptId);
      await w
        .call(w.ana, 'delete', `/api/prompt/responses/${second.id}`)
        .expect(200, { ok: true, canAnswerAgain: false });
      await w
        .call(w.ana, 'post', `/api/prompt/${promptId}/responses`)
        .send({ mediaType: 'photo', mediaKey: await w.upload(w.ana, 'photo') })
        .expect(410);
    });

    it('lets people delete their own photo or video reply, with its notification', async () => {
      const promptId = await w.startPrompt();
      const answer = await w.answer(w.ana, promptId);
      w.closePrompt(promptId);
      const reply = await w.replyToAnswer(w.ben, answer.id);

      await w.call(w.ben, 'delete', `/api/prompt/replies/${reply.id}`).expect(200, { ok: true });

      expect(w.isGone(reply.mediaKey)).toBe(true);
      expect(w.onDisk(answer.mediaKey)).toBe(true);
      expect((await w.activity(w.ana)).notifications.map((n) => n.kind)).not.toContain('comment_reply');
    });

    it('is refused to friends, strangers and signed-out visitors', async () => {
      const promptId = await w.startPrompt();
      const answer = await w.answer(w.cleo, promptId);
      w.closePrompt(promptId);
      const reply = await w.replyToAnswer(w.ben, answer.id);
      for (const url of [`/api/prompt/responses/${answer.id}`, `/api/prompt/replies/${reply.id}`]) {
        await w.call(w.ana, 'delete', url).expect(403);
        await w.call(null, 'delete', url).expect(401);
        const stranger = await w.call(w.dan, 'delete', url).expect(404);
        const missing = await w.call(w.dan, 'delete', url.replace(/_.*/, '_nope')).expect(404);
        expect(stranger.body).toEqual(missing.body);
      }
      expect(w.onDisk(answer.mediaKey) && w.onDisk(reply.mediaKey)).toBe(true);
    });

    it('keeps a file of yesterday\'s replies that a post still shows when the next prompt starts', async () => {
      const promptId = await w.startPrompt();
      const answer = await w.answer(w.ana, promptId);
      w.closePrompt(promptId);
      const shared = await w.upload(w.ben, 'photo');
      await w.post(w.ben, { type: 'photo', mediaKey: shared });
      await w.call(w.ben, 'post', `/api/prompt/responses/${answer.id}/replies`)
        .send({ mediaType: 'photo', mediaKey: shared })
        .expect(201);
      const { mediaKey: onlyThere } = await w.replyToAnswer(w.cleo, answer.id);

      await w.startPrompt();

      expect(w.count('prompt_visual_replies')).toBe(0);
      expect(w.isGone(onlyThere)).toBe(true);
      expect(w.isGone(shared)).toBe(false);
    });

    it('tells only the circle, live, when answers and replies come and go', async () => {
      const promptId = await w.startPrompt();
      const [ben, dan] = await w.liveDuring([w.ben, w.dan], async () => {
        const answer = await w.answer(w.ana, promptId);
        w.closePrompt(promptId);
        const reply = await w.replyToAnswer(w.cleo, answer.id);
        await w.call(w.cleo, 'delete', `/api/prompt/replies/${reply.id}`).expect(200);
        await w.call(w.ana, 'delete', `/api/prompt/responses/${answer.id}`).expect(200);
      });
      const event = { type: 'prompt.answers', payload: { promptId, authorId: w.ana.id } };
      expect(ben).toEqual([event, event, event, event]);
      expect(dan).toEqual([]);
    });

    it('tells nobody live about a reply of somebody they do not know, although they see the answer', async () => {
      const promptId = await w.startPrompt();
      const answer = await w.answer(w.ben, promptId);
      w.closePrompt(promptId);
      let id = '';
      const added = await w.liveDuring([w.ben, w.ana, w.dan], async () => ({ id } = await w.replyToAnswer(w.cleo, answer.id)));
      const event = { type: 'prompt.answers', payload: { promptId, authorId: w.ben.id } };
      expect(added).toEqual([[event], [event], []]);
      const remove = () => w.call(w.cleo, 'delete', `/api/prompt/replies/${id}`).expect(200);
      expect(await w.liveDuring([w.ben, w.ana, w.dan], remove)).toEqual([[event], [event], []]);
    });
  });

  describe('sending the same thing twice', () => {
    it('keeps one post, comment or prompt reply when the app repeats a send it got no answer to', async () => {
      const mediaKey = await w.upload(w.ana, 'photo');
      const body = { type: 'photo', mediaKey, clientId: 'send-00000001' };
      const first = await w.call(w.ana, 'post', '/api/posts').send(body).expect(201);
      const again = await w.call(w.ana, 'post', '/api/posts').send(body).expect(200);
      expect(again.body.post.id).toBe(first.body.post.id);
      expect(w.count('posts')).toBe(1);

      const commentUrl = `/api/posts/${first.body.post.id}/comments`;
      const comment = { type: 'text', text: 'Hi', clientId: 'send-00000002' };
      const c1 = await w.call(w.ben, 'post', commentUrl).send(comment).expect(201);
      const c2 = await w.call(w.ben, 'post', commentUrl).send(comment).expect(200);
      expect(c2.body.comment).toMatchObject({ id: c1.body.comment.id, text: 'Hi', authorId: w.ben.id });
      expect((await w.activity(w.ana)).notifications).toHaveLength(1);

      const promptId = await w.startPrompt();
      const answer = await w.answer(w.ana, promptId);
      w.closePrompt(promptId);
      const replyUrl = `/api/prompt/responses/${answer.id}/replies`;
      const reply = { mediaType: 'photo', mediaKey: await w.upload(w.ben, 'photo'), clientId: 'send-00000003' };
      const r1 = await w.call(w.ben, 'post', replyUrl).send(reply).expect(201);
      const r2 = await w.call(w.ben, 'post', replyUrl).send(reply).expect(200);
      expect(r2.body.reply).toMatchObject({ id: r1.body.reply.id, mediaUrl: r1.body.reply.mediaUrl });
      expect(w.count('prompt_visual_replies')).toBe(1);
    });

    it('does not take a send to another place for a repeated one', async () => {
      const clientId = 'send-00000001';
      const [one, two] = [await w.post(w.ana, { type: 'photo', mediaKey: await w.upload(w.ana, 'photo') }), await w.post(w.cleo, { type: 'discussion', text: 'Hi' })];
      const comment = (postId: string, text: string) =>
        w.call(w.ben, 'post', `/api/posts/${postId}/comments`).send({ type: 'text', text, clientId });
      const first = await comment(one, 'Under the first').expect(201);
      expect((await comment(two, 'Under the second').expect(201)).body.comment.text).toBe('Under the second');
      expect((await comment(one, 'Under the first').expect(200)).body.comment.id).toBe(first.body.comment.id);

      const promptId = await w.startPrompt();
      const answers = [await w.answer(w.ana, promptId), await w.answer(w.cleo, promptId)];
      w.closePrompt(promptId);
      const reply = { mediaType: 'photo', mediaKey: await w.upload(w.ben, 'photo'), clientId };
      const ids = [];
      for (const answer of answers) {
        ids.push((await w.call(w.ben, 'post', `/api/prompt/responses/${answer.id}/replies`).send(reply).expect(201)).body.reply.id);
      }
      expect(w.count('prompt_visual_replies')).toBe(2);
      const again = await w.call(w.ben, 'post', `/api/prompt/responses/${answers[1].id}/replies`).send(reply).expect(200);
      expect(again.body.reply.id).toBe(ids[1]);
    });

    it('does not mix up two people, and sends again after the first one was deleted', async () => {
      const body = { type: 'discussion', text: 'Hi', clientId: 'send-00000001' };
      const anas = await w.post(w.ana, body);
      const bens = await w.post(w.ben, body);
      expect(bens).not.toBe(anas);

      await w.call(w.ana, 'delete', `/api/posts/${anas}`).expect(200);
      const after = await w.call(w.ana, 'post', '/api/posts').send(body).expect(201);
      expect(after.body.post.id).not.toBe(anas);
    });
  });
});
