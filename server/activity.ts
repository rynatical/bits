import type { Express, RequestHandler } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { AuthedRequest } from './app.ts';
import { getCircleIds } from './db.ts';
import { asTyped, circleWithSelf, readerFor, type Reader } from './handles.ts';
import { startOf } from './textLimits.ts';

export interface NotificationTarget {
  kind: string;
  actorId?: string | null;
  targetPostId?: string | null;
  targetCommentId?: string | null;
  targetResponseId?: string | null;
  targetReplyId?: string | null;
}

/** Where a notification leads, in the list and when a push is tapped. */
export function notificationPath(about: NotificationTarget): string {
  const { kind, actorId, targetPostId, targetCommentId, targetResponseId, targetReplyId } = about;
  if (targetPostId) return `/post/${targetPostId}${targetCommentId ? `?comment=${targetCommentId}` : ''}`;
  if (kind === 'nfc_connect' && actorId) return `/friend/${actorId}`;
  if (targetResponseId && targetReplyId) return `/prompt?answer=${targetResponseId}&reply=${targetReplyId}`;
  return '/prompt';
}

/** More than this nobody scrolls through. What is older is neither shown nor counted. */
const NEWEST = 'ORDER BY n.created_at DESC, n.rowid DESC LIMIT 40';

/**
 * Only what can still be opened: not what was deleted, not people who are no longer friends, not
 * replies the next Daily Prompt has cleared away, and of the prompts only the latest.
 */
function visibleNotifications(db: DatabaseSync, userId: string): { where: string; params: string[] } {
  const friends = getCircleIds(db, userId);
  const circle = `(${['?', ...friends.map(() => '?')].join(',')})`;
  const ids = [userId, ...friends];
  return {
    where: `n.user_id = ?
      AND (n.actor_id IS NULL OR n.actor_id IN ${circle})
      AND (n.target_post_id IS NULL
        OR EXISTS (SELECT 1 FROM posts p WHERE p.id = n.target_post_id AND p.author_id IN ${circle}))
      AND (n.target_comment_id IS NULL OR EXISTS (SELECT 1 FROM comments c WHERE c.id = n.target_comment_id))
      AND (n.kind <> 'comment_reply' OR n.target_post_id IS NOT NULL
        OR EXISTS (SELECT 1 FROM prompt_visual_replies v WHERE v.id = n.target_reply_id))
      AND (n.kind <> 'daily_prompt' OR n.id = (
        SELECT id FROM notifications WHERE user_id = ? AND kind = 'daily_prompt'
        ORDER BY created_at DESC, rowid DESC LIMIT 1))`,
    params: [userId, ...ids, ...ids, userId],
  };
}

/** Asked again right before each send: a push cannot be taken back once it is on a phone. */
export function isStillVisible(db: DatabaseSync, userId: string, notificationId: string): boolean {
  const { where, params } = visibleNotifications(db, userId);
  return Boolean(db.prepare(`SELECT 1 FROM notifications n WHERE ${where} AND n.id = ?`).get(...params, notificationId));
}

export function countUnread(db: DatabaseSync, userId: string): number {
  const { where, params } = visibleNotifications(db, userId);
  const row = db
    .prepare(`SELECT COUNT(*) AS c FROM (SELECT n.read_at FROM notifications n WHERE ${where} ${NEWEST}) WHERE read_at IS NULL`)
    .get(...params) as { c: number };
  return row.c;
}

/** Answering the prompt is better than reading about it. */
export function markPromptSeen(db: DatabaseSync, userId: string) {
  db.prepare(
    "UPDATE notifications SET read_at = ? WHERE user_id = ? AND kind = 'daily_prompt' AND read_at IS NULL"
  ).run(Date.now(), userId);
}

function defaultPostLabel(postType: string): string {
  if (postType === 'video' || postType === 'video-reply') return 'Video';
  if (postType === 'photo') return 'Photo';
  return 'Talk';
}

function postSnippet(
  postType: string,
  text: string | null,
  caption: string | null,
  read: Reader
): string {
  const raw = text ?? caption;
  if (raw && raw.trim()) return startOf(read(raw).trim(), 72);
  return defaultPostLabel(postType);
}

function mediaUrlOf(url: unknown, key: unknown): string | undefined {
  if (typeof url === 'string' && url) return url;
  if (typeof key === 'string' && key) return `/media/${key}`;
  return undefined;
}

