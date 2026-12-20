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

/** In jane@me.com no person is meant, even if somebody here goes by @me. */
const MAIL_PROVIDERS = new Set(
  'aol fastmail gmail gmx googlemail hey hotmail icloud live mac mail me msn outlook pm proton protonmail web yahoo ymail zoho'.split(' ')
);

interface Written {
  /** Where it stands in the text as it was typed, the @ included */
  start: number;
  end: number;
  /** The letters after the @, as plain small ones */
  letters: string;
  /** Between a mailbox name and a domain ending, as in mail@letters.example */
  inAddress: boolean;
  /** As in mail@letters-more.example */
  goesOn: boolean;
  /** Letters stand right before the @ */
  glued: boolean;
}

interface Person {
  handle: string;
  /** null for somebody who deleted their account */
  id: string | null;
}

/** Everything in a text that could be a handle, however it is written. */
export function findWritten(text: string): Written[] {
  if (!/[@\uff20\ufe6b]|%40/.test(text)) return [];
  let plain = '';
  const start: number[] = [];
  const end: number[] = [];
  let at = 0;
  for (const char of text) {
    for (const letter of char.normalize('NFKD').replace(UNSEEN, '').toLowerCase().split('')) {
      plain += letter;
      start.push(at);
      end.push(at + char.length);
    }
    at += char.length;
  }
  return [...plain.matchAll(/(?:@|%40)([a-z0-9_]{2,})/g)].map((m) => {
    const last = m.index + m[0].length;
    const before = plain[m.index - 1] ?? '';
    const domain = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2}/.test(m[1] + plain.slice(last));
    return {
      start: start[m.index],
      end: end[last - 1],
      letters: m[1],
      inAddress: domain && /[a-z0-9._+-]/.test(before),
      goesOn: plain[last] === '-',
      glued: /[a-z0-9_]/.test(before),
    };
  });
}

const hashOf = (handle: string) => crypto.createHash('sha256').update(`bits-handle:${handle}`).digest('hex');

/**
 * Whose handle these letters are, or begin with: "@quill_" and "@quillhello" still name @quill.
 * The longest handle counts. Domains of mail addresses have to match as a whole.
 */
function whoIs(db: DatabaseSync, { letters, inAddress, goesOn }: Written): Person | undefined {
  if (inAddress && (goesOn || MAIL_PROVIDERS.has(letters))) return undefined;
  const possible: string[] = [];
  for (let length = Math.min(letters.length, 24); length >= 2; length--) possible.push(letters.slice(0, length));
  if (inAddress) possible.splice(letters.length > 24 ? 0 : 1);

  const member = db
    .prepare('SELECT id, handle FROM users WHERE handle IN (SELECT value FROM json_each(?)) ORDER BY length(handle) DESC LIMIT 1')
    .get(JSON.stringify(possible)) as { id: string; handle: string } | undefined;
  const left = db
    .prepare('SELECT handle_hash FROM retired_handles WHERE handle_hash IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify(possible.map(hashOf))) as Array<{ handle_hash: string }>;
  const gone = left.length ? possible.find((handle) => left.some((l) => l.handle_hash === hashOf(handle))) : undefined;
  return gone && gone.length > (member?.handle.length ?? 0) ? { handle: gone, id: null } : member;
}

function hideHandles(db: DatabaseSync, text: string, isHidden: (person: Person, written: Written) => boolean): string {
  let shown = '';
  let at = 0;
  for (const written of findWritten(text)) {
    const person = whoIs(db, written);
    if (!person || !isHidden(person, written)) continue;
    shown += text.slice(at, written.start) + SOMEONE;
    at = written.end;
  }
  return at === 0 ? text : shown + text.slice(at);
}

export function circleWithSelf(db: DatabaseSync, userId: string): Set<string> {
  return new Set([userId, ...getCircleIds(db, userId)]);
}

/** A text as this viewer may read it, and the handles in it that they know. */
export function wordsFor(db: DatabaseSync, visible: Set<string>, text: string): { text: string; mentions: string[] } {
  const mentions = new Set<string>();
  const shown = hideHandles(db, text, (person, { letters, inAddress, glued }) => {
    if (!person.id || !visible.has(person.id)) return true;
    if (letters === person.handle && !inAddress && !glued) mentions.add(letters);
    return false;
  });
  return { text: shown, mentions: [...mentions] };
}

export type Reader = (text: string) => string;

/** Reads texts the way somebody with this circle may. */
export function readerFor(db: DatabaseSync, visible: Set<string>): Reader {
  return (text) => wordsFor(db, visible, text).text;
}

/** For what somebody wrote themselves. Changing that would tell them whose handle exists. */
export const asTyped: Reader = (text) => text;

/** Stored JSON, with every text in it read that way. */
export function readJson(json: string, read: Reader) {
  return JSON.parse(json, (_key, value) => (typeof value === 'string' ? read(value) : value));
}

/** Every column that keeps something people typed. In JSON the text is replaced in place. */
const WRITTEN_IN: Array<[table: string, column: string]> = [
  ['users', 'display_name'],
  ['users', 'bio'],
  ['users', 'current_vibe'],
  ['posts', 'text'],
  ['posts', 'caption'],
  ['posts', 'video_edit_json'],
  ['posts', 'voice_memo_json'],
  ['comments', 'text'],
  ['comments', 'gif_json'],
  ['notifications', 'body'],
  ['nfc_invites', 'label'],
  ['connections', 'met_context'],
  ['waitlist_signups', 'display_name'],
  ['waitlist_referrals', 'met_context'],
];

/**
 * For an account that is being deleted: takes the handle out of what others wrote, and never gives
 * it to anybody else, so that no old text ends up pointing to a stranger. Call it while the account
 * still exists.
 */
export function retireHandle(db: DatabaseSync, handle: string) {
  for (const [table, column] of WRITTEN_IN) {
    const rows = db
      .prepare(`SELECT rowid AS row, ${column} AS words FROM ${table} WHERE ${column} GLOB '*[@\uff20\ufe6b]*' OR instr(${column}, '%40') > 0`)
      .all() as Array<{ row: number; words: string }>;
    const save = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`);
    for (const { row, words } of rows) {
      const left = hideHandles(db, words, (person) => person.handle === handle);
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
