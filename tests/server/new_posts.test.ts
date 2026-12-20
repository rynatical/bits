import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Person, Push, World } from './world.ts';

describe('A notification when a friend posts', () => {
  let w: World;
  beforeEach(async () => {
    w = await World.create();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    return w.close();
  });

  /** Sending goes on after the post was answered. */
  const settle = () => new Promise((done) => setTimeout(done, 30));
  const to = (pushes: Push[], who: Person) => pushes.filter((p) => p.to === who.handle).map((p) => p.body);
  const talk = (who: Person, text = 'Hello') => w.post(who, { type: 'discussion', text });
  const setFor = (who: Person | null, friendId: string, posts: unknown) =>
    w.call(who, 'put', `/api/notifications/prefs/friends/${friendId}`).send({ posts });

  describe('who gets it', () => {
    it('is the whole circle, for every kind of post, with nothing of what is in it', async () => {
      const arrived = w.phones([w.ana, w.ben, w.cleo, w.dan]);
      const voiceMemo = async () => ({ audioKey: await w.upload(w.ana, 'audio'), durationSec: 3 });
      const photo = await w.post(w.ana, { type: 'photo', mediaKey: await w.upload(w.ana, 'photo'), caption: 'Secret' });
      await w.post(w.ana, { type: 'video', videoKey: await w.upload(w.ana, 'video'), caption: 'Secret' });
      await w.post(w.ana, { type: 'discussion', voiceMemo: await voiceMemo() });
      await w.post(w.ana, { type: 'discussion', text: 'Secret', voiceMemo: await voiceMemo() });
      await talk(w.ana, 'Secret');
      await settle();

      expect(to(arrived, w.ben)).toEqual([
        'Ana Host shared a photo',
        'Ana Host shared a video',
        'Ana Host shared a voice message',
        'Ana Host shared a Talk',
        'Ana Host shared a Talk',
      ]);
      expect(to(arrived, w.cleo)).toEqual(to(arrived, w.ben));
      expect(to(arrived, w.ana)).toEqual([]);
      expect(to(arrived, w.dan)).toEqual([]); // a stranger to Ana
      expect(JSON.stringify(arrived)).not.toContain('Secret');
      expect(arrived[0]).toMatchObject({ title: 'bits', url: `/post/${photo}` });
      expect(arrived.every((p) => p.account === { ben: w.ben.id, cleo: w.cleo.id }[p.to])).toBe(true);
    });

    it('is nobody for a prompt answer, an edit, or the same send repeated', async () => {
      const arrived = w.phones([w.ben]);
      const body = { type: 'discussion', text: 'Hello', clientId: 'send-0001' };
      const id = await w.post(w.ana, body);
      await w.call(w.ana, 'post', '/api/posts').send(body).expect(200);
      await w.call(w.ana, 'patch', `/api/posts/${id}`).send({ text: 'Hello!' }).expect(200);
      await w.answer(w.ana, await w.startPrompt());
      await settle();
      expect(to(arrived, w.ben).filter((text) => text.startsWith('Ana'))).toEqual(['Ana Host shared a Talk']);
    });

    it('never gives anybody two for one post', async () => {
      const original = await talk(w.ben);
      const arrived = w.phones([w.ben, w.cleo]);
      const reply = async () =>
        w.post(w.ana, { type: 'video-reply', videoKey: await w.upload(w.ana, 'video'), replyingToPostId: original });
      await reply();
      await settle();
      expect(to(arrived, w.ben)).toEqual(['Ana Host sent a video reply to your bit']);
      expect(to(arrived, w.cleo)).toEqual(['Ana Host shared a video']);

      // Who switched those off does not get the other one instead
      await w.call(w.ben, 'patch', '/api/notifications/prefs').send({ videoReplies: false }).expect(200);
      await reply();
      await settle();
      expect(to(arrived, w.ben)).toEqual(['Ana Host sent a video reply to your bit']);
      expect(to(arrived, w.cleo)).toHaveLength(2);
    });

    it('replaces the last one of the same friend on the phone, and opens the newest', async () => {
      const arrived = w.phones([w.ben]);
      const first = await talk(w.ana);
      const second = await talk(w.ana);
      await talk(w.cleo);
      await settle();
      const [a, b, c] = arrived;
      expect([a.url, b.url]).toEqual([`/post/${first}`, `/post/${second}`]);
      expect(a.tag).toBe(b.tag);
      expect(c.tag).not.toBe(a.tag);
    });
  });

  describe('at the moment of sending', () => {
    /** Six friends of Ana: more than are sent to at once, so the last ones have to wait. */
    async function withSlowPhones() {
      const friends = [w.ben, w.cleo];
      for (const name of ['eva', 'finn', 'gus', 'hana']) {
        const person = await w.join(name, `${name} New`);
        await w.befriend(w.ana, person);
        friends.push(person);
      }
      let goOn = () => {};
      const held = new Promise<void>((done) => (goOn = done));
      const arrived = w.phones(friends, () => held);
      return { friends, arrived, goOn };
    }

    it('leaves out who is no friend any more, or just switched it off', async () => {
      const { friends, arrived, goOn } = await withSlowPhones();
      await talk(w.ana);
      await settle();
      const waiting = friends.filter((f) => to(arrived, f).length === 0);
      expect(waiting).toHaveLength(2);
      await w.call(w.ana, 'delete', `/api/circle/${waiting[0].id}`).expect(200);
      await setFor(waiting[1], w.ana.id, false).expect(200);
      goOn();
      await settle();
      expect(arrived).toHaveLength(4);
    });

    it('leaves the older of two posts out', async () => {
      const { arrived, goOn } = await withSlowPhones();
      const first = await talk(w.ana);
      const second = await talk(w.ana);
      await settle();
      expect(arrived.map((p) => p.url)).toEqual([...Array(4).fill(`/post/${first}`), ...Array(4).fill(`/post/${second}`)]);
      goOn();
      await settle();
      expect(arrived.slice(8).map((p) => p.url)).toEqual([`/post/${second}`, `/post/${second}`]);
    });

    it('still tells of a post when the newer one is a video reply to that person, who gets no "shared" for it', async () => {
      const { friends, arrived, goOn } = await withSlowPhones();
      const mine = new Map<string, string>();
      for (const friend of friends) mine.set(friend.id, await talk(friend));
      await settle();
      arrived.length = 0;
      await talk(w.ana);
      await settle();
      const [answered, other] = friends.filter((f) => to(arrived, f).length === 0);
      const video = { type: 'video-reply', videoKey: await w.upload(w.ana, 'video'), replyingToPostId: mine.get(answered.id) };
      await w.post(w.ana, video);
      goOn();
      await settle();
      expect(to(arrived, answered).sort()).toEqual(['Ana Host sent a video reply to your bit', 'Ana Host shared a Talk']);
      expect(to(arrived, other)).toEqual(['Ana Host shared a video']);
    });

    it('sends nothing more about a post that was deleted meanwhile', async () => {
      const { arrived, goOn } = await withSlowPhones();
      const id = await talk(w.ana);
      await settle();
      await w.call(w.ana, 'delete', `/api/posts/${id}`).expect(200);
      goOn();
      await settle();
      expect(arrived).toHaveLength(4);
    });

    it('never holds up or breaks the post', async () => {
      const original = await talk(w.ben);
      const arrived = w.phones([w.ben, w.cleo], (who) => (who === 'ben' ? new Promise(() => {}) : Promise.reject(new Error('gone'))));
      await talk(w.ana);
      // Also when the first one is the video reply to a friend whose phone does not answer
      await w.post(w.ana, {
        type: 'video-reply',
        videoKey: await w.upload(w.ana, 'video'),
        replyingToPostId: original,
      });
      await settle();
      expect(w.count('posts')).toBe(3);
      expect(to(arrived, w.cleo)).toEqual(['Ana Host shared a Talk', 'Ana Host shared a video']);
    });
  });

  describe('the switches', () => {
    it('turns one friend off on every phone, and leaves everything else of that friend on', async () => {
      const arrived = w.phones([w.ben, w.ben, w.cleo]);
      const off = await setFor(w.ben, w.ana.id, false).expect(200);
      expect(off.body).toEqual({ postsOffFor: [w.ana.id] });
      const seen = await w.call(w.ben, 'get', '/api/notifications/prefs').expect(200);
      expect(seen.body).toMatchObject({ prefs: { newPosts: true }, postsOffFor: [w.ana.id] });

      await talk(w.ana);
      await settle();
      expect(to(arrived, w.ben)).toEqual([]);
      expect(to(arrived, w.cleo)).toHaveLength(1);

      await talk(w.cleo);
      await w.comment(w.ana, await talk(w.ben), 'Hi');
      await settle();
      expect(to(arrived, w.ben).sort()).toEqual([
        'Ana Host commented: "Hi"',
        'Ana Host commented: "Hi"',
        'Cleo Friend shared a Talk',
        'Cleo Friend shared a Talk',
      ]);

      await setFor(w.ben, w.ana.id, false).expect(200, { postsOffFor: [w.ana.id] }); // twice is fine
      await setFor(w.ben, w.ana.id, true).expect(200, { postsOffFor: [] });
      await talk(w.ana);
      await settle();
      expect(to(arrived, w.ben).filter((text) => text === 'Ana Host shared a Talk')).toHaveLength(2);
    });

    it('turns all of them off, and comments still arrive', async () => {
      const arrived = w.phones([w.ben]);
      const res = await w.call(w.ben, 'patch', '/api/notifications/prefs').send({ newPosts: false }).expect(200);
      expect(res.body.prefs).toMatchObject({ newPosts: false, replies: true, mentions: true, dailyPrompt: true });
      await talk(w.ana);
      await w.comment(w.ana, await talk(w.ben), 'Hi');
      await settle();
      expect(to(arrived, w.ben)).toEqual(['Ana Host commented: "Hi"']);
    });

    it('stay private: nothing that anybody else receives changes', async () => {
      await talk(w.ana);
      const everything = async (who: Person) => {
        const answers: Record<string, string> = {};
        for (const url of [
          '/api/auth/me',
          '/api/circle',
          '/api/feed',
          '/api/notifications',
          '/api/notifications/prefs',
          '/api/live',
        ]) {
          answers[url] = (await w.call(who, 'get', url).expect(200)).text;
        }
        return answers;
      };
      const before = [await everything(w.ana), await everything(w.cleo)];
      const [live] = await w.liveDuring([w.ana], async () => {
        await setFor(w.ben, w.ana.id, false).expect(200);
        await w.call(w.ben, 'patch', '/api/notifications/prefs').send({ newPosts: false }).expect(200);
      });
      expect(live).toEqual([]);
      expect([await everything(w.ana), await everything(w.cleo)]).toEqual(before);
    });

    it('exist only for your own friends', async () => {
      const stranger = await setFor(w.ana, w.dan.id, false).expect(404);
      const missing = await setFor(w.ana, 'u_nope', false).expect(404);
      const self = await setFor(w.ana, w.ana.id, false).expect(404);
      expect(stranger.body).toEqual(missing.body);
      expect(self.body).toEqual(missing.body);
      await setFor(w.ana, w.ben.id, 'no').expect(400);
      await setFor(null, w.ben.id, false).expect(401);
      expect(w.count('muted_posters')).toBe(0);
    });

    it('are forgotten with the friendship and with the account', async () => {
      await setFor(w.ben, w.ana.id, false).expect(200);
      await setFor(w.ana, w.ben.id, false).expect(200);
      await setFor(w.ben, w.cleo.id, false).expect(200);
      await w.call(w.ana, 'delete', `/api/circle/${w.ben.id}`).expect(200);
      expect(w.count('muted_posters')).toBe(1);
      await w.befriend(w.ana, w.ben);
      expect((await w.call(w.ben, 'get', '/api/notifications/prefs')).body.postsOffFor).toEqual([w.cleo.id]);
      await w.call(w.cleo, 'post', '/api/account/delete').send({ password: 'Password123!' }).expect(200);
      expect(w.count('muted_posters')).toBe(0);
    });
  });

  it('stays out of the activity list and its count, and takes nothing away from the rest', async () => {
    w.phones([w.ben]);
    const id = await talk(w.ana);
    await settle();
    expect(await w.activity(w.ben)).toEqual({ unread: 0, notifications: [] });
    await w.comment(w.cleo, id, 'Hi @ben');
    const { unread, notifications } = await w.activity(w.ben);
    expect([unread, notifications.map((n) => n.kind)]).toEqual([1, ['mention']]);
  });
});
