import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { kindOf } from './errorLog.ts';
import { findWritten } from './handles.ts';
import { startOf } from './textLimits.ts';

export interface NotificationPrefs {
  replies: boolean;
  mentions: boolean;
  videoReplies: boolean;
  nfcConnects: boolean;
  dailyPrompt: boolean;
  newPosts: boolean;
}

export const DEFAULT_NOTIF_PREFS: NotificationPrefs = {
  replies: true,
  mentions: true,
  videoReplies: true,
  nfcConnects: true,
  dailyPrompt: true,
  newPosts: true,
};

export function parseNotifPrefs(raw: string | null | undefined): NotificationPrefs {
  if (!raw) return { ...DEFAULT_NOTIF_PREFS };
  try {
    const parsed = JSON.parse(raw) as Partial<NotificationPrefs>;
    return {
      replies: parsed.replies ?? true,
      mentions: parsed.mentions ?? true,
      videoReplies: parsed.videoReplies ?? true,
      nfcConnects: parsed.nfcConnects ?? true,
      dailyPrompt: parsed.dailyPrompt ?? true,
      newPosts: parsed.newPosts ?? true,
    };
  } catch {
    return { ...DEFAULT_NOTIF_PREFS };
  }
}

/**
 * Opens SQLite in WAL mode with strictly forward-additive migrations (GC Hub rollback-safe pattern).
 */
