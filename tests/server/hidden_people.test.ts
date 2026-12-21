import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jpeg } from './helpers.ts';
import { holdNext, PASSWORD, Person, World } from './world.ts';

/** Ways to write @quillon that people use, or that somebody might try. */
const SPELLINGS: Array<[name: string, text: string]> = [
  ['plain', 'Dinner with @quillon tonight'],
  ['another case', 'Dinner with @QuillOn tonight'],
  ['in brackets', 'All of us (@quillon)'],
  ['two handles in a row', '@ben/@quillon'],
  ['the same one twice', '@quillon,@quillon'],
  ['two @', '@@quillon'],
  ['a sign right before it', 'hey:@quillon'],
  ['an underscore right before it', 'hey_@quillon'],
  ['an underscore after it', '@quillon_'],
  ['two underscores after it', '@quillon__ hi'],
  ['a full-width @', '\uff20quillon'],
  ['a small @', '\ufe6bquillon'],
  ['full-width letters', '@\uff51\uff55\uff49\uff4c\uff4c\uff4f\uff4e'],
  ['a zero-width space inside', '@qui\u200bllon'],
  ['a word joiner after the @', '@\u2060quillon'],
  ['a soft hyphen inside', '@quil\u00adlon'],
  ['a direction mark inside', '@\u202equillon'],
  ['a Hangul filler inside', '@quil\u3164lon'],
  ['a control character inside', '@quil\u0001lon'],
  ['an accent on a letter', '@qu\u00edllon'],
  ['encoded', 'Dinner with %40quillon'],
  ['with a dot and a word behind it', 'Dinner with @quillon.Tonight?'],
  ['right behind a link', 'https://bits.example/photos,@quillon'],
];

/** What is left of a text for somebody who looks for a name in it: plain small letters. */
const plain = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '')
    .toLowerCase();

function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, inner]) => [key, ...stringsIn(inner)]);
}