/**
 * Builds the chronological group-chat Activity stream for a user:
 * - Recent circle posts (friends on left, you on right)
 * - Recent circle comments as iMessage-style inline replies referencing their post / parent comment
 * - Circle milestones (NFC connects, Daily Prompt drops, prompt visual replies)
 * Strictly restricted to `circleWithSelf` with all stranger handles and targets redacted.
 */
function buildActivityTimeline(
  db: DatabaseSync,
  myId: string,
  notifRows: Record<string, any>[],
  read: Reader
) {
  const visible = circleWithSelf(db, myId);
  const visibleIds = [...visible];
  const placeholders = visibleIds.map(() => '?').join(',');
  const readFrom = (authorId: string): Reader => (authorId === myId ? asTyped : read);

  const unreadCommentIds = new Set<string>();
  const unreadPostIds = new Set<string>();
  for (const r of notifRows) {
    if (r.read_at !== null) continue;
    if (typeof r.target_comment_id === 'string' && r.target_comment_id) {
      unreadCommentIds.add(r.target_comment_id);
    } else if (typeof r.target_post_id === 'string' && r.target_post_id) {
      unreadPostIds.add(r.target_post_id);
    }
  }

  const entries: Array<Record<string, unknown> & { createdAt: number; id: string }> = [];

  // 1. Recent circle posts (friends + you)
  const postRows = db
    .prepare(
      `SELECT p.id, p.author_id, p.type, p.text, p.caption, p.media_key, p.media_url, p.proxy_data_url,
              p.video_key, p.video_url, p.duration_sec, p.voice_memo_json,
              p.replying_to_post_id, p.replying_to_author_id, p.created_at
       FROM posts p
       WHERE p.author_id IN (${placeholders})
       ORDER BY p.created_at DESC
       LIMIT 35`
    )
    .all(...visibleIds) as Record<string, any>[];

  const commentCountStmt = db.prepare(
    `SELECT COUNT(*) AS c FROM comments WHERE post_id = ? AND author_id IN (${placeholders})`
  );
  const origPostStmt = db.prepare(
    `SELECT id, author_id, type, text, caption, media_key, media_url, proxy_data_url
     FROM posts WHERE id = ?`
  );

  for (const p of postRows) {
    const authorId = String(p.author_id);
    const authorRead = readFrom(authorId);
    const createdAt = Number(p.created_at);

    let hasVoiceMemo = false;
    let voiceDurationSec: number | undefined;
    if (typeof p.voice_memo_json === 'string' && p.voice_memo_json) {
      try {
        const vm = JSON.parse(p.voice_memo_json) as { audioUrl?: unknown; durationSec?: unknown };
        if (typeof vm.audioUrl === 'string' && vm.audioUrl) {
          hasVoiceMemo = true;
          if (typeof vm.durationSec === 'number') voiceDurationSec = vm.durationSec;
        }
      } catch {
        // ignore malformed memo JSON
      }
    }

    let replyTo: Record<string, unknown> | undefined;
    if (typeof p.replying_to_post_id === 'string' && p.replying_to_post_id) {
      const origAuthorId = typeof p.replying_to_author_id === 'string' ? p.replying_to_author_id : null;
      if (origAuthorId && visible.has(origAuthorId)) {
        const orig = origPostStmt.get(p.replying_to_post_id) as Record<string, any> | undefined;
        if (orig && visible.has(String(orig.author_id))) {
          replyTo = {
            postId: String(orig.id),
            postAuthorId: String(orig.author_id),
            postType: String(orig.type),
            thumbUrl: mediaUrlOf(orig.media_url, orig.media_key),
            proxyDataUrl: typeof orig.proxy_data_url === 'string' ? orig.proxy_data_url : undefined,
            snippet: postSnippet(String(orig.type), orig.text, orig.caption, readFrom(String(orig.author_id))),
          };
        } else {
          replyTo = {
            postId: '',
            postType: 'video',
            snippet: 'a deleted bit',
            hidden: true,
          };
        }
      } else {
        // Never leak identity or content of non-circle posters
        replyTo = {
          postId: '',
          postType: 'video',
          snippet: 'someone',
          hidden: true,
        };
      }
    }

    const cnt = commentCountStmt.get(p.id, ...visibleIds) as { c: number };

    entries.push({
      kind: 'post',
      id: `tl_post_${p.id}`,
      postId: String(p.id),
      authorId,
      isYou: authorId === myId,
      postType: String(p.type),
      mediaUrl: mediaUrlOf(p.media_url, p.media_key),
      proxyDataUrl: typeof p.proxy_data_url === 'string' ? p.proxy_data_url : undefined,
      videoUrl: mediaUrlOf(p.video_url, p.video_key),
      durationSec: typeof p.duration_sec === 'number' ? p.duration_sec : undefined,
      text: typeof p.text === 'string' && p.text ? startOf(authorRead(p.text), 180) : undefined,
      caption: typeof p.caption === 'string' && p.caption ? startOf(authorRead(p.caption), 120) : undefined,
      hasVoiceMemo: hasVoiceMemo || undefined,
      voiceDurationSec,
      replyTo,
      commentCount: Number(cnt?.c ?? 0),
      url: `/post/${p.id}`,
      createdAt,
      isUnread: unreadPostIds.has(String(p.id)),
    });
  }

  // 2. Recent circle comments on circle posts (rendered as iMessage-style inline replies!)
  const commentRows = db
    .prepare(
      `SELECT c.id, c.post_id, c.author_id, c.type, c.text, c.audio_json, c.gif_json,
              c.reply_to_target_id, c.reply_to_comment_id, c.reply_to_author_id, c.created_at,
              p.author_id AS post_author_id, p.type AS post_type, p.text AS post_text, p.caption AS post_caption,
              p.media_key AS post_media_key, p.media_url AS post_media_url, p.proxy_data_url AS post_proxy_data_url
       FROM comments c
       JOIN posts p ON p.id = c.post_id
       WHERE c.author_id IN (${placeholders}) AND p.author_id IN (${placeholders})
       ORDER BY c.created_at DESC
       LIMIT 45`
    )
    .all(...visibleIds, ...visibleIds) as Record<string, any>[];

  const parentCommentStmt = db.prepare(
    `SELECT id, author_id, type, text FROM comments WHERE id = ?`
  );

  for (const c of commentRows) {
    const authorId = String(c.author_id);
    const postAuthorId = String(c.post_author_id);
    const authorRead = readFrom(authorId);
    const postRead = readFrom(postAuthorId);

    let audioDurationSec: number | undefined;
    if (c.type === 'audio' && typeof c.audio_json === 'string' && c.audio_json) {
      try {
        const audio = JSON.parse(c.audio_json) as { durationSec?: unknown };
        if (typeof audio.durationSec === 'number') audioDurationSec = audio.durationSec;
      } catch {
        // ignore
      }
    }

    let gif: Record<string, unknown> | undefined;
    if (c.type === 'gif' && typeof c.gif_json === 'string' && c.gif_json) {
      try {
        const raw = JSON.parse(c.gif_json) as Record<string, unknown>;
        if (typeof raw.id === 'string' && (raw.provider === 'giphy' || raw.provider === 'klipy' || raw.provider === 'bits')) {
          gif = {
            provider: raw.provider,
            id: raw.id,
            mp4Url: typeof raw.mp4Url === 'string' ? raw.mp4Url : undefined,
            webpUrl: typeof raw.webpUrl === 'string' ? raw.webpUrl : undefined,
            width: typeof raw.width === 'number' ? raw.width : 240,
            height: typeof raw.height === 'number' ? raw.height : 180,
            title: typeof raw.title === 'string' ? authorRead(raw.title) : 'GIF',
          };
        }
      } catch {
        // ignore
      }
    }

    let parentAuthorId: string | undefined;
    let parentSnippet: string | undefined;
    const parentId =
      (typeof c.reply_to_target_id === 'string' && c.reply_to_target_id) ||
      (typeof c.reply_to_comment_id === 'string' && c.reply_to_comment_id) ||
      null;
    if (parentId) {
      const parent = parentCommentStmt.get(parentId) as Record<string, any> | undefined;
      if (parent && visible.has(String(parent.author_id))) {
        parentAuthorId = String(parent.author_id);
        parentSnippet =
          parent.type === 'text' && typeof parent.text === 'string' && parent.text.trim()
            ? startOf(readFrom(parentAuthorId)(parent.text).trim(), 64)
            : parent.type === 'audio'
              ? 'Voice note'
              : 'GIF';
      }
    }

    entries.push({
      kind: 'comment',
      id: `tl_cmt_${c.id}`,
      commentId: String(c.id),
      postId: String(c.post_id),
      authorId,
      isYou: authorId === myId,
      commentType: String(c.type),
      text: typeof c.text === 'string' && c.text ? startOf(authorRead(c.text), 220) : undefined,
      audioDurationSec,
      gif,
      target: {
        postId: String(c.post_id),
        postAuthorId,
        postType: String(c.post_type),
        thumbUrl: mediaUrlOf(c.post_media_url, c.post_media_key),
        proxyDataUrl: typeof c.post_proxy_data_url === 'string' ? c.post_proxy_data_url : undefined,
        snippet: postSnippet(String(c.post_type), c.post_text, c.post_caption, postRead),
        parentAuthorId,
        parentSnippet,
      },
      url: `/post/${c.post_id}?comment=${c.id}`,
      createdAt: Number(c.created_at),
      isUnread: unreadCommentIds.has(String(c.id)),
    });
  }

  // 3. System milestones (NFC connects, Daily Prompt) & ephemeral prompt visual replies
  const promptReplyStmt = db.prepare(
    'SELECT media_type, media_url FROM prompt_visual_replies WHERE id = ?'
  );

  for (const r of notifRows) {
    const target = {
      kind: r.kind,
      actorId: r.actor_id,
      targetPostId: r.target_post_id,
      targetCommentId: r.target_comment_id,
      targetResponseId: r.target_response_id,
      targetReplyId: r.target_reply_id,
    };
    const url = notificationPath(target);
    const isUnread = r.read_at === null;
    const createdAt = Number(r.created_at);

    if (r.kind === 'nfc_connect' || r.kind === 'daily_prompt') {
      entries.push({
        kind: 'system',
        id: `tl_sys_${r.id}`,
        eventKind: r.kind,
        actorId: r.actor_id ?? null,
        body: r.kind === 'daily_prompt' ? 'The Daily Prompt was here' : read(String(r.body)),
        url,
        createdAt,
        isUnread,
      });
    } else if (r.kind === 'comment_reply' && !r.target_post_id && typeof r.target_reply_id === 'string') {
      const pr = promptReplyStmt.get(r.target_reply_id) as { media_type?: string; media_url?: string } | undefined;
      entries.push({
        kind: 'prompt_reply',
        id: `tl_pr_${r.id}`,
        actorId: String(r.actor_id ?? ''),
        isYou: r.actor_id === myId,
        mediaType: pr?.media_type === 'video' ? 'video' : 'photo',
        thumbUrl: pr?.media_url,
        body: read(String(r.body)),
        url,
        createdAt,
        isUnread,
      });
    }
  }

  entries.sort((a, b) => (a.createdAt !== b.createdAt ? a.createdAt - b.createdAt : a.id.localeCompare(b.id)));
  return entries.slice(-65);
}

