import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getCircleIds } from './db.ts';

/**
 * One rule for what people write about others: you only ever read the handles of people in your own
 * circle. Anyone else is "@someone", also when they are gone.
 */
const SOMEONE = '@someone';

/** Marks on letters and characters nobody sees. They must not keep a handle from being found. */
const UNSEEN = /[\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}]|[^\P{Cc}\s]/gu;

/** A run of characters that a link can consist of. Spaces, quotes, <> and emoji end it. */
const LINK_CHARACTERS = /[\p{L}\p{M}\p{N}\p{Cf}!#$%&()*+,\-./:;=?@[\]~_'|\\^`{}]+/gu;
/** Where in such a run the link begins: at https://, at www. or at a domain with a path or ?a=b behind it. */
const LINK_START = /[a-z\d]:\/\/|(?<![\p{L}\p{N}])www\.|[\p{L}\p{N}]\.\p{L}{2,}(?::\d+)?(?:\/|\?[\w-]+=)/iu;
/** The part of a mail address after the @ */
const DOMAIN = /(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}/uy;

interface Written {
  /** Where it stands in the text as it was typed, the @ included */
  start: number;
  end: number;
  /** The word after the @, in plain small letters */
  word: string;
  /** In https://pics.example/@quill, jane@quill.example and 5pm@quill no person is meant. These stay as they were typed. */
  kind: 'mention' | 'link' | 'address';
  /** Not certain for "@quill.cooks", which may be another name. Good enough to hide it, not to change it for good. */
  certain: boolean;
  /** "_@quill": hidden like any other, but nobody is told */
  glued: boolean;
}

interface Person {
  handle: string;
  /** null for somebody who deleted their account */
  id: string | null;
}

/** Every word after an @ in a text, however it is written. */
export function findWritten(text: string): Written[] {
  if (!/[@\uff20\ufe6b]|%40/.test(text)) return [];
  let plain = '';
  const start: number[] = [];
  const end: number[] = [];
  let at = 0;
  for (const char of text) {
    const letters = /[ -~]/.test(char) ? char : char.normalize('NFKD').replace(UNSEEN, '');
    for (const letter of letters.toLowerCase().split('')) {
      plain += letter;
      start.push(at);
      end.push(at + char.length);
    }
    at += char.length;
  }

  const links: Array<{ from: number; to: number }> = [];
  for (const { 0: run, index } of text.matchAll(LINK_CHARACTERS)) {
    const from = run.search(LINK_START);
    if (from >= 0) links.push({ from: index + from, to: index + run.length });
  }
  /** Where the domain that begins here ends, or 0 when none does. */
  const endOfDomain = (from: number) => {
    DOMAIN.lastIndex = from;
    return DOMAIN.test(plain) ? DOMAIN.lastIndex : 0;
  };

  let link = 0;
  return [...plain.matchAll(/(@|%40)([a-z0-9_\p{Script=Latin}]{2,})/gu)].map((m) => {
    const word = m.index + m[1].length;
    const last = word + m[2].length;
    const before = plain[m.index - 1] ?? '';
    const written = { start: start[m.index], end: end[last - 1], word: m[2], glued: before === '_' };
    while (links[link]?.to <= written.start) link++;
    const inLink = links[link]?.from < written.start;
    const behindLink = inLink && /[),;!]/.test(before); // "https://pics.example/a,@quill" is rather two things
    if (inLink && !behindLink) return { ...written, kind: 'link', certain: true };
    // jane@quill.example, or the first half of @quill@social.example
    const address = /[\p{L}\p{N}_+]/u.test(before) ? endOfDomain(word) : plain[last] === '@' ? endOfDomain(last + 1) : 0;
    if (address) return { ...written, end: end[address - 1], kind: 'address', certain: true };
    if (/[\p{L}\p{N}]$/u.test(plain.slice(Math.max(0, m.index - 2), m.index))) return { ...written, kind: 'address', certain: true };
    return { ...written, kind: 'mention', certain: !behindLink && !/^[.-][a-z0-9]/.test(plain.slice(last, last + 2)) };
  });
}

const hashOf = (handle: string) => crypto.createHash('sha256').update(`bits-handle:${handle}`).digest('hex');

/** Whom a word after an @ means. Reads the lists of handles once, and only when a text has an @ in it. */
function whoIsWho(db: DatabaseSync) {
  let people: Map<string, Person | undefined>;
  let gone: Set<string>;
  const find = (handle: string): Person | undefined => {
    if (!people.has(handle)) people.set(handle, gone.size && gone.has(hashOf(handle)) ? { handle, id: null } : undefined);
    return people.get(handle);
  };

  return (word: string): Person | undefined => {
    people ??= new Map(
      (db.prepare('SELECT id, handle FROM users').all() as Array<{ id: string; handle: string }>).map((u) => [u.handle, u])
    );
    gone ??= new Set(
      (db.prepare('SELECT handle_hash FROM retired_handles').all() as Array<{ handle_hash: string }>).map((g) => g.handle_hash)
    );
    // "@quill_" and "@quill__" mean @quill as well, unless somebody goes by just that
    let letters = word.length;
    while (word[letters - 1] === '_') letters--;
    for (let length = Math.min(word.length, 24); length >= Math.max(letters, 2); length--) {
      const person = find(word.slice(0, length));
      if (person) return person;
    }
    return undefined;
  };
}

function hideHandles(
  whoIs: (word: string) => Person | undefined,
  text: string,
  isHidden: (person: Person, written: Written) => boolean
): string {
  let shown = '';
  let at = 0;
  for (const written of findWritten(text)) {
    const person = written.kind === 'mention' && whoIs(written.word);
    if (!person || !isHidden(person, written)) continue;
    shown += text.slice(at, written.start) + SOMEONE;
    at = written.end;
  }
  return at === 0 ? text : shown + text.slice(at);
}

