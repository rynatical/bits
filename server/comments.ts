import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { areConnected, getCircleIds } from './db.ts';

/**
 * One rule for comments: you only ever see people in your own circle. Anyone else is "someone",
 * without a name, an id or any other hint who it is.
 */
export type ReplyTo =
  | { kind: 'visible'; commentId: string; authorId: string }
  | { kind: 'hidden' }
  | { kind: 'deleted' };

/** Finds handles behind a bracket or quote too. The letters before an @ in an email address rule it out. */
const HANDLE_RE = /(?<![a-z0-9_])@([a-z0-9_]{2,24})(?![a-z0-9_])/gi;
const SOMEONE = '@someone';

/** New on every start: names for hidden conversations mean nothing outside this viewer's app. */
const THREAD_SECRET = crypto.randomBytes(32);

export function circleWithSelf(db: DatabaseSync, userId: string): Set<string> {
  return new Set([userId, ...getCircleIds(db, userId)]);
}

/** A text as this viewer may read it, and the handles in it that they know. */
export function wordsFor(
  db: DatabaseSync,
  visible: Set<string>,
  text: string
): { text: string; mentions: string[] } {
  const byHandle = db.prepare('SELECT id FROM users WHERE handle = ?');
  const mentions = new Set<string>();
  const shown = text.replace(HANDLE_RE, (typed: string, handle: string) => {
    const person = byHandle.get(handle) as { id: string } | undefined;
    if (!person) return typed;
    if (!visible.has(person.id)) return SOMEONE;
    mentions.add(handle.toLowerCase());
    return typed;
  });
  return { text: shown, mentions: [...mentions] };
}

/** Replaces the handle of somebody who deleted their account in what others wrote. */
export function forgetHandle(db: DatabaseSync, handle: string) {
  const forget = (text: string) =>
    text.replace(HANDLE_RE, (typed: string, found: string) => (found.toLowerCase() === handle ? SOMEONE : typed));
  const written = [['comments', 'text'], ['posts', 'text'], ['posts', 'caption'], ['notifications', 'body']];
  for (const [table, column] of written) {
    const rows = db
      .prepare(`SELECT id, ${column} AS words FROM ${table} WHERE instr(lower(${column}), ?) > 0`)
      .all(`@${handle}`) as Array<{ id: string; words: string }>;
    const save = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`);
    for (const row of rows) save.run(forget(row.words), row.id);
  }
  // Two columns of older versions that nothing reads any more
  db.prepare('UPDATE comments SET mentions_json = NULL, reply_to_name = NULL').run();
}

/** The comment somebody answers. One they cannot see is treated like one that does not exist. */
export function findReplyTarget(
  db: DatabaseSync,
  postId: string,
  viewerId: string,
  commentId: unknown
): { id: string; authorId: string; topId: string } | null {
  if (typeof commentId !== 'string') return null;
  const row = db
    .prepare('SELECT id, author_id, reply_to_comment_id FROM comments WHERE id = ? AND post_id = ?')
    .get(commentId.trim(), postId) as
    | { id: string; author_id: string; reply_to_comment_id: string | null }
    | undefined;
  if (!row || !areConnected(db, viewerId, row.author_id)) return null;
  return { id: row.id, authorId: row.author_id, topId: row.reply_to_comment_id ?? row.id };
}

export function countVisibleComments(db: DatabaseSync, postId: string, visible: Set<string>): number {
  const ids = [...visible];
  const row = db
    .prepare(
      `SELECT COUNT(*) AS c FROM comments WHERE post_id = ? AND author_id IN (${ids.map(() => '?').join(',')})`
    )
    .get(postId, ...ids) as { c: number };
  return row.c;
}

/** The comments under a post that this viewer may see, oldest first. */
export function listComments(db: DatabaseSync, postId: string, viewerId: string, onlyId?: string) {
  const visible = circleWithSelf(db, viewerId);
  const all = db
    .prepare('SELECT * FROM comments WHERE post_id = ? ORDER BY created_at ASC, rowid ASC')
    .all(postId) as Record<string, unknown>[];
  const authorOf = new Map(all.map((r) => [r.id as string, r.author_id as string]));
  const canSee = (commentId: string) => visible.has(authorOf.get(commentId) ?? '');

  return all
    .filter((r) => visible.has(r.author_id as string) && (!onlyId || r.id === onlyId))
    .map((r) => {
      const id = r.id as string;
      const topId = r.reply_to_comment_id as string | null;
      const audio = r.audio_json ? JSON.parse(r.audio_json as string) : undefined;
      const words = r.text ? wordsFor(db, visible, r.text as string) : undefined;

      let replyTo: ReplyTo | undefined;
      if (topId) {
        const targetId = (r.reply_to_target_id as string | null) ?? topId;
        const authorId = authorOf.get(targetId);
        if (!authorId) replyTo = { kind: 'deleted' };
        else if (visible.has(authorId)) replyTo = { kind: 'visible', commentId: targetId, authorId };
        else replyTo = { kind: 'hidden' };
      }

      return {
        id,
        authorId: r.author_id as string,
        type: r.type as 'text' | 'audio' | 'gif',
        // Your own words stay as you typed them: changing them would tell you whose handle exists
        text: r.author_id === viewerId ? ((r.text as string | null) ?? undefined) : words?.text,
        mentions: words?.mentions ?? [],
        /** Comments with the same threadId belong together, at the place of the first of them. */
        threadId: !topId ? id : canSee(topId) ? topId : hiddenThreadName(viewerId, topId),
        replyTo,
        /** The top comment of the conversation, if this viewer can see it. Older apps group by it. */
        replyToCommentId: topId && canSee(topId) ? topId : undefined,
        audioUrl: audio?.audioUrl as string | undefined,
        audioDurationSec: audio?.durationSec as number | undefined,
        audioBars: audio?.bars as number[] | undefined,
        gif: r.gif_json ? JSON.parse(r.gif_json as string) : undefined,
        createdAt: Number(r.created_at),
      };
    });
}

function hiddenThreadName(viewerId: string, topId: string): string {
  return `thread_${crypto.createHmac('sha256', THREAD_SECRET).update(`${viewerId}:${topId}`).digest('hex').slice(0, 12)}`;
}
