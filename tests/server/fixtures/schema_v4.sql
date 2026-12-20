-- What version 4 (the version before this one) makes of an empty folder, as its own code wrote it.
CREATE TABLE comments (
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
CREATE TABLE connections (
      user_a TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_b TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      met_via TEXT NOT NULL DEFAULT 'nfc',
      met_context TEXT NOT NULL DEFAULT 'Connected in person via NFC',
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_a, user_b)
    );
CREATE TABLE daily_prompts (
      id TEXT PRIMARY KEY,
      question TEXT NOT NULL,
      window_minutes INTEGER NOT NULL DEFAULT 10,
      triggered_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
CREATE TABLE media_objects (
      media_key TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('photo', 'video', 'audio')),
      mime_type TEXT NOT NULL,
      auth_source TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
CREATE TABLE nfc_invites (
      code TEXT PRIMARY KEY,
      creator_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label TEXT NOT NULL DEFAULT 'In-person NFC tap',
      uses INTEGER NOT NULL DEFAULT 0,
      max_uses INTEGER NOT NULL DEFAULT 25,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
CREATE TABLE notifications (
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
CREATE TABLE posts (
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
CREATE TABLE prompt_responses (
      id TEXT PRIMARY KEY,
      prompt_id TEXT NOT NULL REFERENCES daily_prompts(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      media_type TEXT NOT NULL CHECK (media_type IN ('photo', 'video')),
      media_url TEXT NOT NULL,
      video_url TEXT,
      duration_sec INTEGER,
      created_at INTEGER NOT NULL
    );
CREATE TABLE prompt_visual_replies (
      id TEXT PRIMARY KEY,
      response_id TEXT NOT NULL REFERENCES prompt_responses(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      media_type TEXT NOT NULL CHECK (media_type IN ('photo', 'video')),
      media_url TEXT NOT NULL,
      video_url TEXT,
      created_at INTEGER NOT NULL
    );
CREATE TABLE push_subscriptions (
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
CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_label TEXT NOT NULL DEFAULT 'Mobile Browser',
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL
    );
CREATE TABLE settings_kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
CREATE TABLE users (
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
      created_at INTEGER NOT NULL
    );
CREATE TABLE waitlist_referrals (
      waitlist_id TEXT NOT NULL REFERENCES waitlist_signups(id) ON DELETE CASCADE,
      inviter_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      invite_code TEXT NOT NULL,
      met_context TEXT NOT NULL DEFAULT 'Tapped in person via NFC',
      created_at INTEGER NOT NULL,
      claim_token_hash TEXT, -- held by the phone that presented this inviter's invite; NULL once used
      PRIMARY KEY (waitlist_id, inviter_user_id)
    );
CREATE TABLE waitlist_signups (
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
CREATE INDEX idx_comments_post ON comments(post_id, created_at ASC);
CREATE INDEX idx_connections_b ON connections(user_b);
CREATE INDEX idx_media_owner ON media_objects(owner_id);
CREATE INDEX idx_notifs_user ON notifications(user_id, created_at DESC);
CREATE INDEX idx_posts_author ON posts(author_id, created_at DESC);
CREATE INDEX idx_posts_created ON posts(created_at DESC);
CREATE INDEX idx_prompt_resp_prompt ON prompt_responses(prompt_id, created_at DESC);
CREATE INDEX idx_push_user ON push_subscriptions(user_id);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_waitlist_claim ON waitlist_signups(claim_token_hash);
PRAGMA user_version = 4;