describe('People outside your circle', () => {
  let w: World;
  /** Known to Ben only. To Ana (the admin), Cleo, Dan and everybody else he does not exist. */
  let quill: Person;
  beforeEach(async () => {
    w = await World.create();
    quill = await w.join('quillon', 'Quillon Hidden');
    await w.befriend(w.ben, quill);
    w.srv.db.prepare('DELETE FROM notifications').run();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    return w.close();
  });

  /** The places in this answer that give Quillon away. */
  const traces = (answer: unknown) =>
    stringsIn(answer).filter((text) => plain(text).includes('quillon') || text.includes(quill.id));

  const textOf = async (who: Person, postId: string): Promise<string> =>
    (await w.call(who, 'get', `/api/posts/${postId}`).expect(200)).body.post.text;

  describe('a handle in what others write', () => {
    it.each(SPELLINGS)('is hidden with %s, and stays for those who know the person', async (_name, text) => {
      const id = await w.post(w.ben, { type: 'discussion', text });
      expect(plain(await textOf(w.cleo, id))).not.toContain('quillon');
      expect(await textOf(w.cleo, id)).toContain('@someone');
      expect(await textOf(w.ben, id)).toBe(text);
      expect(await textOf(quill, id)).toBe(text);
    });

    it('is the only thing that changes', async () => {
      const id = await w.post(w.ben, {
        type: 'discussion',
        text: 'Hi @ana, @quillon_ and @ben+@quillon! See https://bits.example/@quillon/photos',
      });
      expect(await textOf(w.cleo, id)).toBe(
        'Hi @ana, @someone and @ben+@someone! See https://bits.example/@quillon/photos'
      );
    });

    it.each([
      'Meet @ 5, 3 @ 2 euros, or @home',
      'me@example.com, first.last+tag@mail.example.org',
      'jane@quillon-mail.example and jane@quillons.example',
      '@ana_ and @nobody_here and \uff20ana',
      'x@y',
      'still home at 5pm@quillon, see git@quillon:photos.git, @ben@quillon', // the host of a place, not a person
      '50% @100%',
      '\ud83d\ude00 @ \ud83d\ude00',
    ])('leaves ordinary text alone: %s', async (text) => {
      const id = await w.post(w.ben, { type: 'discussion', text });
      expect(await textOf(w.cleo, id)).toBe(text);
    });

    it('leaves the address of a mail provider alone, even when somebody has that handle here', async () => {
      const me = await w.join('me', 'Somebody Else');
      await w.befriend(w.ben, me);
      const id = await w.post(w.ben, { type: 'discussion', text: 'jane@me.com, jane@mexico.example, @me' });
      expect(await textOf(w.cleo, id)).toBe('jane@me.com, jane@mexico.example, @someone');
    });

    it('goes by the longest handle: a friend whose handle starts like a hidden one keeps it', async () => {
      const longer = await w.join('quillon_b', 'Quillon B');
      await w.befriend(w.ben, longer);
      await w.befriend(w.cleo, longer);
      const id = await w.post(w.ben, { type: 'discussion', text: '@quillon_b, not @quillon' });
      expect(await textOf(w.cleo, id)).toBe('@quillon_b, not @someone');
    });
  });

  describe('a handle that lies on the cut of a text that is shortened', () => {
    const newest = async (who: Person): Promise<string> => (await w.activity(who)).notifications[0].body;
    const quoteFor = async (author: Person, text: string) => {
      await w.comment(w.ben, await w.post(author, { type: 'discussion', text: 'Hi' }), text);
      return newest(author);
    };
    /** Every place where a text is cut: how much of it stays, and what Cleo (or a visitor) gets to read. */
    const cuts: Record<string, [most: number, read: (text: string) => Promise<string>]> = {
      'the quote in a notification': [60, async (text) => (await quoteFor(w.cleo, text)).slice('Ben Friend commented: "'.length, -1)],
      'the quote above a video reply': [
        62,
        async (text) => {
          const replyingToPostId = await w.post(w.ben, { type: 'discussion', text });
          const id = await w.post(w.ana, { type: 'video-reply', videoKey: await w.upload(w.ana, 'video'), replyingToPostId });
          return (await w.call(w.cleo, 'get', `/api/posts/${id}`).expect(200)).body.post.replyingTo.snippet;
        },
      ],
      'the title of a GIF': [
        80,
        async (title) => {
          const id = await w.post(w.ben, { type: 'discussion', text: 'Hi' });
          const mp4Url = 'https://media.giphy.com/media/abc123/giphy.mp4';
          await w.comment(w.ben, id, { type: 'gif', gif: { provider: 'giphy', id: 'abc123', mp4Url, title } });
          return (await w.call(w.cleo, 'get', `/api/posts/${id}/comments`).expect(200)).body.comments[0].gif.title;
        },
      ],
      'the label of an invite': [
        60,
        async (label) => (await w.call(null, 'get', `/api/nfc/invites/${await w.invite(w.ben, label)}`).expect(200)).body.label,
      ],
      'a name on the waitlist': [
        60,
        async (displayName) => {
          const appleIdEmail = 'someone@example.com';
          await w.call(null, 'post', '/api/waitlist').send({ appleIdEmail, displayName, inviteCode: await w.invite(w.ana) }).expect(201);
          return (await w.call(w.ana, 'get', '/api/admin/waitlist').expect(200)).body.entries[0].displayName;
        },
      ],
    };

    it.each(Object.keys(cuts))('is hidden or left out as a whole, never half of it: %s', async (where) => {
      const [most, read] = cuts[where];
      const seen: string[] = [];
      for (let before = most - 11; before <= most; before++) {
        const text = await read(`${'x'.repeat(before - 1)} @quillon tonight`);
        expect(text.length).toBeLessThanOrEqual(most);
        seen.push(text.replace(/^x+/, ''));
      }
      expect(seen).toEqual([...seen.filter((text) => /^ @someone/.test(text)), ...seen.filter((text) => text === '\u2026')]);
      expect(new Set(seen).size).toBeGreaterThan(1); // the cut was before, in and behind the handle
    });

    it('is hidden first and cut then, so that the cut is where this reader sees it', async () => {
      // As it was typed the handle ends behind the cut, as "@someone" before it
      const text = (most: number) => `${'x'.repeat(most - 12)} @quil\u200blon_____ tonight`;
      for (const where of ['the quote in a notification', 'the quote above a video reply']) {
        const [most, read] = cuts[where];
        expect(await read(text(most))).toBe(`${'x'.repeat(most - 12)} @someone t\u2026`);
      }
    });

    it('is whole for somebody who knows the person, and goes when they do not any more', async () => {
      const read = async (who: Person) => (await w.activity(who)).notifications.map((n) => n.body.replace(/x+/, ''));
      for (let before = 48; before <= 60; before++) await quoteFor(w.ana, `${'x'.repeat(before - 1)} @cleo tonight`);
      const known = await read(w.ana);
      expect(known).toContain('Ben Friend commented: " @cleo\u2026"');
      expect(known.filter((body) => !/: "(\u2026| @cleo( t\w*)?\u2026)"$/.test(body))).toEqual([]);

      await w.call(w.ana, 'delete', `/api/circle/${w.cleo.id}`).expect(200);
      expect((await read(w.ana)).filter((body) => /@(?!someone)/.test(body))).toEqual([]);

      await w.call(w.cleo, 'post', '/api/account/delete').send({ password: PASSWORD }).expect(200);
      const kept = w.srv.db.prepare('SELECT body FROM notifications').all() as { body: string }[];
      expect(kept.filter(({ body }) => /@c/.test(body))).toEqual([]);
    });
  });

  it('never appear in any answer, live event or push, whoever asks and whatever was written about them', async () => {
    const asked = new Set<string>();
    const found: string[] = [];
    /** What belongs to him, and the files of it: nobody else may even learn that it exists. */
    const his: string[] = [];
    const outsiders: Array<[string, Person | null]> = [
      ['the admin', w.ana],
      ['a member', w.cleo],
      ['a visitor', null],
    ];
    const ask = async (
      [name, who]: [string, Person | null],
      route: string,
      fill: Record<string, string> = {},
      body?: object | Buffer,
      query = ''
    ) => {
      asked.add(route);
      const [method, path] = route.split(' ');
      const url = path.replace(/:(\w+)/g, (_, key: string) => fill[key]) + query;
      const req = w.call(who, method.toLowerCase() as 'get', url);
      if (Buffer.isBuffer(body)) req.set('Content-Type', 'image/jpeg');
      const res = await (body ? req.send(body) : req);
      const isJson = String(res.headers['content-type']).includes('json');
      const answer = isJson ? res.body : [Buffer.isBuffer(res.body) ? res.body.toString('latin1') : res.text ?? ''];
      for (const leak of [...traces(answer), ...stringsIn(answer).filter((text) => his.some((id) => text.includes(id)))]) found.push(`${name}: ${route}${query}: ${leak}`);
      return res;
    };

    // Quillon's own things, which nobody but Ben may hear of
    const promptId = await w.startPrompt();
    const pushes = w.phones([w.ana, w.cleo, w.dan]);
    const live = w.srv.bus.since();
    const since = `${live.bootId}:${live.seq}`;
    const photo = await w.upload(quill, 'photo');
    const quillsPost = await w.post(quill, { type: 'photo', mediaKey: photo, caption: 'Quillon Hidden here', clientId: 'quills-send-1' });
    const quillsAnswer = await w.answer(quill, promptId);
    const bensAnswer = await w.answer(w.ben, promptId);
    const quillsReply = await w.replyToAnswer(quill, bensAnswer.id);
    const quillsInvite = await w.invite(quill, 'From @quillon');
    const setPicture = async (who: Person, note: string): Promise<string> =>
      (await w.call(who, 'put', '/api/profile/avatar').set('Content-Type', 'image/jpeg').send(jpeg({ note })).expect(200)).body
        .user.avatarUrl;
    const quillsFace = (await setPicture(quill, 'the face of Quillon')).replace('/media/', '');
    expect((await w.call(w.ben, 'get', '/api/circle').expect(200)).text).toContain(quillsFace); // his friend does see it
    await setPicture(w.ben, 'Ben');
    his.push(quillsFace, photo, quillsPost, quillsAnswer.id, quillsAnswer.mediaKey, quillsReply.id, quillsReply.mediaKey, quillsInvite);

    // Ben writes about him in every field there is, and goes by a name with his handle in it
    await w
      .call(w.ben, 'patch', '/api/profile')
      .send({ displayName: 'Ben @quillon', bio: SPELLINGS.slice(0, 6).map(([, t]) => t).join(' '), currentVibe: 'with @quillon_' })
      .expect(200);
    const allSpellings = SPELLINGS.map(([, text]) => text).join(' | ');
    const talk = await w.post(w.ben, { type: 'discussion', text: allSpellings });
    const video = await w.post(w.ben, {
      type: 'video',
      videoKey: await w.upload(w.ben, 'video'),
      caption: SPELLINGS.slice(6, 14).map(([, t]) => t).join(' '),
      videoEdit: { overlayText: 'hi @quillon, hey(@quillon \uff20quillon' },
    });
    const heard = await w.post(w.ben, { type: 'discussion', voiceMemo: { audioKey: await w.upload(w.ben, 'audio'), durationSec: 3 } });
    w.srv.db
      .prepare("UPDATE posts SET voice_memo_json = json_set(voice_memo_json, '$.caption', 'at home with @quillon') WHERE id = ?")
      .run(heard);
    const toQuill = await w.post(w.ben, { type: 'video-reply', videoKey: await w.upload(w.ben, 'video'), replyingToPostId: quillsPost });
    const toBen = await w.post(w.cleo, { type: 'video-reply', videoKey: await w.upload(w.cleo, 'video'), replyingToPostId: talk, clientId: 'cleos-send-1' });
    const quillsComment = await w.comment(quill, talk, 'Quillon Hidden was here');
    his.push(quillsComment);
    const bensComment = await w.comment(w.ben, talk, { type: 'text', text: allSpellings.slice(0, 600), replyToCommentId: quillsComment });
    await w.comment(w.ben, talk, {
      type: 'gif',
      gif: { provider: 'giphy', id: 'abc123', mp4Url: 'https://media.giphy.com/media/abc123/giphy.mp4', title: 'For @quillon' },
    });
    const cleosComment = await w.comment(w.cleo, toBen, 'Mine');
    await w.comment(w.ben, toBen, { type: 'text', text: 'Yes hey-@quillon and @cleo', replyToCommentId: cleosComment });
    await w.comment(w.ben, toBen, { type: 'text', text: 'To be read by Cleo: ﹫quillon', replyToCommentId: cleosComment });
    const invite = await w.invite(w.ben, 'Party with @quillon');
    const eva = await w.join('eva', 'Eva New');
    await w.call(eva, 'post', `/api/nfc/invites/${invite}/accept`).expect(200);
    const waitlist = await w
      .call(null, 'post', '/api/waitlist')
      .send({ appleIdEmail: 'someone@example.com', displayName: 'Friend of @quillon', inviteCode: invite })
      .expect(201);
    await w.call(null, 'post', '/api/waitlist').send({ appleIdEmail: 'two@example.com', inviteCode: quillsInvite }).expect(201);
    const waitlistId = waitlist.body.waitlistId as string;

    const friendOfBen: [string, Person] = ['a friend of Ben', eva];
    const askAboutThePrompt = async (person: [string, Person | null]) => {
      const { body } = await ask(person, 'GET /api/prompt/today');
      for (const { mediaKey } of [quillsAnswer, quillsReply, bensAnswer]) await ask(person, 'GET /media/:mediaKey', { mediaKey });
      for (const responseId of [quillsAnswer.id, bensAnswer.id]) {
        await ask(person, 'POST /api/prompt/responses/:responseId/replies', { responseId }, { mediaType: 'photo' });
        await ask(person, 'DELETE /api/prompt/responses/:responseId', { responseId });
      }
      await ask(person, 'DELETE /api/prompt/replies/:replyId', { replyId: quillsReply.id });
      await ask(person, 'POST /api/prompt/:promptId/responses', { promptId }, { mediaType: 'photo', mediaKey: photo });
      await ask(person, 'GET /api/notifications');
      await ask(person, 'GET /api/notifications', {}, undefined, '?timeline=1');
      await ask(person, 'GET /api/live', {}, undefined, `?since=${since}`);
      return body.prompt;
    };

    for (const person of [...outsiders, friendOfBen]) {
      const [, who] = person;
      await ask(person, 'GET /healthz');
      await ask(person, 'GET /sw.js');
      await ask(person, 'GET /manifest.webmanifest');
      await ask(person, 'GET /api/auth/me');
      await ask(person, 'GET /api/auth/sessions');
      await ask(person, 'GET /api/circle');
      await ask(person, 'GET /api/feed', {}, undefined, '?limit=30');
      for (const author of [w.ben, quill, ...(who ? [who] : [])]) {
        await ask(person, 'GET /api/feed', {}, undefined, `?author=${author.id}`);
      }
      for (const id of [talk, video, heard, toQuill, toBen, quillsPost]) {
        await ask(person, 'GET /api/posts/:id', { id });
        for (const clientId of ['quills-send-1', 'cleos-send-1']) await ask(person, 'GET /api/posts/sent/:clientId', { clientId });
        await ask(person, 'GET /api/posts/:id/comments', { id });
        await ask(person, 'PATCH /api/posts/:id', { id }, { text: 'x', caption: 'x' });
        await ask(person, 'DELETE /api/posts/:id', { id: id === toBen ? talk : id });
        await ask(person, 'POST /api/posts/:id/comments', { id }, { type: 'text', text: 'Hm', replyToCommentId: quillsComment });
        await ask(person, 'DELETE /api/posts/:id/comments/:commentId', { id, commentId: quillsComment });
        await ask(person, 'DELETE /api/posts/:id/comments/:commentId', { id, commentId: bensComment });
      }
      await ask(person, 'POST /api/posts', {}, { type: 'video-reply', replyingToPostId: quillsPost });
      await ask(person, 'POST /api/posts', {}, { type: 'photo', mediaKey: photo });
      await ask(person, 'GET /media/:mediaKey', { mediaKey: photo });
      await ask(person, 'GET /media/:mediaKey', { mediaKey: quillsFace });
      await ask(person, 'PUT /api/profile/avatar', {}, jpeg({ note: 'me' }));
      await ask(person, 'GET /api/profile/avatar');
      await ask(person, 'DELETE /api/profile/avatar');
      await ask(person, 'GET /api/nfc/invites/:code/avatar', { code: invite });
      await ask(person, 'GET /api/gifs');
      await ask(person, 'POST /api/gifs', {}, { sourcePostId: quillsPost, mediaKey: photo, title: 'Clip' });
      await ask(person, 'POST /api/gifs/save', {}, { postId: quillsPost, commentId: quillsComment });
      await ask(person, 'DELETE /api/gifs/:id', { id: 'gif_0000000000000000' });
      await ask(person, 'POST /api/media/upload', {}, { kind: 'photo', mimeType: 'image/png', dataBase64: 'AAAA' });
      if (who) expect(await askAboutThePrompt(person)).toMatchObject({ locked: true, answeredBy: [w.ben.id], responses: [] });
      else await askAboutThePrompt(person);
      await ask(person, 'GET /api/notifications/prefs');
      await ask(person, 'PATCH /api/notifications/prefs', {}, { replies: true });
      await ask(person, 'PUT /api/notifications/prefs/friends/:friendId', { friendId: w.dan.id }, { posts: false });
      await ask(person, 'POST /api/notifications/read', {}, { ids: ['x'] });
      await ask(person, 'GET /api/push/key');
      await ask(person, 'GET /api/push/devices', {}, undefined, '?here=0123456789abcdef');
      await ask(person, 'POST /api/push/subscribe', {}, {});
      await ask(person, 'POST /api/push/unsubscribe', {}, {});
      await ask(person, 'POST /api/push/test', {}, {});
      await ask(person, 'GET /api/nfc/invites');
      await ask(person, 'POST /api/nfc/invites', {}, { reuse: true });
      await ask(person, 'GET /api/nfc/invites/:code', { code: invite });
      await ask(person, 'DELETE /api/nfc/invites/:code', { code: invite });
      await ask(person, 'POST /api/nfc/invites/:code/accept', { code: invite });
      await ask(person, 'DELETE /api/nfc/invites');
      await ask(person, 'PATCH /api/profile', {}, { bio: 'Me' });
      await ask(person, 'POST /api/auth/password', {}, { currentPassword: 'no', newPassword: 'long enough' });
      await ask(person, 'POST /api/auth/recovery-code', {}, { password: 'no' });
      await ask(person, 'POST /api/auth/recovery-code/saved', {}, { recoveryCode: 'no' });
      await ask(person, 'DELETE /api/auth/sessions/:id', { id: '0123456789abcdef' });
      await ask(person, 'DELETE /api/auth/sessions');
      await ask(person, 'POST /api/waitlist', {}, { appleIdEmail: `${crypto.randomUUID()}@example.com`, inviteCode: invite });
      await ask([person[0], who && { ...who }], 'POST /api/auth/login', {}, { handle: 'cleo', password: PASSWORD });
      await ask(person, 'POST /api/auth/recover', {}, { handle: 'cleo', recoveryCode: 'x', newPassword: 'long enough' });
      await ask(person, 'GET /api/admin/status');
      await ask(person, 'GET /api/updates/status');
      await ask(person, 'POST /api/updates/check');
      await ask(person, 'POST /api/updates/apply', {}, { dryRun: true });
      await ask(person, 'POST /api/updates/deploy');
      await ask(person, 'GET /api/pqc/public-key');
      await ask(person, 'POST /api/pqc/handshake', {}, {});
      await ask(person, 'POST /api/pqc/echo', {}, {});
      await ask(person, 'PATCH /api/admin/waitlist/:id', { id: waitlistId }, { status: 'invited' });
      await ask(person, 'DELETE /api/circle/:friendId', { friendId: quill.id });
      await ask(person, 'POST /api/account/delete', {}, { password: 'no' });
    }

    // The same once the answers are no longer held back: first for whoever has answered, then for everybody
    await w.answer(w.cleo, promptId);
    const open = { locked: false, responses: expect.arrayContaining([expect.objectContaining({ id: bensAnswer.id, visualReplies: [] })]) };
    expect(await askAboutThePrompt(outsiders[1])).toMatchObject({ ...open, answeredBy: [w.ben.id, w.cleo.id] });
    w.closePrompt(promptId);
    expect(await askAboutThePrompt(outsiders[0])).toMatchObject({ ...open, answeredBy: [w.ben.id, w.cleo.id] });
    expect(await askAboutThePrompt(friendOfBen)).toMatchObject({ ...open, answeredBy: [w.ben.id] });

    // Whoever joins through the invite, or with what the waitlist gave them, learns Ben's name and nothing else
    const visitor = outsiders[2];
    await ask(visitor, 'POST /api/auth/register', {}, { handle: 'finn', displayName: 'Finn', password: PASSWORD, inviteCode: invite });
    const waited = await ask(visitor, 'POST /api/auth/register', {}, {
      handle: 'gus',
      displayName: 'Gus',
      password: PASSWORD,
      waitlistClaimToken: waitlist.body.claimToken,
    });
    expect(waited.body.connectedWith.handle).toBe('ben');

    // The list of who waits for an invitation names who invited them, whoever that is: the admin has to know.
    // What people typed is still not a way around the rule.
    asked.add('GET /api/admin/waitlist');
    const list = (await w.call(w.ana, 'get', '/api/admin/waitlist').expect(200)).body;
    expect(list.entries.flatMap((e: any) => e.tappedInBy.map((t: any) => t.handle))).toContain('quillon');
    for (const entry of list.entries) entry.tappedInBy = entry.tappedInBy.map((t: any) => t.metContext);
    found.push(...traces(list).map((leak) => `the admin: waitlist: ${leak}`));
    expect((await w.call(w.cleo, 'get', '/api/admin/waitlist')).status).toBe(403);

    await ask(outsiders[0], 'POST /api/prompt/trigger');
    await vi.waitFor(() => expect(pushes.at(-1)!.body).toContain('Time to share a bit of yourself'));
    expect(pushes.filter((p) => p.to === 'cleo').map((p) => p.body)).toEqual(
      expect.arrayContaining([
        'Ben @someone shared a Talk',
        'Ben @someone mentioned you in a comment',
        'Ben @someone replied to your comment: "To be read by Cleo: @someone"',
      ])
    );
    for (const push of pushes) found.push(...traces(push).map((leak) => `push to ${push.to}: ${leak}`));
    await ask(outsiders[1], 'POST /api/auth/logout');

    expect(found).toEqual([]);
    expect([...new Set(w.routes())].filter((route) => !asked.has(route))).toEqual([]);
  });

  describe('change nothing in the Daily Prompt for you, not even a number', () => {
    const answering: Array<[string, (promptId: string) => Promise<unknown>]> = [
      ['while the answers are held back from you', async () => {}],
      ['once you have answered', (promptId) => w.answer(w.cleo, promptId)],
    ];
    const times: Array<[string, (promptId: string) => void]> = [
      ['', () => {}],
      [', when the time is up', (promptId) => w.closePrompt(promptId)],
    ];
    it.each(answering.flatMap(([a, cleoDoes]) => times.map(([b, then]) => [a + b, cleoDoes, then] as const)))(
      '%s',
      async (_when, cleoDoes, then) => {
        const promptId = await w.startPrompt();
        const bens = await w.answer(w.ben, promptId);
        await w.answer(w.ana, promptId);
        await cleoDoes(promptId);
        const pushes = w.phones([w.ana, w.cleo, w.dan]);
        const sees = async (who: Person) => {
          const { prompt } = (await w.call(who, 'get', '/api/prompt/today').expect(200)).body;
          return { ...prompt, secondsRemaining: 0, ...(await w.activity(who)) };
        };
        const everybody = async () => [await sees(w.ana), await sees(w.cleo), await sees(w.dan)];

        const before = await everybody();
        const heardAnswer = await w.liveDuring([w.ana, w.cleo, w.dan], () => w.answer(quill, promptId));
        expect(await everybody()).toEqual(before);

        then(promptId);
        const open = await everybody();
        const heardReplies = await w.liveDuring([w.ana, w.cleo, w.dan], async () => {
          const reply = await w.replyToAnswer(quill, bens.id);
          await w.replyToAnswer(quill, bens.id);
          await w.call(quill, 'delete', `/api/prompt/replies/${reply.id}`).expect(200);
        });
        expect(await everybody()).toEqual(open);
        expect([...heardAnswer, ...heardReplies]).toEqual([[], [], [], [], [], []]);
        expect(pushes).toEqual([]);
        expect((await w.activity(w.ben)).notifications[0].body).toContain('Quillon Hidden sent a photo reply'); // he does hear of it
      }
    );
  });

  it('do not appear when something unexpected goes wrong either', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = await w.call(w.cleo, 'post', '/api/posts').set('Content-Type', 'application/json').send('{"text":"@quillon');
    expect(broken.status).toBe(400);
    expect(broken.body).toEqual({ error: 'bits could not read that. Please try again.' });

    w.srv.db.exec('ALTER TABLE muted_posters RENAME TO muted_elsewhere');
    const failed = await w.call(w.cleo, 'get', '/api/notifications/prefs');
    expect(failed.status).toBe(500);
    expect(failed.body).toEqual({ error: 'Something went wrong. Please try again.' });
    expect(quiet).toHaveBeenCalled(); // the reason is in the log
  });

  describe('somebody who deleted their account', () => {
    const leave = (who: Person) => w.call(who, 'post', '/api/account/delete').send({ password: PASSWORD }).expect(200);

    it('is nobody any more in everything others wrote, and in no table', async () => {
      await w.call(w.ben, 'patch', '/api/profile').send({ bio: 'With @quillon', currentVibe: '@quillon_', displayName: 'Ben (@quillon)' });
      const video = await w.post(w.ben, {
        type: 'video',
        videoKey: await w.upload(w.ben, 'video'),
        caption: 'By \uff20quillon',
        videoEdit: { overlayText: 'hi @quillon', overlayTextY: 40 },
      });
      const talk = await w.post(w.ben, { type: 'discussion', text: 'Ask hey_@quillon' });
      await w.comment(w.ben, talk, '@ana @quillon');
      const his = await w.comment(quill, talk, 'Here');
      w.srv.db // a reply as the version before stored it
        .prepare(
          `INSERT INTO comments (id, post_id, author_id, type, text, mentions_json, reply_to_comment_id, reply_to_name, created_at)
           VALUES ('cmt_old', ?, ?, 'text', 'Yes', '["quillon"]', ?, 'Quillon', ?)`
        )
        .run(talk, w.ben.id, his, Date.now() + 1);
      const label = await w.invite(w.ben, 'Party with @quillon');
      const rosa = await w.join('rosa', 'Rosa'); // she knew him too
      await w.befriend(quill, rosa);
      await w.call(w.ben, 'post', `/api/nfc/invites/${await w.invite(rosa, 'Via @quillon')}/accept`).expect(200);

      await leave(quill);

      // Ben knew him, and these are his own words
      const me = (await w.call(w.ben, 'get', '/api/auth/me').expect(200)).body.user;
      expect(me).toMatchObject({ bio: 'With @someone', currentVibe: '@someone', displayName: 'Ben (@someone)' });
      const seen = (await w.call(w.ben, 'get', `/api/posts/${video}`).expect(200)).body.post;
      expect(seen).toMatchObject({ caption: 'By @someone', videoEdit: { overlayText: 'hi @someone', overlayTextY: 40 } });
      expect(await textOf(w.ben, talk)).toBe('Ask hey_@someone');
      const invites = (await w.call(w.ben, 'get', '/api/nfc/invites').expect(200)).body.invites;
      expect(invites.find((i: { code: string }) => i.code === label).label).toBe('Party with @someone');

      const tables = w.srv.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all() as { name: string }[];
      for (const { name } of tables) {
        expect([name, ...traces(w.srv.db.prepare(`SELECT * FROM ${name}`).all())]).toEqual([name]);
      }
    });

    it('keeps the handle: nobody can sign up with it, so no old text ever points to a stranger', async () => {
      await leave(quill);
      const signUp = async (handle: string) =>
        w
          .call(null, 'post', '/api/auth/register')
          .send({ handle, displayName: 'New Person', password: PASSWORD, inviteCode: await w.invite(w.ben) });
      for (const handle of ['quillon', '@Quillon']) {
        const res = await signUp(handle);
        expect([res.status, res.body]).toEqual([409, { error: 'That handle is already taken' }]);
      }
      expect((await signUp('quillon2')).status).toBe(201);

      // Words that appear only now, from somebody who remembers the handle
      const id = await w.post(w.ben, { type: 'discussion', text: 'Remember @quillon_ and hi:@quillon?' });
      expect(await textOf(w.cleo, id)).toBe('Remember @someone and hi:@someone?');
    });

    it('cannot be replaced by a sign-up that had already begun', async () => {
      const inviteCode = await w.invite(w.ben);
      const rosa = await w.join('rosa', 'Rosa');
      const sent = holdNext('New Person 1');
      const signUp = w
        .call(null, 'post', '/api/auth/register')
        .send({ handle: 'tessa', displayName: 'New', password: 'New Person 1', inviteCode })
        .then((res) => res);
      await sent.reached;
      w.srv.db.prepare("UPDATE users SET handle = 'tessa' WHERE id = ?").run(rosa.id);
      await leave(rosa);
      sent.goOn();
      expect((await signUp).status).toBe(409);
      expect(w.count('users', "handle = 'tessa'")).toBe(0);
    });
  });
});
