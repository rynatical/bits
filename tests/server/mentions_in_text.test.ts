import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SlidingWindowLimiter } from '../../server/auth.ts';
import { circleWithSelf, readerFor } from '../../server/handles.ts';
import { startOf } from '../../server/textLimits.ts';
import { PASSWORD, Person, World } from './world.ts';

/** Names @quillon: a reader who does not know him gets "@someone", and so does the database once he is gone. */
const MENTIONS: Array<[typed: string, read: string]> = [
  ['@quillon', '@someone'],
  ['@quillon, are you there?', '@someone, are you there?'],
  ['Call @quillon', 'Call @someone'],
  ['Call @quillon.', 'Call @someone.'],
  ['Ask @quillon... or (@quillon)?', 'Ask @someone... or (@someone)?'],
  ["@quillon's and @quillon\u2019s birthday: \"@quillon\"!", "@someone's and @someone\u2019s birthday: \"@someone\"!"],
  ['@ana/@quillon/@ben', '@ana/@someone/@ben'],
  ['and/@quillon or 1/@quillon', 'and/@someone or 1/@someone'],
  ['Yes.Really?@quillon knows. #party#@quillon', 'Yes.Really?@someone knows. #party#@someone'],
  ['One\n@quillon\nTwo\t@quillon\r\n', 'One\n@someone\nTwo\t@someone'],
  ['\ud83c\udf89@quillon\ud83c\udf89 @quillon\u2764\ufe0f', '\ud83c\udf89@someone\ud83c\udf89 @someone\u2764\ufe0f'],
  ['\u0421 \u0434\u043d\u0451\u043c \u0440\u043e\u0436\u0434\u0435\u043d\u0438\u044f, @quillon!', '\u0421 \u0434\u043d\u0451\u043c \u0440\u043e\u0436\u0434\u0435\u043d\u0438\u044f, @someone!'],
  ['@quillon\u3055\u3093\u3001\u304a\u3081\u3067\u3068\u3046', '@someone\u3055\u3093\u3001\u304a\u3081\u3067\u3068\u3046'],
  ['\u05e2\u05dd @quillon\u200f \u05d4\u05d9\u05d5\u05dd', '\u05e2\u05dd @someone\u200f \u05d4\u05d9\u05d5\u05dd'],
  ['hey@quillon and \u043f\u0440\u0438\u0432\u0435\u0442@quillon', 'hey@someone and \u043f\u0440\u0438\u0432\u0435\u0442@someone'],
  ['@QUILLON, @quillon_ and \uff20quillon', '@someone, @someone and @someone'],
  // next to a link or an address
  ['https://pics.example/@quillon by @quillon', 'https://pics.example/@quillon by @someone'],
  ['https://pics.example/a\n@quillon', 'https://pics.example/a\n@someone'],
  ['<https://pics.example/a>@quillon', '<https://pics.example/a>@someone'],
  ['https://pics.example/a\uff0c@quillon', 'https://pics.example/a\uff0c@someone'],
  ['hi@quillon.example,@quillon', 'hi@quillon.example,@someone'],
];

/** Names somebody or something else. It stays for everybody, also when he is gone. */
const NOT_A_MENTION = [
  // longer words
  '@quillonhello',
  '@quillons and @Quillonsclub',
  '@quillon2, @quillon_b, @quillon_cooks rocks',
  '@quillon\u00f8 and @quillon\u00e9b',
  '@quillo, quillon, @ quillon',
  // links
  'https://pics.example/@quillon',
  'https://pics.example/@quillon/video/1?x=1#top, nice',
  'HTTPS://PICS.EXAMPLE/@Quillon',
  '(https://pics.example/@quillon)',
  'Look:https://pics.example/@quillon!',
  'www.pics.example/@quillon and pics.example/@quillon and pics.example:80/@quillon',
  'https://pics.example/?to=%40quillon&x=@quillon',
  'pics.example?to=%40quillon',
  'https://quillon@pics.example/ and https://me@quillon.example/',
  'https://pics.example/\u00fc/\u65e5\u672c/@quillon',
  'line one\nhttps://pics.example/@quillon\nline three',
  // addresses
  'hello@quillon.example',
  'Write to Hello.World+tag@quillon.example.',
  'mailto:hello@quillon.example <hello@mail.quillon.example>',
  'jane@quillon-mail.example, jane@quillon.co.example',
  'j\u00f6rg@quillon.example, jane@quill\u00f6n.example',
  'quillon@mail.example and @quillon@social.example',
];