export function mountActivityRoutes(app: Express, { db, requireAuth }: { db: DatabaseSync; requireAuth: RequestHandler }) {
  app.get('/api/notifications', requireAuth, (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const myId = req.user!.id;
    const { where, params } = visibleNotifications(db, myId);
    const rows = db
      .prepare(`SELECT n.* FROM notifications n WHERE ${where} ${NEWEST}`)
      .all(...params) as Record<string, any>[];
    const read = readerFor(db, circleWithSelf(db, myId));
    const includeTimeline = req.query.timeline === '1' || req.query.timeline === 'true';
    res.json({
      unread: countUnread(db, myId),
      notifications: rows.map((r) => {
        const target = {
          kind: r.kind,
          actorId: r.actor_id,
          targetPostId: r.target_post_id,
          targetCommentId: r.target_comment_id,
          targetResponseId: r.target_response_id,
          targetReplyId: r.target_reply_id,
        };
        return {
          id: r.id,
          ...target,
          title: r.title,
          body: read(r.body),
          url: notificationPath(target),
          readAt: r.read_at,
          createdAt: r.created_at,
        };
      }),
      ...(includeTimeline ? { timeline: buildActivityTimeline(db, myId, rows, read) } : {}),
    });
  });

  app.post('/api/notifications/read', requireAuth, (req: AuthedRequest, res) => {
    const myId = req.user!.id;
    const { ids, postId, all } = req.body ?? {};
    const now = Date.now();
    const read = 'UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL';
    if (all === true) {
      db.prepare(read).run(now, myId);
    } else if (typeof postId === 'string') {
      db.prepare(`${read} AND target_post_id = ?`).run(now, myId, postId);
    } else if (Array.isArray(ids) && ids.length <= 100 && ids.every((id) => typeof id === 'string')) {
      const one = db.prepare(`${read} AND id = ?`);
      for (const id of ids) one.run(now, myId, id);
    } else {
      res.status(400).json({ error: 'Say which notifications were read' });
      return;
    }
    res.json({ unread: countUnread(db, myId) });
  });
}
