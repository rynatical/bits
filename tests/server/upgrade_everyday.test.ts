import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBitsServer } from '../../server/app.ts';
import { hashSessionToken } from '../../server/auth.ts';
import { openBitsDatabase } from '../../server/db.ts';
import request from 'supertest';

/** The tables this version changes, exactly as version 4 made them, with a little real-looking life in them. */
const V4 = `
  CREATE TABLE users (id TEXT PRIMARY KEY, handle TEXT NOT NULL UNIQUE COLLATE NOCASE, display_name TEXT NOT NULL,
    bio TEXT NOT NULL DEFAULT '', current_vibe TEXT NOT NULL DEFAULT '', avatar_gradient TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL, recovery_code_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member',
    notif_prefs_json TEXT NOT NULL, created_at INTEGER NOT NULL);
  CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_label TEXT NOT NULL DEFAULT 'Mobile Browser', created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL);
  CREATE TABLE posts (id TEXT PRIMARY KEY, author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK (type IN ('photo', 'video', 'discussion', 'video-reply')), text TEXT, caption TEXT,
    media_key TEXT, media_url TEXT, proxy_data_url TEXT, video_key TEXT, video_url TEXT, duration_sec INTEGER,
    voice_memo_json TEXT, video_edit_json TEXT, replying_to_post_id TEXT, replying_to_author_id TEXT, auth_source TEXT,
    size_bytes INTEGER DEFAULT 0, created_at INTEGER NOT NULL);
  CREATE TABLE comments (id TEXT PRIMARY KEY, post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, type TEXT NOT NULL, text TEXT, mentions_json TEXT,
    reply_to_comment_id TEXT, reply_to_name TEXT, audio_json TEXT, gif_json TEXT, created_at INTEGER NOT NULL);
  CREATE TABLE connections (user_a TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_b TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, met_via TEXT NOT NULL DEFAULT 'nfc',
    met_context TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, PRIMARY KEY (user_a, user_b));
  CREATE TABLE push_subscriptions (id TEXT PRIMARY KEY, endpoint TEXT NOT NULL UNIQUE, endpoint_key TEXT NOT NULL,
    p256dh TEXT NOT NULL, auth TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label TEXT NOT NULL, user_agent TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    last_try_at INTEGER, last_ok_at INTEGER, last_error TEXT, last_error_at INTEGER, fails INTEGER NOT NULL DEFAULT 0,
    test_ok_at INTEGER);
  CREATE TABLE daily_prompts (id TEXT PRIMARY KEY, question TEXT NOT NULL, window_minutes INTEGER NOT NULL DEFAULT 10,
    triggered_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
  CREATE TABLE prompt_responses (id TEXT PRIMARY KEY, prompt_id TEXT NOT NULL REFERENCES daily_prompts(id) ON DELETE CASCADE,
    author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, media_type TEXT NOT NULL, media_url TEXT NOT NULL,
    video_url TEXT, duration_sec INTEGER, created_at INTEGER NOT NULL);
  CREATE TABLE prompt_visual_replies (id TEXT PRIMARY KEY,
    response_id TEXT NOT NULL REFERENCES prompt_responses(id) ON DELETE CASCADE,
    author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, media_type TEXT NOT NULL, media_url TEXT NOT NULL,
    video_url TEXT, created_at INTEGER NOT NULL);
  CREATE TABLE notifications (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('comment_reply', 'mention', 'video_reply', 'nfc_connect', 'daily_prompt')),
    actor_id TEXT, target_post_id TEXT, title TEXT NOT NULL, body TEXT NOT NULL, url TEXT NOT NULL DEFAULT '/',
    read_at INTEGER, created_at INTEGER NOT NULL);

  INSERT INTO users (id, handle, display_name, password_hash, recovery_code_hash, role, notif_prefs_json, created_at) VALUES
    ('u_a', 'ana', 'Ana', 'x', 'x', 'admin', '{}', 1), ('u_b', 'ben', 'Ben', 'x', 'x', 'member', '{}', 2);
  INSERT INTO connections VALUES ('u_a', 'u_b', 'nfc', 'Picnic', 3);
  INSERT INTO posts (id, author_id, type, text, created_at) VALUES ('post_1', 'u_a', 'discussion', 'Hello', 10);
  INSERT INTO comments (id, post_id, author_id, type, text, created_at) VALUES
    ('cmt_1', 'post_1', 'u_b', 'text', 'First', 20), ('cmt_2', 'post_1', 'u_b', 'text', 'Second', 30);
  INSERT INTO comments (id, post_id, author_id, type, text, reply_to_comment_id, reply_to_name, created_at) VALUES
    ('cmt_3', 'post_1', 'u_a', 'text', 'Answer', 'cmt_2', 'Ben', 35),
    ('cmt_4', 'post_1', 'u_b', 'text', '@ana Thanks', 'cmt_2', 'Ana', 36);
  INSERT INTO daily_prompts VALUES ('prompt_1', 'Where are you?', 10, 40, 50);
  INSERT INTO prompt_responses VALUES ('pr_1', 'prompt_1', 'u_a', 'photo', '/media/x.jpg', NULL, NULL, 41);
  INSERT INTO prompt_visual_replies VALUES ('pvr_1', 'pr_1', 'u_b', 'photo', '/media/y.jpg', NULL, 42);
  INSERT INTO notifications (id, user_id, kind, actor_id, target_post_id, title, body, created_at) VALUES
    ('ntf_1', 'u_a', 'comment_reply', 'u_b', 'post_1', 'bits', 'Ben commented: "First"', 21),
    ('ntf_2', 'u_a', 'comment_reply', 'u_b', 'post_1', 'bits', 'Ben commented: "Second"', 30),
    ('ntf_3', 'u_a', 'comment_reply', 'u_b', NULL, 'bits', 'Ben sent a photo reply to your Daily Prompt', 43),
    ('ntf_4', 'u_a', 'nfc_connect', 'u_b', NULL, 'bits', 'Ben joined your circle via NFC', 3);
  INSERT INTO push_subscriptions (id, endpoint, endpoint_key, p256dh, auth, user_id, label, created_at, updated_at)
    VALUES ('dev_1', 'https://web.push.apple.com/one', 'k', 'p', 'a', 'u_a', 'phone', 1, 1);
  PRAGMA user_version = 4;
`;

