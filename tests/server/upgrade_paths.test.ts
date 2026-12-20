import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBitsServer } from '../../server/app.ts';
import { openBitsDatabase } from '../../server/db.ts';
import { jpeg } from './helpers.ts';
import { World } from './world.ts';

const V4 = fs.readFileSync(new URL('./fixtures/schema_v4.sql', import.meta.url), 'utf8');

/** Two changes were built side by side, each on version 4. Both called theirs the next one. */
const EVERYDAY = `
  ALTER TABLE posts ADD COLUMN edited_at INTEGER;
  ALTER TABLE posts ADD COLUMN client_id TEXT;
  ALTER TABLE comments ADD COLUMN client_id TEXT;
  ALTER TABLE comments ADD COLUMN reply_to_target_id TEXT;
  ALTER TABLE comments ADD COLUMN reply_to_author_id TEXT;
  ALTER TABLE prompt_visual_replies ADD COLUMN client_id TEXT;
  ALTER TABLE notifications ADD COLUMN target_comment_id TEXT;
  ALTER TABLE notifications ADD COLUMN target_response_id TEXT;
  ALTER TABLE notifications ADD COLUMN target_reply_id TEXT;
  ALTER TABLE push_subscriptions ADD COLUMN session_hash TEXT;
  CREATE TABLE connection_removals (user_a TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_b TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, removed_at INTEGER NOT NULL, PRIMARY KEY (user_a, user_b));
  CREATE TABLE media_removals (media_key TEXT PRIMARY KEY, queued_at INTEGER NOT NULL);
  CREATE TABLE muted_posters (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    friend_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY (user_id, friend_id));
  CREATE TABLE push_dropped (endpoint_key TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label TEXT NOT NULL, dropped_at INTEGER NOT NULL);
  CREATE TABLE retired_handles (handle_hash TEXT PRIMARY KEY, retired_at INTEGER NOT NULL);
  CREATE UNIQUE INDEX idx_posts_client ON posts(author_id, client_id) WHERE client_id IS NOT NULL;
  CREATE UNIQUE INDEX idx_comments_client ON comments(author_id, client_id) WHERE client_id IS NOT NULL;
  CREATE UNIQUE INDEX idx_prompt_visual_replies_client ON prompt_visual_replies(author_id, client_id) WHERE client_id IS NOT NULL;
  CREATE TRIGGER push_is_back AFTER INSERT ON push_subscriptions
    BEGIN
      DELETE FROM push_dropped WHERE endpoint_key = NEW.endpoint_key;
    END;
  INSERT INTO muted_posters VALUES ('u_b', 'u_a');
  UPDATE posts SET edited_at = 11, client_id = 'send-number-1';`;
const PICTURES = `
  ALTER TABLE users ADD COLUMN avatar_key TEXT;
  ALTER TABLE media_objects ADD COLUMN client_id TEXT;
  INSERT INTO media_objects VALUES ('face.jpg', 'u_b', 'photo', 'image/jpeg', 'profile-picture', 9, 12, 'phone-one-1');
  UPDATE users SET avatar_key = 'face.jpg' WHERE id = 'u_b';
  PRAGMA user_version = 5;`;
const PEOPLE = `
  INSERT INTO users (id, handle, display_name, password_hash, recovery_code_hash, role, notif_prefs_json, created_at) VALUES
    ('u_a', 'ana', 'Ana', 'x', 'x', 'admin', '{}', 1), ('u_b', 'ben', 'Ben', 'x', 'x', 'member', '{}', 2);
  INSERT INTO connections (user_a, user_b, created_at) VALUES ('u_a', 'u_b', 3);
  INSERT INTO media_objects (media_key, owner_id, kind, mime_type, auth_source, size_bytes, created_at)
    VALUES ('shore.jpg', 'u_a', 'photo', 'image/jpeg', 'bits-camera', 9, 4);
  INSERT INTO posts (id, author_id, type, media_key, created_at) VALUES ('post_1', 'u_a', 'photo', 'shore.jpg', 5);
  INSERT INTO comments (id, post_id, author_id, type, text, created_at) VALUES ('cmt_1', 'post_1', 'u_b', 'text', 'Nice', 6);`;

const FROM: Record<string, string | null> = {
  'an empty folder': null,
  'version 4': V4 + PEOPLE,
  'the version with the new screens': V4 + PEOPLE + EVERYDAY,
  'the version with profile pictures': V4 + PEOPLE + PICTURES,
  'a version with both': V4 + PEOPLE + EVERYDAY + PICTURES,
};

