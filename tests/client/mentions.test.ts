import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { wordsReaderFor } from '../../server/handles.ts';
import { splitAtHandles } from '../../src/utils/mentions.ts';

const TEXTS: Array<[text: string, named: string[]]> = [
  ['@ben', ['ben']],
  ['Ask @ben, @maya and (@BEN)!', ['ben', 'maya', 'ben']],
  ["It was @ben. And @maya's idea... @ben?", ['ben', 'maya', 'ben']],
  ['@ben/@maya or 1/@ben', ['ben', 'maya', 'ben']],
  ['first line\n@ben\tand @maya', ['ben', 'maya']],
  ['\u{1f389}@ben\u{1f389} "@maya"', ['ben', 'maya']],
  ['@ben\u3055\u3093 and \uff20maya', ['ben', 'maya']], // Japanese, where no space follows a name
  ['@b\u00e9n', ['ben']],
  ['@@ben', ['ben']],
  ['<https://video.example/a>@ben', ['ben']],
  ['https://video.example/a,@ben', ['ben']],
  ['jane@mail.example,@ben', ['ben']],
  ['@ben.Nice! and @ben-hur', ['ben', 'ben']], // may be a missing space: they hear of it, so it shows
  // longer words
  ['@benjamin, @ben2, @ben_ and @ben_b', []],
  ['@bene\u0301 and @ben\u00f8', []],
  // right behind a letter or a digit
  ['hey@ben and \u00e9@ben', []],
  ['\u043f\u0440\u0438\u0432\u0435\u0442@ben, \u4f60\u597d@ben and e\u0301@ben', []],
  ['until 5pm@ben, git@ben:repo.git', []],
  ['@maya@ben', ['maya']],
  ['@ ben, @b and ben', []],
  // addresses
  ['Write to jane@ben.example or Jane.Doe+news@ben.example.', []],
  ['mailto:jane@ben.example <jane@mail.ben.example>', []],
  ['@ben@social.example', []],
  // links
  ['https://video.example/@ben and http://x.example/?by=@ben', []],
  ['HTTPS://VIDEO.EXAMPLE/@Ben (www.video.example/@ben)', []],
  ['video.example/@ben and video.example:80/@ben?x=@maya', []],
  ['https://ben@video.example/ and https://me@ben.example/', []],
];

describe('a mention', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE users (id TEXT, handle TEXT); CREATE TABLE retired_handles (handle_hash TEXT);
    INSERT INTO users VALUES ('ben', 'ben'), ('maya', 'maya')`);
  const server = wordsReaderFor(db, new Set(['ben', 'maya']));

  it.each(TEXTS)('"%s" names %j, for the app and for the server that tells them', (text, named) => {
    const parts = splitAtHandles(text);
    const found = parts.flatMap(({ handle }) => (handle === 'ben' || handle === 'maya' ? [handle] : []));
    expect(found).toEqual(named);
    expect(server(text).mentions.sort()).toEqual([...new Set(named)].sort());
    expect(parts.map((part) => part.text).join('')).toBe(text);
  });
});