/** Could be him or a longer name, so nobody learns of him, and nobody's words change for good. */
const DOUBTFUL: Array<[typed: string, read: string]> = [
  ['@quillon.cooks and @quillon-cooks', '@someone.cooks and @someone-cooks'],
  ['@quillon.example/a', '@someone.example/a'],
  ['https://pics.example/a,@quillon', 'https://pics.example/a,@someone'],
  ['(https://pics.example/a)@quillon', '(https://pics.example/a)@someone'],
];

const TEXTS: Array<[typed: string, read: string, kept: string]> = [
  ...MENTIONS.map(([typed, read]): [string, string, string] => [typed, read, read]),
  ...NOT_A_MENTION.map((typed): [string, string, string] => [typed, typed, typed]),
  ...DOUBTFUL.map(([typed, read]): [string, string, string] => [typed, read, typed.trim()]),
];

describe('A handle in a text', () => {
  let w: World;
  /** Ana and Ben know him, Cleo does not. */
  let quill: Person;
  beforeEach(async () => {
    w = await World.create();
    quill = await w.join('quillon', 'Quillon');
    await w.befriend(w.ana, quill);
    await w.befriend(w.ben, quill);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    return w.close();
  });
  const leave = (who: Person) => w.call(who, 'post', '/api/account/delete').send({ password: PASSWORD }).expect(200);

  it('is hidden or not, and replaced for good or not, as this table says', async () => {
    vi.spyOn(SlidingWindowLimiter.prototype, 'check').mockReturnValue({ allowed: true, retryAfterSec: 0 });
    const talk = await w.post(w.ben, { type: 'discussion', text: 'Hi' });
    for (const [typed] of TEXTS) await w.comment(w.ben, talk, typed);
    const readBy = async (who: Person): Promise<string[]> =>
      (await w.call(who, 'get', `/api/posts/${talk}/comments`).expect(200)).body.comments.map((c: { text: string }) => c.text);
    const stored = () =>
      (w.srv.db.prepare('SELECT text FROM comments ORDER BY rowid').all() as { text: string }[]).map((c) => c.text);
    const typed = TEXTS.map(([text]) => text.trim());
    const read = TEXTS.map(([, text]) => text);
    const kept = TEXTS.map(([, , text]) => text);

    expect(await readBy(w.ben)).toEqual(typed);
    expect(await readBy(w.ana)).toEqual(typed);
    expect(await readBy(w.cleo)).toEqual(read);
    expect(stored()).toEqual(typed);

    await leave(quill);
    expect(stored()).toEqual(kept);
    expect(await readBy(w.ben)).toEqual(kept);
    expect(await readBy(w.ana)).toEqual(read);
    expect(await readBy(w.cleo)).toEqual(read);
  });

  it('means whoever has exactly that handle, also when a shorter one begins the same', async () => {
    const names: Record<string, Person> = {};
    for (const handle of ['mo', 'mom', 'mom_', 'someone_']) names[handle] = await w.join(handle, handle);
    await w.befriend(w.ben, names.mom_);
    await w.befriend(w.cleo, names.mom_);
    const text = '@mo @mom @mom_ @mom__ @moms @someone_';
    const id = await w.post(w.ben, { type: 'discussion', text });
    const read = async (who: Person) => (await w.call(who, 'get', `/api/posts/${id}`).expect(200)).body.post.text;
    expect(await read(w.cleo)).toBe('@someone @someone @mom_ @mom__ @moms @someone');
    await leave(names.mo);
    expect(await read(w.ben)).toBe('@someone @mom @mom_ @mom__ @moms @someone_');
    await leave(names.mom);
    expect(await read(w.ben)).toBe('@someone @someone @mom_ @mom__ @moms @someone_');
    await leave(names.mom_);
    expect(await read(w.ben)).toBe('@someone @someone @someone @someone @moms @someone_');
  });

  it('is replaced the same way in every field, also in those stored as JSON', async () => {
    // In JSON the line break is a backslash and an n, which would belong to the link before it
    const text = 'https://pics.example/a\n@quillon "two" \\@quillon hi@quillon.example https://pics.example/@quillon @quillonhello';
    const left = text.replace('\n@quillon', '\n@someone').replace('\\@quillon', '\\@someone');
    const video = await w.post(w.ben, {
      type: 'video',
      videoKey: await w.upload(w.ben, 'video'),
      caption: text,
      videoEdit: { overlayText: text, overlayTextY: 40 },
    });
    const gif = { provider: 'giphy', id: 'abc123', mp4Url: 'https://media.giphy.com/media/abc123/giphy.mp4', title: '\u00bb@quillon\u00ab @quillonhello' };
    await w.comment(w.ben, video, { type: 'gif', gif });
    await w.call(w.ben, 'patch', '/api/profile').send({ bio: text }).expect(200);
    const before = (await w.call(w.ben, 'get', `/api/posts/${video}`).expect(200)).body.post;
    expect(before.videoEdit.overlayText).toBe(text);

    await leave(quill);
    const post = (await w.call(w.ben, 'get', `/api/posts/${video}`).expect(200)).body.post;
    expect(post).toEqual({ ...before, caption: left, commentCount: 1, videoEdit: { ...before.videoEdit, overlayText: left } });
    const [comment] = (await w.call(w.ben, 'get', `/api/posts/${video}/comments`).expect(200)).body.comments;
    expect(comment.gif.title).toBe('\u00bb@someone\u00ab @quillonhello');
    expect((await w.call(w.ben, 'get', '/api/auth/me').expect(200)).body.user.bio).toBe(left);
  });

  it('never appears because a text was cut: not out of an address, a longer word or a link', async () => {
    const read = readerFor(w.srv.db, circleWithSelf(w.srv.db, w.cleo.id));
    const seen = (words: string) => {
      const all = new Set<string>();
      for (let before = 60 - words.length - 2; before <= 60; before++) {
        const cut = startOf(`${'x'.repeat(before - 1)} ${words} tonight`, 60);
        expect(cut.length).toBeLessThanOrEqual(60);
        expect(read(cut)).toBe(cut); // nothing in what is left is taken for a mention
        all.add(cut.replace(/^x+ ?/, ''));
      }
      return [...all];
    };
    expect(seen('hello@quillon.example')).toEqual(['hello@quillon.example\u2026', 'hello\u2026', 'hell\u2026', 'hel\u2026', 'he\u2026', 'h\u2026', '\u2026']);
    expect(seen('@quillonhello')).toEqual(['@quillonhello\u2026', '\u2026']);
    expect(seen('https://a.example/@quillon')).toContain('https://a.example/@quil\u2026');
  });

  it('costs the database nothing extra, however many there are: 200 of the longest comments are read like one', async () => {
    await w.call(quill, 'post', '/api/account/delete').send({ password: PASSWORD }).expect(200);
    const talk = await w.post(w.ben, { type: 'discussion', text: 'Hi' });
    const add = w.srv.db.prepare("INSERT INTO comments (id, post_id, author_id, type, text, created_at) VALUES (?, ?, ?, 'text', ?, ?)");
    const prepare = vi.spyOn(w.srv.db, 'prepare');
    const hash = vi.spyOn(crypto, 'createHash');
    const costs = async () => {
      prepare.mockClear();
      hash.mockClear();
      await w.call(w.cleo, 'get', `/api/posts/${talk}/comments`).expect(200);
      return [prepare.mock.calls.length, hash.mock.calls.length];
    };
    add.run('cmt_0', talk, w.ben.id, '@quillon', 0);
    const [questions, hashes] = await costs();
    for (let i = 1; i < 200; i++) add.run(`cmt_${i}`, talk, w.ben.id, '@quillon@no'.repeat(60).slice(0, 600), i);
    expect(await costs()).toEqual([questions, hashes + 2]); // "@no", and the "@quil" that is left on the cut of 600
  });

  it('is found in a text of any length: looking through all of it again for each character would never end here', () => {
    const read = readerFor(w.srv.db, circleWithSelf(w.srv.db, w.cleo.id));
    const started = process.cpuUsage(); // not the time on the clock, which depends on what else the computer does
    for (const piece of ['@', '@ab', '@quillon', '@a.b-', 'a@b.cd', '_', 'a.b/@c', 'http://', '@\u00e9\u0301', 'a.1', '%40x.', 'a']) {
      const text = `${`@${piece}`.repeat(15_000)}${piece.repeat(50_000)}`;
      expect(read(text).length).toBeGreaterThan(50_000);
      expect(process.cpuUsage(started).user / 1e6, `seconds after ${piece}`).toBeLessThan(15); // 2 or 3 in all
    }
  }, 60_000);
});