export function circleWithSelf(db: DatabaseSync, userId: string): Set<string> {
  return new Set([userId, ...getCircleIds(db, userId)]);
}

/** Reads texts the way somebody with this circle may, and says which handles in them they know. */
export function wordsReaderFor(db: DatabaseSync, visible: Set<string>) {
  const whoIs = whoIsWho(db);
  return (text: string): { text: string; mentions: string[] } => {
    const mentions = new Set<string>();
    const shown = hideHandles(whoIs, text, (person, { word, glued }) => {
      if (!person.id || !visible.has(person.id)) return true;
      if (word === person.handle && !glued) mentions.add(word);
      return false;
    });
    return { text: shown, mentions: [...mentions] };
  };
}

export type Reader = (text: string) => string;

/** Reads texts the way somebody with this circle may. */
export function readerFor(db: DatabaseSync, visible: Set<string>): Reader {
  const read = wordsReaderFor(db, visible);
  return (text) => read(text).text;
}

/** For what somebody wrote themselves. Changing that would tell them whose handle exists. */
export const asTyped: Reader = (text) => text;

/** Stored JSON, with every text in it read that way. */
export function readJson(json: string, read: Reader) {
  return JSON.parse(json, (_key, value) => (typeof value === 'string' ? read(value) : value));
}

/** Every column that keeps something people typed, and who did. It can have been either of two friends. */
const WRITTEN_IN: Array<[table: string, column: string, ...writers: string[]]> = [
  ['users', 'display_name', 'id'],
  ['users', 'bio', 'id'],
  ['users', 'current_vibe', 'id'],
  ['posts', 'text', 'author_id'],
  ['posts', 'caption', 'author_id'],
  ['posts', 'video_edit_json', 'author_id'],
  ['posts', 'voice_memo_json', 'author_id'],
  ['comments', 'text', 'author_id'],
  ['comments', 'gif_json', 'author_id'],
  ['notifications', 'body', 'actor_id'],
  ['nfc_invites', 'label', 'creator_user_id'],
  ['connections', 'met_context', 'user_a', 'user_b'],
  ['waitlist_signups', 'display_name', 'joined_user_id'],
  ['waitlist_referrals', 'met_context', 'inviter_user_id'],
];

/** Everybody who knows this person or once did, as far as anything shows it. */
export function peopleWhoKnow(db: DatabaseSync, userId: string): string[] {
  const rows = db
    .prepare(
      `WITH met (one, other) AS (
         SELECT user_a, user_b FROM connections
         UNION ALL SELECT user_a, user_b FROM connection_removals
         UNION ALL SELECT user_id, actor_id FROM notifications
         UNION ALL SELECT author_id, replying_to_author_id FROM posts
         UNION ALL SELECT author_id, reply_to_author_id FROM comments
         UNION ALL SELECT c.author_id, p.author_id FROM comments c JOIN posts p ON p.id = c.post_id
         UNION ALL SELECT v.author_id, r.author_id FROM prompt_visual_replies v JOIN prompt_responses r ON r.id = v.response_id
         UNION ALL SELECT mine.author_id, c.author_id FROM comments mine JOIN comments c
           ON c.post_id = mine.post_id AND COALESCE(c.reply_to_comment_id, c.id) = COALESCE(mine.reply_to_comment_id, mine.id)
           WHERE mine.author_id = ?1
       )
       SELECT other AS id FROM met WHERE one = ?1 AND other IS NOT NULL UNION SELECT one FROM met WHERE other = ?1`
    )
    .all(userId) as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

/**
 * For an account that is being deleted: takes the handle out of what people who knew this person wrote, and
 * never gives it to anybody else, so that no old text ends up pointing to a stranger. Nobody can undo this,
 * so only what certainly means this person changes: for somebody who never knew them "@home" is a place.
 * Call it while the account still exists, with `friends` from before anything of it was deleted.
 */
export function retireHandle(db: DatabaseSync, handle: string, friends: string[]) {
  const whoIs = whoIsWho(db);
  const read = (text: string) => hideHandles(whoIs, text, (person, { certain }) => certain && person.handle === handle);
  for (const [table, column, ...writers] of WRITTEN_IN) {
    const byFriends = writers.map((writer) => `${writer} IN (SELECT value FROM json_each(?1))`).join(' AND ');
    const rows = db
      .prepare(
        `SELECT rowid AS row, ${column} AS words FROM ${table}
         WHERE (${column} GLOB '*[@\uff20\ufe6b]*' OR instr(${column}, '%40') > 0) AND ${byFriends}`
      )
      .all(JSON.stringify(friends)) as Array<{ row: number; words: string }>;
    const save = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`);
    for (const { row, words } of rows) {
      const left = column.endsWith('_json') ? JSON.stringify(readJson(words, read)) : read(words);
      if (left !== words) save.run(left, row);
    }
  }
  // Older versions kept the handles in a comment in a list of their own
  db.prepare('UPDATE comments SET mentions_json = NULL WHERE instr(lower(mentions_json), ?) > 0').run(`"${handle}"`);
  db.prepare('INSERT OR IGNORE INTO retired_handles (handle_hash, retired_at) VALUES (?, ?)').run(hashOf(handle), Date.now());
}

/** True when nobody can sign up with this handle: it is in use, it was, or it means everybody you do not know. */
export function isHandleTaken(db: DatabaseSync, handle: string): boolean {
  return (
    `@${handle}` === SOMEONE ||
    Boolean(db.prepare('SELECT 1 FROM users WHERE handle = ?').get(handle)) ||
    Boolean(db.prepare('SELECT 1 FROM retired_handles WHERE handle_hash = ?').get(hashOf(handle)))
  );
}
