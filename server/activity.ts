import type { Express, RequestHandler } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { AuthedRequest } from './app.ts';
import { getCircleIds } from './db.ts';
import { circleWithSelf, readerFor } from './handles.ts';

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

export function mountActivityRoutes(app: Express, { db, requireAuth }: { db: DatabaseSync; requireAuth: RequestHandler }) {
  app.get('/api/notifications', requireAuth, (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const myId = req.user!.id;
    const { where, params } = visibleNotifications(db, myId);
    const rows = db
      .prepare(`SELECT n.* FROM notifications n WHERE ${where} ${NEWEST}`)
      .all(...params) as Record<string, any>[];
    const read = readerFor(db, circleWithSelf(db, myId));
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