export function openBitsDatabase(dataDir: string): DatabaseSync {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'bits.db');
  const db = new DatabaseSync(dbPath);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    PRAGMA synchronous = NORMAL;
    -- What is deleted is overwritten. Otherwise it stays in the file, and in every backup of it.
    PRAGMA secure_delete = ON;

    CREATE TABLE IF NOT EXISTS settings_kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      handle TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      bio TEXT NOT NULL DEFAULT '',
      current_vibe TEXT NOT NULL DEFAULT '',
      avatar_gradient TEXT NOT NULL DEFAULT 'linear-gradient(135deg, #27272A 0%, #3F3F46 100%)',
      password_hash TEXT NOT NULL,
      recovery_code_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member',
      notif_prefs_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      avatar_key TEXT -- media_objects key of the profile picture; NULL shows initials
    );

    -- A new recovery code until somebody says that they saved it. Until then the one before works as well.
    CREATE TABLE IF NOT EXISTS unsaved_recovery_codes (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      code_hash TEXT NOT NULL
    );
    -- A trigger, so that it also holds while an older version of bits runs on this database
    CREATE TRIGGER IF NOT EXISTS recovery_code_changed AFTER UPDATE OF recovery_code_hash ON users
    BEGIN
      DELETE FROM unsaved_recovery_codes WHERE user_id = NEW.id;
    END;

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_label TEXT NOT NULL DEFAULT 'Mobile Browser',
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

    -- Strictly mutual 1-to-1 circle connections (ordered user_a < user_b so never duplicated)
    CREATE TABLE IF NOT EXISTS connections (
      user_a TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_b TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      met_via TEXT NOT NULL DEFAULT 'nfc',
      met_context TEXT NOT NULL DEFAULT 'Connected in person via NFC',
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_a, user_b)
    );
    CREATE INDEX IF NOT EXISTS idx_connections_b ON connections(user_b);

    -- When two people stopped being friends: invites made before that no longer connect them
    CREATE TABLE IF NOT EXISTS connection_removals (
      user_a TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_b TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      removed_at INTEGER NOT NULL,
      PRIMARY KEY (user_a, user_b)
    );

    -- Friends whose new posts somebody does not want to be notified about. No row means on.
    CREATE TABLE IF NOT EXISTS muted_posters (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      friend_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (user_id, friend_id)
    );

    -- Files of things that were deleted, until they are off the disk. Written together with the
    -- deletion itself, so that nothing stays behind when bits stops in between.
    CREATE TABLE IF NOT EXISTS media_removals (
      media_key TEXT PRIMARY KEY,
      queued_at INTEGER NOT NULL
    );

    -- Handles of deleted accounts, hashed. Nobody gets them again: old texts would name a stranger.
    CREATE TABLE IF NOT EXISTS retired_handles (
      handle_hash TEXT PRIMARY KEY,
      retired_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS nfc_invites (
      code TEXT PRIMARY KEY,
      creator_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label TEXT NOT NULL DEFAULT 'In-person NFC tap',
      uses INTEGER NOT NULL DEFAULT 0,
      max_uses INTEGER NOT NULL DEFAULT 25,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS media_objects (
      media_key TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('photo', 'video', 'audio')),
      mime_type TEXT NOT NULL,
      auth_source TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      client_id TEXT -- made up by the phone for one save of a profile picture, to recognise it by
    );
    CREATE INDEX IF NOT EXISTS idx_media_owner ON media_objects(owner_id);

    CREATE TABLE IF NOT EXISTS posts (
      id TEXT PRIMARY KEY,
      author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('photo', 'video', 'discussion', 'video-reply')),
      text TEXT,
      caption TEXT,
      media_key TEXT,
      media_url TEXT,
      proxy_data_url TEXT,
      video_key TEXT,
      video_url TEXT,
      duration_sec INTEGER,
      voice_memo_json TEXT,
      video_edit_json TEXT,
      replying_to_post_id TEXT,
      replying_to_author_id TEXT,
      auth_source TEXT,
      size_bytes INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_posts_created ON posts(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_posts_author ON posts(author_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY,
      post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('text', 'audio', 'gif')),
      text TEXT,
      mentions_json TEXT,
      reply_to_comment_id TEXT,
      reply_to_name TEXT,
      audio_json TEXT,
      gif_json TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS daily_prompts (
      id TEXT PRIMARY KEY,
      question TEXT NOT NULL,
      window_minutes INTEGER NOT NULL DEFAULT 10,
      triggered_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS prompt_responses (
      id TEXT PRIMARY KEY,
      prompt_id TEXT NOT NULL REFERENCES daily_prompts(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      media_type TEXT NOT NULL CHECK (media_type IN ('photo', 'video')),
      media_url TEXT NOT NULL,
      video_url TEXT,
      duration_sec INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_prompt_resp_prompt ON prompt_responses(prompt_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS prompt_visual_replies (
      id TEXT PRIMARY KEY,
      response_id TEXT NOT NULL REFERENCES prompt_responses(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      media_type TEXT NOT NULL CHECK (media_type IN ('photo', 'video')),
      media_url TEXT NOT NULL,
      video_url TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id TEXT PRIMARY KEY,
      endpoint TEXT NOT NULL UNIQUE,
      endpoint_key TEXT NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      user_agent TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_try_at INTEGER,
      last_ok_at INTEGER,
      last_error TEXT,
      last_error_at INTEGER,
      fails INTEGER NOT NULL DEFAULT 0,
      test_ok_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(user_id);

    -- Phones whose notifications ended with a sign-out, while nobody turned them off there. The app
    -- turns them on again when this account is signed in on that phone. Only a note: nothing is sent.
    CREATE TABLE IF NOT EXISTS push_dropped (
      endpoint_key TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      dropped_at INTEGER NOT NULL
    );
    -- A trigger, so that it also holds while an older version of bits runs on this database
    CREATE TRIGGER IF NOT EXISTS push_is_back AFTER INSERT ON push_subscriptions
    BEGIN
      DELETE FROM push_dropped WHERE endpoint_key = NEW.endpoint_key;
    END;

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('comment_reply', 'mention', 'video_reply', 'nfc_connect', 'daily_prompt')),
      actor_id TEXT,
      target_post_id TEXT,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      url TEXT NOT NULL DEFAULT '/',
      read_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_notifs_user ON notifications(user_id, created_at DESC);

    -- TestFlight / Launch Waitlist (remembers Apple ID email + every friend who tapped them in via NFC!)
    CREATE TABLE IF NOT EXISTS waitlist_signups (
      id TEXT PRIMARY KEY,
      apple_id_email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL DEFAULT '',
      device_type TEXT NOT NULL DEFAULT 'ios' CHECK (device_type IN ('ios', 'android')),
      claim_token_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'invited', 'joined')),
      joined_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_waitlist_claim ON waitlist_signups(claim_token_hash);

    CREATE TABLE IF NOT EXISTS waitlist_referrals (
      waitlist_id TEXT NOT NULL REFERENCES waitlist_signups(id) ON DELETE CASCADE,
      inviter_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      invite_code TEXT NOT NULL,
      met_context TEXT NOT NULL DEFAULT 'Tapped in person via NFC',
      created_at INTEGER NOT NULL,
      claim_token_hash TEXT, -- held by the phone that presented this inviter's invite; NULL once used
      PRIMARY KEY (waitlist_id, inviter_user_id)
    );

    -- Custom looping GIFs clipped from friends' or your own videos, usable in comments and replies
    CREATE TABLE IF NOT EXISTS saved_gifs (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      media_key TEXT NOT NULL,
      poster_key TEXT,
      source_post_id TEXT REFERENCES posts(id) ON DELETE SET NULL,
      width INTEGER NOT NULL DEFAULT 320,
      height INTEGER NOT NULL DEFAULT 240,
      title TEXT NOT NULL DEFAULT 'Clip GIF',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_saved_gifs_owner ON saved_gifs(owner_id, created_at DESC);
  `);

  const referralColumns = db.prepare("SELECT name FROM pragma_table_info('waitlist_referrals')").all() as {
    name: string;
  }[];
  if (!referralColumns.some((c) => c.name === 'claim_token_hash')) {
    db.exec('ALTER TABLE waitlist_referrals ADD COLUMN claim_token_hash TEXT;');
  }
  addNewColumns(db);

  db.exec('PRAGMA user_version = 6;'); // 5 was two different things while this was being built
  clearOldDeletions(db, dataDir);
  emptyWal(db);
  return db;
}

/**
 * Writes the database anew, once, without what was deleted before bits overwrote that. SQLite does all of it
 * or nothing, also when bits is killed meanwhile. What did not work out is tried again at the next start.
 */
function clearOldDeletions(db: DatabaseSync, dataDir: string) {
  const DONE = 'old_deletions_cleared';
  if (db.prepare('SELECT 1 FROM settings_kv WHERE key = ?').get(DONE)) return;
  try {
    const { bytes } = db.prepare('SELECT page_count * page_size AS bytes FROM pragma_page_count, pragma_page_size').get() as {
      bytes: number;
    };
    const { bavail, bsize } = fs.statfsSync(dataDir);
    if (bavail * bsize < 3 * bytes) {
      console.error('[bits] Not enough free space to clear away what was deleted earlier. The next start tries again.');
      return;
    }
    const started = Date.now();
    db.exec('VACUUM');
    db.prepare('INSERT OR REPLACE INTO settings_kv (key, value, updated_at) VALUES (?, ?, ?)').run(DONE, '1', Date.now());
    if (bytes > 1_000_000) console.log(`[bits] Cleared away what was deleted earlier, in ${Date.now() - started} ms`);
  } catch (err) {
    console.error(`[bits] Could not clear away what was deleted earlier. The next start tries again: ${kindOf(err)}`);
  }
}

/**
 * Moves what was written into the database file and empties the file next to it, which still has the words
 * from before. While a backup reads, that has to wait for the next time: nobody should wait for this.
 */
export function emptyWal(db: DatabaseSync) {
  db.exec('PRAGMA busy_timeout = 0;');
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch (err) {
    console.error(`[bits] Could not empty the log of the database, will try again: ${kindOf(err)}`);
  } finally {
    db.exec('PRAGMA busy_timeout = 5000;');
  }
}

/** Columns added after version 4. Each is added only when missing, so this may run on every start. */
function addNewColumns(db: DatabaseSync) {
  const added: Array<[table: string, column: string, type: string]> = [
    ['users', 'avatar_key', 'TEXT'],
    ['media_objects', 'client_id', 'TEXT'],
    ['posts', 'edited_at', 'INTEGER'],
    // Timed video subtitles generated lazily in the background: NULL = waiting, '[]' = no speech
    ['posts', 'subtitles_json', 'TEXT'],
    // Made up by the phone for one send, so that repeating the send does not post twice
    ['posts', 'client_id', 'TEXT'],
    ['comments', 'client_id', 'TEXT'],
    ['prompt_visual_replies', 'client_id', 'TEXT'],
    // The comment that was answered; reply_to_comment_id is the top comment of that conversation
    ['comments', 'reply_to_target_id', 'TEXT'],
    // Who wrote it, kept once that comment is deleted: only their friends may know that it was there
    ['comments', 'reply_to_author_id', 'TEXT'],
    ['notifications', 'target_comment_id', 'TEXT'],
    ['notifications', 'target_response_id', 'TEXT'],
    ['notifications', 'target_reply_id', 'TEXT'],
    // The sign-in that turned these notifications on; signing that device out ends them
    ['push_subscriptions', 'session_hash', 'TEXT'],
  ];
  for (const [table, column, type] of added) {
    if (!db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type};`);
    }
  }
  for (const table of ['posts', 'comments', 'prompt_visual_replies']) {
    db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_${table}_client ON ${table}(author_id, client_id) WHERE client_id IS NOT NULL;`
    );
  }

  // The quotes in older notifications were cut after 60 characters, also through a handle, and half of one
  // can be neither recognised nor hidden
  const old = db
    .prepare("SELECT id, body FROM notifications WHERE target_comment_id IS NULL AND kind = 'comment_reply'")
    .all() as Array<{ id: string; body: string }>;
  for (const { id, body } of old) {
    const [, start, quote] = /^(.* commented: ")(.{60})"$/s.exec(body) ?? [];
    if (!quote || !findWritten(quote).some(({ kind, end }) => kind === 'mention' && end === quote.length)) continue;
    db.prepare('UPDATE notifications SET body = ? WHERE id = ?').run(`${start}${startOf(`${quote}…`, 60)}"`, id);
  }

  // Older notifications did not say which comment or prompt reply they were about. The one written
  // just before the notification is it.
  db.exec(`
    UPDATE notifications SET target_comment_id = (
      SELECT c.id FROM comments c
      WHERE c.post_id = notifications.target_post_id AND c.author_id = notifications.actor_id
        AND c.created_at <= notifications.created_at
      ORDER BY c.created_at DESC LIMIT 1)
    WHERE target_comment_id IS NULL AND target_post_id IS NOT NULL AND kind IN ('comment_reply', 'mention');

    UPDATE notifications SET (target_reply_id, target_response_id) = (
      SELECT v.id, v.response_id FROM prompt_visual_replies v
      JOIN prompt_responses r ON r.id = v.response_id
      WHERE v.author_id = notifications.actor_id AND r.author_id = notifications.user_id
        AND v.created_at <= notifications.created_at
      ORDER BY v.created_at DESC LIMIT 1)
    WHERE target_reply_id IS NULL AND target_post_id IS NULL AND kind = 'comment_reply';
  `);
}

/** Runs `work` so that either all of its changes are kept or none. */
export function inTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function checkpointAndCloseDatabase(db: DatabaseSync) {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // non-fatal if already closed or read-only
  }
  try {
    db.close();
  } catch {
    // already closed
  }
}

export function orderedPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

export function areConnected(db: DatabaseSync, userA: string, userB: string): boolean {
  if (userA === userB) return true;
  const [x, y] = orderedPair(userA, userB);
  const row = db
    .prepare('SELECT 1 FROM connections WHERE user_a = ? AND user_b = ?')
    .get(x, y);
  return Boolean(row);
}

export function getCircleIds(db: DatabaseSync, userId: string): string[] {
  const rows = db
    .prepare(
      'SELECT CASE WHEN user_a = ? THEN user_b ELSE user_a END AS friend_id FROM connections WHERE user_a = ? OR user_b = ?'
    )
    .all(userId, userId, userId) as { friend_id: string }[];
  return rows.map((r) => r.friend_id);
}
