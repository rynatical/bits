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
  ['@QUILLON, @quillon_ and \uff20quillon', '@someone, @someone and @someone'],
  // right behind a sign
  ['.@quillon ,@quillon ;@quillon :@quillon !@quillon ?@quillon \u2026@quillon', '.@someone ,@someone ;@someone :@someone !@someone ?@someone \u2026@someone'],
  ['-@quillon \u2014@quillon /@quillon \\@quillon |@quillon &@quillon =@quillon +@quillon', '-@someone \u2014@someone /@someone \\@someone |@someone &@someone =@someone +@someone'],
  ["'@quillon' [@quillon] {@quillon} *@quillon* ~@quillon~ _@quillon_ #@quillon @@quillon", "'@someone' [@someone] {@someone} *@someone* ~@someone~ _@someone #@someone @@someone"],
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
  // right behind a letter or a digit
  'still here until 5pm@quillon, or 17@quillon',
  'git@quillon:repo.git and root@quillon',
  'hey@quillon, Hey@quillon? x@quillon',
  'caf\u00e9@quillon, cafe\u0301@quillon, \u043f\u0440\u0438\u0432\u0435\u0442@quillon and \u4f60\u597d@quillon',
  '@ben@quillon and hey%40quillon',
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

  /**
   * When he is gone, only the words of people who knew him change for good. Nobody else meant him, so what they
   * typed stays, in the database and for themselves. Everybody who reads it gets "@someone" either way.
   */
  describe('once he is gone, in a text by', () => {
    const TYPED = 'still @quillon \ud83d\ude02 until 5pm@quillon, git@quillon:repo.git (@quillon)';
    const CHANGED = 'still @someone \ud83d\ude02 until 5pm@quillon, git@quillon:repo.git (@someone)';
    let eva: Person;
    let hisTalk: string;
    let evasTalk: string;
    let hisAnswer: string;
    let evasAnswer: string;
    const run = (sql: string, ...values: Array<string | null>) => w.srv.db.prepare(sql).run(...values);
    const add = (table: string, row: Record<string, string | number | null>) =>
      w.srv.db
        .prepare(`INSERT INTO ${table} (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => '?')})`)
        .run(...Object.values(row));
    const comment = (id: string, postId: string, author: Person, more = {}) =>
      add('comments', { id, post_id: postId, author_id: author.id, type: 'text', text: 'Hi', created_at: 1, ...more });

    beforeEach(async () => {
      // Eva knows Ana and Cleo, and they are the ones who read what she writes
      eva = await w.join('eva', 'Eva');
      await w.befriend(eva, w.ana);
      await w.befriend(eva, w.cleo);
      hisTalk = await w.post(quill, { type: 'discussion', text: 'Mine' });
      evasTalk = await w.post(eva, { type: 'discussion', text: 'Hers' });
      const prompt = await w.startPrompt();
      hisAnswer = (await w.answer(quill, prompt)).id;
      evasAnswer = (await w.answer(eva, prompt)).id;
      w.srv.db.prepare('DELETE FROM notifications').run();
    });

    it.each<[string, boolean, () => unknown]>([
      ['a stranger', false, () => {}],
      ['a friend', true, () => w.befriend(eva, quill)],
      [
        'somebody who was a friend once',
        true,
        async () => {
          await w.befriend(eva, quill);
          await w.call(eva, 'delete', `/api/circle/${quill.id}`).expect(200);
        },
      ],
      [
        'somebody in the same conversation',
        true,
        async () => {
          const bens = await w.post(w.ben, { type: 'discussion', text: 'All of you' });
          await w.befriend(eva, w.ben);
          const his = await w.comment(quill, bens, 'I begin');
          const answer = await w.comment(w.ben, bens, { type: 'text', text: 'Go on', replyToCommentId: his });
          await w.comment(eva, bens, { type: 'text', text: 'To Ben', replyToCommentId: answer });
        },
      ],
      [
        'somebody in another conversation under the same post: the two never see each other',
        false,
        async () => {
          const bens = await w.post(w.ben, { type: 'discussion', text: 'All of you' });
          await w.befriend(eva, w.ben);
          await w.comment(quill, bens, 'I begin');
          await w.comment(eva, bens, 'So do I');
        },
      ],
      ['a friend of a friend', false, () => w.befriend(eva, w.ben)],
      // What can be left of a friendship from before friends could be removed
      ['somebody who commented on his post', true, () => comment('x', hisTalk, eva)],
      ['somebody whose post he commented on', true, () => comment('x', evasTalk, quill)],
      ['somebody who answered a comment of his that is deleted', true, () => comment('x', evasTalk, eva, { reply_to_author_id: quill.id })],
      ['somebody whose deleted comment he answered', true, () => comment('x', hisTalk, quill, { reply_to_author_id: eva.id })],
      ['somebody who replied to his post with a video', true, () => run('UPDATE posts SET replying_to_author_id = ? WHERE id = ?', quill.id, evasTalk)],
      ['somebody he replied to with a video', true, () => run('UPDATE posts SET replying_to_author_id = ? WHERE id = ?', eva.id, hisTalk)],
      [
        'somebody who replied to his answer to the Daily Prompt',
        true,
        () => add('prompt_visual_replies', { id: 'x', response_id: hisAnswer, author_id: eva.id, media_type: 'photo', media_url: '/media/x', created_at: 1 }),
      ],
      [
        'somebody whose answer to the Daily Prompt he replied to',
        true,
        () => add('prompt_visual_replies', { id: 'x', response_id: evasAnswer, author_id: quill.id, media_type: 'photo', media_url: '/media/x', created_at: 1 }),
      ],
      [
        'somebody who was told about him',
        true,
        () => add('notifications', { id: 'x', user_id: eva.id, actor_id: quill.id, kind: 'nfc_connect', title: '', body: 'Hi', created_at: 1 }),
      ],
      [
        'somebody he was told about',
        true,
        () => add('notifications', { id: 'x', user_id: quill.id, actor_id: eva.id, kind: 'nfc_connect', title: '', body: 'Hi', created_at: 1 }),
      ],
    ])('%s: changed for good %s', async (_who, knewHim, meet) => {
      await meet();
      const id = await w.post(eva, { type: 'discussion', text: TYPED });
      const read = async (who: Person) => (await w.call(who, 'get', `/api/posts/${id}`).expect(200)).body.post.text;
      const stored = () => (w.srv.db.prepare('SELECT text FROM posts WHERE id = ?').get(id) as { text: string }).text;
      expect([await read(eva), await read(w.ana), await read(w.cleo), stored()]).toEqual([TYPED, TYPED, CHANGED, TYPED]);
      await leave(quill);
      const left = knewHim ? CHANGED : TYPED;
      expect([await read(eva), await read(w.ana), await read(w.cleo), stored()]).toEqual([left, CHANGED, CHANGED, left]);
    });

    it('a stranger, in no field at all, and by a friend in every one', async () => {
      const dora = await w.join('dora', 'Dora');
      const write = async (who: Person) => {
        const words = 'At @quillon';
        await w.call(who, 'patch', '/api/profile').send({ displayName: words, bio: words, currentVibe: words }).expect(200);
        const post = await w.post(who, {
          type: 'video', videoKey: await w.upload(who, 'video'), caption: words, videoEdit: { overlayText: words },
        });
        const talk = await w.post(who, { type: 'discussion', text: words });
        run('UPDATE posts SET voice_memo_json = ? WHERE id = ?', JSON.stringify({ words }), talk);
        await w.comment(who, post, words);
        await w.comment(who, post, { type: 'gif', gif: { provider: 'giphy', id: 'abc123', mp4Url: 'https://media.giphy.com/media/abc123/giphy.mp4', title: words } });
        const { body } = await w.call(who, 'post', '/api/nfc/invites').send({ label: words }).expect(201);
        const [joins, waits] = [`j${who.handle}`, `w${who.handle}`];
        const friend = await w.call(null, 'post', '/api/auth/register')
          .send({ handle: joins, displayName: 'New', password: PASSWORD, inviteCode: body.invite.code }).expect(201);
        await w.call(null, 'post', '/api/waitlist').send({ appleIdEmail: `${waits}@example.com`, inviteCode: body.invite.code }).expect(201);
        run('UPDATE waitlist_signups SET display_name = ?, joined_user_id = ? WHERE apple_id_email = ?', words, who.id, `${waits}@example.com`);
        add('notifications', { id: `n${who.handle}`, user_id: friend.body.user.id, actor_id: who.id, kind: 'comment_reply', title: '', body: words, created_at: 1 });
        return friend.body.user.id as string;
      };
      const friendOfEva = await write(eva);
      await write(dora);
      await w.befriend(eva, quill);
      // How two people met says nothing about who of them wrote it, so both have to have known him
      run('INSERT OR IGNORE INTO connection_removals VALUES (min(?1, ?2), max(?1, ?2), 1)', quill.id, friendOfEva);
      run("UPDATE connections SET met_context = 'At @quillon' WHERE user_a = min(?1, ?2) AND user_b = max(?1, ?2)", eva.id, w.cleo.id);
      const words = () =>
        ['users', 'posts', 'comments', 'notifications', 'nfc_invites', 'connections', 'waitlist_signups', 'waitlist_referrals']
          .flatMap((table) => w.srv.db.prepare(`SELECT * FROM ${table}`).all().map((row) => [table, JSON.stringify(row)]))
          .map(([table, row]) => [table, (row.match(/At @quillon/g) ?? []).length, (row.match(/At @someone/g) ?? []).length] as const);
      const count = (which: 1 | 2) => {
        const sums: Record<string, number> = {};
        for (const row of words()) if (row[which]) sums[row[0]] = (sums[row[0]] ?? 0) + row[which];
        return sums;
      };
      const each = { users: 3, posts: 4, comments: 2, notifications: 1, nfc_invites: 1, connections: 1, waitlist_signups: 1, waitlist_referrals: 1 };
      expect(count(1)).toEqual({ ...Object.fromEntries(Object.entries(each).map(([table, n]) => [table, 2 * n])), connections: 3 });
      await leave(quill);
      expect([count(1), count(2)]).toEqual([{ ...each, connections: 2 }, each]);
    });
  });

  it('means whoever has exactly that handle, also when a shorter one begins the same', async () => {
    const names: Record<string, Person> = {};
    for (const handle of ['mo', 'mom', 'mom_', 'someone_']) names[handle] = await w.join(handle, handle);
    for (const handle of ['mo', 'mom', 'mom_']) await w.befriend(w.ben, names[handle]);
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
    for (let i = 1; i < 200; i++) add.run(`cmt_${i}`, talk, w.ben.id, '@quillon @no '.repeat(60).slice(0, 600), i);
    expect(await costs()).toEqual([questions, hashes + 1]); // "@no"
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