describe('Upgrading a database people already use', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-upgrade-'));
    const db = new DatabaseSync(path.join(dir, 'bits.db'));
    db.exec(`PRAGMA synchronous = OFF; BEGIN; ${V4} COMMIT;`); // in one go, or a busy disk takes many seconds
    for (const person of ['a', 'b']) {
      db.prepare("INSERT INTO sessions VALUES (?, ?, 'Mozilla/5.0 (iPhone; CPU', 1, ?, 1)").run(
        hashSessionToken(`token-${person}`),
        `u_${person}`,
        Date.now() + 60_000
      );
    }
    db.close();
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const dump = (db: DatabaseSync) =>
    Object.fromEntries(
      ['users', 'sessions', 'posts', 'comments', 'push_subscriptions', 'notifications'].map((t) => [
        t,
        db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all(),
      ])
    );

  it('keeps every row, finds out what old notifications were about, and may run any number of times', () => {
    const before = new DatabaseSync(path.join(dir, 'bits.db'));
    const old = dump(before);
    before.close();

    let db = openBitsDatabase(dir);
    const upgraded = dump(db);
    db.close();
    db = openBitsDatabase(dir);
    expect(dump(db)).toEqual(upgraded);

    for (const [table, rows] of Object.entries(old)) {
      expect(upgraded[table]).toHaveLength(rows.length);
      rows.forEach((row, i) => expect(upgraded[table][i]).toMatchObject(row));
    }
    const about = db
      .prepare('SELECT id, target_comment_id AS c, target_response_id AS r, target_reply_id AS v FROM notifications ORDER BY id')
      .all();
    expect(about).toEqual([
      { id: 'ntf_1', c: 'cmt_1', r: null, v: null },
      { id: 'ntf_2', c: 'cmt_2', r: null, v: null },
      { id: 'ntf_3', c: null, r: 'pr_1', v: 'pvr_1' },
      { id: 'ntf_4', c: null, r: null, v: null },
    ]);
    db.close();
  });

  it('leaves no half handle in old notifications, whose quotes were cut after 60 characters', () => {
    const before = new DatabaseSync(path.join(dir, 'bits.db'));
    const texts = [`${'x'.repeat(54)} @quillon tonight`, `${'x'.repeat(30)} @quillon is here, and so is the rest of us`, 'x'.repeat(70), 'Short, by @ana', `${'x'.repeat(36)} https://a.example/@quillon`];
    const add = before.prepare(
      "INSERT INTO notifications (id, user_id, kind, actor_id, target_post_id, title, body, created_at) VALUES (?, 'u_a', 'comment_reply', 'u_b', 'post_1', 'bits', ?, ?)"
    );
    texts.forEach((text, i) => add.run(`old_${i}`, `Ben commented: "${text.slice(0, 60)}"`, 21 + i));
    before.close();

    for (const _ of [1, 2]) {
      const db = openBitsDatabase(dir);
      const bodies = db.prepare("SELECT body FROM notifications WHERE id LIKE 'old%' ORDER BY id").all().map((n) => n.body);
      db.close();
      const [, whole, long, short, link] = texts.map((text) => `Ben commented: "${text.slice(0, 60)}"`);
      expect(bodies).toEqual([`Ben commented: "${'x'.repeat(54)}\u2026"`, whole, long, short, link]);
    }
  });

  it('adds only what is missing, whatever version number another change already wrote', () => {
    const other = new DatabaseSync(path.join(dir, 'bits.db'));
    other.exec('ALTER TABLE users ADD COLUMN avatar_key TEXT; PRAGMA user_version = 9;');
    other.exec('ALTER TABLE posts ADD COLUMN edited_at INTEGER;');
    other.close();

    const db = openBitsDatabase(dir);
    db.prepare('UPDATE posts SET edited_at = 5').run();
    expect(db.prepare('SELECT session_hash FROM push_subscriptions').get()).toEqual({ session_hash: null });
    expect(db.prepare('SELECT avatar_key FROM users').all()).toHaveLength(2);
    db.close();
  });

  it('leaves a database that the version before can write to, and reads what that wrote', async () => {
    // Everything this version keeps in tables and columns of its own
    let db = openBitsDatabase(dir);
    db.exec(`
      INSERT INTO push_dropped VALUES ('k2', 'u_a', 'tablet', ${Date.now()});
      INSERT INTO media_removals VALUES ('${'0'.repeat(32)}.jpg', 1);
      INSERT INTO retired_handles VALUES ('x', 1);
      UPDATE comments SET client_id = 'c', reply_to_target_id = 'cmt_gone', reply_to_author_id = 'u_b' WHERE id = 'cmt_3';
    `);
    db.close();

    // The statements of the version before, word for word
    const before = new DatabaseSync(path.join(dir, 'bits.db'));
    before.exec('PRAGMA foreign_keys = ON');
    const run = (sql: string, ...values: Array<string | number | null>) =>
      expect(Number(before.prepare(sql).run(...values).changes)).toBe(1);
    run(
      `INSERT INTO users (id, handle, display_name, bio, current_vibe, password_hash, recovery_code_hash, role, notif_prefs_json, created_at)
         VALUES (?, ?, ?, '', '', ?, ?, ?, ?, ?)`,
      'u_c', 'cleo', 'Cleo', 'x', 'x', 'member', '{}', 50
    );
    run(
      `INSERT INTO connections (user_a, user_b, met_via, met_context, created_at)
         VALUES (?, ?, 'nfc', ?, ?)
         ON CONFLICT(user_a, user_b) DO NOTHING`,
      'u_a', 'u_c', 'Here', 51
    );
    run(
      `INSERT INTO nfc_invites (code, creator_user_id, label, uses, max_uses, expires_at, created_at)
       VALUES (?, ?, ?, 0, 25, ?, ?)`,
      'code', 'u_a', 'Picnic', Date.now() + 60_000, 52
    );
    run(
      `INSERT INTO posts
       (id, author_id, type, text, caption, media_key, media_url, proxy_data_url, video_key, video_url, duration_sec, voice_memo_json, video_edit_json, replying_to_post_id, replying_to_author_id, auth_source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      'post_2', 'u_c', 'discussion', 'Back on the old one', null, null, null, null, null, null, null, null, null, null, null, null, 53
    );
    run(
      `INSERT INTO comments (id, post_id, author_id, type, text, mentions_json, reply_to_comment_id, reply_to_name, audio_json, gif_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      'cmt_5', 'post_1', 'u_c', 'text', '@ana Me too', '["ana"]', 'cmt_2', 'Ana', null, null, 54
    );
    run(
      `INSERT INTO push_subscriptions
         (id, endpoint, endpoint_key, p256dh, auth, user_id, label, user_agent, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      'dev_2', 'https://web.push.apple.com/two', 'k2', 'p', 'a', 'u_a', 'tablet', '', 55, 55
    );
    run(
      `INSERT INTO prompt_visual_replies (id, response_id, author_id, media_type, media_url, video_url, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      'pvr_2', 'pr_1', 'u_c', 'photo', '/media/z.jpg', null, 56
    );
    run(
      `INSERT INTO notifications (id, user_id, kind, actor_id, target_post_id, title, body, url, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      'ntf_5', 'u_a', 'comment_reply', 'u_c', 'post_1', 'bits', 'Cleo commented: "@ana Me too"', '/', 54
    );
    run(
      `INSERT INTO media_objects (media_key, owner_id, kind, mime_type, auth_source, size_bytes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      'z.jpg', 'u_c', 'photo', 'image/jpeg', 'bits-camera', 1, 56
    );
    before.close();

    const srv = createBitsServer({ dataDir: dir, pushOffline: true });
    try {
      const get = async (url: string) => (await request(srv.app).get(url).set('Cookie', 'bits_session=token-a').expect(200)).body;
      const { comments } = await get('/api/posts/post_1/comments');
      expect(comments.slice(2).map((c: { replyTo: unknown }) => c.replyTo)).toEqual([
        { kind: 'deleted' },
        { kind: 'visible', commentId: 'cmt_3', authorId: 'u_a' },
        { kind: 'visible', commentId: 'cmt_3', authorId: 'u_a' },
      ]);
      expect((await get('/api/notifications')).notifications[0]).toMatchObject({ id: 'ntf_5', targetCommentId: 'cmt_5' });
      expect((await get('/api/feed')).posts.map((p: { id: string }) => p.id)).toEqual(['post_2', 'post_1']);
      expect((await get('/api/push/devices')).devices.map((d: { label: string }) => d.label).sort()).toEqual(['phone', 'tablet']);
      expect(srv.db.prepare('SELECT COUNT(*) AS c FROM push_dropped').get()).toEqual({ c: 0 }); // it is back
      expect(srv.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      await srv.close();
    }
  });

  it('works for a person who was signed in all along', async () => {
    const srv = createBitsServer({ dataDir: dir, pushOffline: true });
    try {
      const as = (req: request.Test) => req.set('Cookie', 'bits_session=token-a');
      const list = await as(request(srv.app).get('/api/notifications')).expect(200);
      expect(list.body.notifications.map((n: { url: string }) => n.url)).toEqual([
        '/prompt?answer=pr_1&reply=pvr_1',
        '/post/post_1?comment=cmt_2',
        '/post/post_1?comment=cmt_1',
        '/friend/u_b',
      ]);
      // New posts of friends are on without anybody having to switch them on
      const prefs = await as(request(srv.app).get('/api/notifications/prefs')).expect(200);
      expect(prefs.body).toMatchObject({ prefs: { newPosts: true }, postsOffFor: [] });
      // Replies from before only point to the top comment, which is not always the one they answer
      const old = await as(request(srv.app).get('/api/posts/post_1/comments')).expect(200);
      expect(old.body.comments.map((c: { replyTo: unknown }) => c.replyTo)).toEqual([
        undefined,
        undefined,
        { kind: 'visible', commentId: 'cmt_2', authorId: 'u_b' },
        { kind: 'visible', commentId: 'cmt_3', authorId: 'u_a' },
      ]);
      await as(request(srv.app).delete('/api/posts/post_1/comments/cmt_1')).expect(403); // Ben wrote it
      await request(srv.app)
        .delete('/api/posts/post_1/comments/cmt_1')
        .set('Cookie', 'bits_session=token-b')
        .expect(200);
      const after = await as(request(srv.app).get('/api/notifications')).expect(200);
      expect(after.body.notifications.map((n: { id: string }) => n.id)).toEqual(['ntf_3', 'ntf_2', 'ntf_4']);
      await as(request(srv.app).delete('/api/posts/post_1')).expect(200);
      expect(srv.db.prepare('SELECT COUNT(*) AS c FROM comments').get()).toEqual({ c: 0 });
    } finally {
      await srv.close();
    }
  });
});