const tablesOf = (db: DatabaseSync) =>
  (db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((t) => t.name);
const rowsOf = (db: DatabaseSync) =>
  Object.fromEntries(tablesOf(db).map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all()]));

/** Everything that matters about the tables. Not the order of the columns: that depends on when they were added. */
function shapeOf(db: DatabaseSync) {
  const oneLine = (sql: unknown) => String(sql).replace(/\s+/g, ' ');
  const tables = tablesOf(db).map((table) => [
    table,
    db.prepare('SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info(?) ORDER BY name').all(table),
    db.prepare('SELECT "table", "from", "to", on_delete FROM pragma_foreign_key_list(?) ORDER BY "from"').all(table),
  ]);
  const others = db
    .prepare("SELECT name, sql FROM sqlite_schema WHERE type IN ('index', 'trigger', 'view') AND sql IS NOT NULL ORDER BY name")
    .all()
    .map(({ name, sql }) => [name, oneLine(sql)]);
  return { tables, others, version: db.prepare('PRAGMA user_version').get() };
}

describe('A database from any version that people or testers have', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-paths-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  /** Opens it with this version, twice, and says what is in it before and after. */
  const upgrade = (from: string) => {
    const home = path.join(dir, from.replace(/\W/g, '-'));
    fs.mkdirSync(home);
    let before: ReturnType<typeof rowsOf> = {};
    if (FROM[from]) {
      const old = new DatabaseSync(path.join(home, 'bits.db'));
      old.exec(`PRAGMA synchronous = OFF; BEGIN; ${FROM[from]} COMMIT;`);
      before = rowsOf(old);
      old.close();
    }
    openBitsDatabase(home).close();
    const db = openBitsDatabase(home);
    const result = { before, after: rowsOf(db), shape: shapeOf(db) };
    db.close();
    return result;
  };

  it.each(Object.keys(FROM))('ends up the same, with everything that was in it: %s', (from) => {
    const fresh = upgrade('an empty folder').shape;
    const { before, after, shape } = from === 'an empty folder' ? { before: {}, after: {}, shape: fresh } : upgrade(from);

    expect(shape).toEqual(fresh);
    expect(shape.version).toEqual({ user_version: 6 }); // above 5, which two different versions were called
    if (from !== 'an empty folder') {
      expect(after.settings_kv).toEqual(
        expect.arrayContaining([expect.objectContaining({ key: 'old_deletions_cleared', value: '1' })])
      );
    }
    for (const [table, rows] of Object.entries(before)) {
      const actual =
        table === 'settings_kv'
          ? after[table].filter((r) => (r as { key?: string }).key !== 'old_deletions_cleared')
          : after[table];
      expect(actual, table).toMatchObject(rows);
    }
  });
});

describe('Going back to the version before, and forward again', () => {
  let w: World;
  beforeEach(async () => {
    w = await World.create();
  });
  afterEach(() => w.close());

  it('keeps the picture, what it belongs to, and what happened in between', async () => {
    const saved = await w
      .call(w.ben, 'put', '/api/profile/avatar')
      .set('Content-Type', 'image/jpeg')
      .set('X-Bits-Save-Id', 'phone-one-1')
      .send(jpeg({ note: 'ben' }))
      .expect(200);
    const post = await w.post(w.ben, { type: 'discussion', text: 'Before' });
    await w.srv.close();

    // Version 4 knows none of the new columns. It writes its number at every start, and these are its own statements
    const old = new DatabaseSync(path.join(w.dir, 'bits.db'));
    old.exec('PRAGMA foreign_keys = ON; PRAGMA user_version = 4;');
    old.prepare('UPDATE users SET display_name = ?, bio = ?, current_vibe = ? WHERE id = ?').run('Ben Meanwhile', 'Hi', '', w.ben.id);
    old
      .prepare(
        `INSERT INTO media_objects (media_key, owner_id, kind, mime_type, auth_source, size_bytes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(`${'0'.repeat(32)}.jpg`, w.ana.id, 'photo', 'image/jpeg', 'bits-camera', 1, 56);
    old.close();

    w.srv = createBitsServer({ dataDir: w.dir, pushOffline: true });
    const now = (await w.call(w.ben, 'get', '/api/profile/avatar').expect(200)).body;
    expect(now).toEqual({ saveId: 'phone-one-1', user: { ...saved.body.user, displayName: 'Ben Meanwhile', initials: 'BM', bio: 'Hi' } });
    const seen = await w.call(w.ana, 'get', now.user.avatarUrl).expect(200);
    expect(seen.body.includes('pixels-ben')).toBe(true);
    expect(await w.feedIds(w.ana)).toContain(post);
    expect(w.srv.db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 6 });
    expect(w.srv.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });
});
