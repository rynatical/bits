import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { areConnected } from './db.ts';
import { asTyped, circleWithSelf, readJson, wordsReaderFor } from './handles.ts';

/**
 * One rule for comments: you only ever see people in your own circle. Anyone else is "someone",
 * without a name, an id or any other hint who it is.
 */
export type ReplyTo =
  | { kind: 'visible'; commentId: string; authorId: string }
  | { kind: 'hidden' }
  | { kind: 'deleted' };

/** New on every start: names for hidden conversations mean nothing outside this viewer's app. */
const THREAD_SECRET = crypto.randomBytes(32);

interface CommentRow {
  id: string;
  author_id: string;
  handle: string;
  display_name: string;
  type: 'text' | 'audio' | 'gif';
  text: string | null;
  reply_to_comment_id: string | null;
  reply_to_target_id: string | null;
  reply_to_author_id: string | null;
  reply_to_name: string | null;
  audio_json: string | null;
  gif_json: string | null;
  created_at: number;
}

/** All comments under a post, oldest first. */
function commentsOf(db: DatabaseSync, postId: string): CommentRow[] {
  return db
    .prepare(
      `SELECT c.*, u.handle, u.display_name FROM comments c JOIN users u ON u.id = c.author_id
       WHERE c.post_id = ? ORDER BY c.created_at ASC, c.rowid ASC`
    )
    .all(postId) as unknown as CommentRow[];
}

type OldReply = Pick<CommentRow, 'author_id' | 'text' | 'reply_to_comment_id' | 'reply_to_name'>;

/**
 * Replies from the version before only keep the top comment of their conversation, and the first
 * name of whoever was answered. Most texts also begin with the @handle. Returns the last comment
 * of everybody this fits. Only when that is one person, it is known who was answered.
 */
function couldAnswer(reply: OldReply, before: CommentRow[]): CommentRow[] {
  const inThread = before.filter((c) => (c.reply_to_comment_id ?? c.id) === reply.reply_to_comment_id);
  const people = [...new Map(inThread.map((c) => [c.author_id, c])).values()];
  const name = reply.reply_to_name?.trim().toLowerCase();
  const handle = /^@([a-z0-9_]+)/i.exec(reply.text ?? '')?.[1].toLowerCase();

  const named = people.filter((c) => {
    const fullName = c.display_name.trim().toLowerCase();
    return name === 'yourself' ? c.author_id === reply.author_id : name === fullName || name === fullName.split(/\s+/)[0];
  });
  const called = people.filter((c) => c.handle === handle);
  if (!name && !called.length) return people;
  if (!named.length) return called; // the name may have changed since
  return called.length ? named.filter((c) => called.includes(c)) : named;
}

/**
 * The comment somebody answers. One they cannot see is treated like one that does not exist.
 * `fromOlderApp` is what an app sends that does not know yet which comment in a conversation it was.
 */
export function findReplyTarget(
  db: DatabaseSync,
  postId: string,
  viewerId: string,
  commentId: unknown,
  fromOlderApp?: { name: string; text: string | null }
): { topId: string; id: string | null; authorId: string | null } | null {
  if (typeof commentId !== 'string') return null;
  const all = commentsOf(db, postId);
  const row = all.find((c) => c.id === commentId.trim());
  if (!row || !areConnected(db, viewerId, row.author_id)) return null;
  if (row.reply_to_comment_id) return { topId: row.reply_to_comment_id, id: row.id, authorId: row.author_id };
  if (!fromOlderApp) return { topId: row.id, id: row.id, authorId: row.author_id };
  const fits = couldAnswer(
    { author_id: viewerId, text: fromOlderApp.text, reply_to_comment_id: row.id, reply_to_name: fromOlderApp.name },
    all.filter((c) => areConnected(db, viewerId, c.author_id))
  );
  const only = fits.length === 1 ? fits[0] : null;
  return { topId: row.id, id: only?.id ?? null, authorId: only?.author_id ?? null };
}

/**
 * Call it before a comment is deleted, so that the replies to it neither forget whom they answered
 * nor seem to answer somebody else. `keepAuthor` is off when the whole account goes.
 */
export function rememberWhoWasAnswered(db: DatabaseSync, commentId: string, keepAuthor: boolean) {
  const gone = db.prepare('SELECT post_id, author_id FROM comments WHERE id = ?').get(commentId) as
    | { post_id: string; author_id: string }
    | undefined;
  if (!gone) return;
  const author = keepAuthor ? gone.author_id : null;
  db.prepare('UPDATE comments SET reply_to_author_id = ? WHERE reply_to_target_id = ?').run(author, commentId);

  const all = commentsOf(db, gone.post_id);
  const save = db.prepare(
    `UPDATE comments SET reply_to_target_id = ?, reply_to_author_id = ?${keepAuthor ? '' : ', reply_to_name = NULL'} WHERE id = ?`
  );
  all.forEach((reply, i) => {
    if (!reply.reply_to_comment_id || reply.reply_to_target_id) return;
    const fits = couldAnswer(reply, all.slice(0, i));
    // It was not clear who of several it was, and must not become clear only because one is gone
    if (fits.some((c) => c.id === commentId)) save.run(commentId, fits.length === 1 ? author : null, reply.id);
  });
}

export function countVisibleComments(db: DatabaseSync, postId: string, visible: Set<string>): number {
  const ids = [...visible];
  const ph = ids.map(() => '?').join(',');
  const commentRow = db
    .prepare(`SELECT COUNT(*) AS c FROM comments WHERE post_id = ? AND author_id IN (${ph})`)
    .get(postId, ...ids) as { c: number };
  const videoRow = db
    .prepare(
      `SELECT COUNT(*) AS c FROM posts WHERE type = 'video-reply' AND replying_to_post_id = ? AND author_id IN (${ph})`
    )
    .get(postId, ...ids) as { c: number };
  return commentRow.c + videoRow.c;
}

interface VideoReplyRow {
  id: string;
  author_id: string;
  caption: string | null;
  media_key: string | null;
  media_url: string | null;
  proxy_data_url: string | null;
  video_key: string | null;
  video_url: string | null;
  duration_sec: number | null;
  created_at: number;
}

/** Circle-visible video replies answering a post, oldest first. */
export function listVideoReplies(db: DatabaseSync, postId: string, viewerId: string) {
  const visible = circleWithSelf(db, viewerId);
  const ids = [...visible];
  const ph = ids.map(() => '?').join(',');
  const read = wordsReaderFor(db, visible);
  const rows = db
    .prepare(
      `SELECT id, author_id, caption, media_key, media_url, proxy_data_url, video_key, video_url, duration_sec, created_at
       FROM posts
       WHERE type = 'video-reply' AND replying_to_post_id = ? AND author_id IN (${ph})
       ORDER BY created_at ASC, rowid ASC`
    )
    .all(postId, ...ids) as unknown as VideoReplyRow[];

  return rows.map((r) => {
    const words = r.caption ? read(r.caption) : undefined;
    return {
      id: r.id,
      authorId: r.author_id,
      mediaUrl: r.media_url ?? (r.media_key ? `/media/${r.media_key}` : undefined),
      proxyDataUrl: r.proxy_data_url ?? undefined,
      videoUrl: r.video_url ?? (r.video_key ? `/media/${r.video_key}` : undefined),
      durationSec: r.duration_sec ?? undefined,
      // Your own words stay as you typed them: changing them would tell you whose handle exists
      caption: r.author_id === viewerId ? (r.caption ?? undefined) : words?.text,
      mentions: words?.mentions ?? [],
      createdAt: Number(r.created_at),
    };
  });
}

/** The comments under a post that this viewer may see, oldest first. */
export function listComments(db: DatabaseSync, postId: string, viewerId: string, onlyId?: string) {
  const visible = circleWithSelf(db, viewerId);
  const read = wordsReaderFor(db, visible);
  const all = commentsOf(db, postId);
  const byId = new Map(all.map((c) => [c.id, c]));
  const canSee = (commentId: string) => visible.has(byId.get(commentId)?.author_id ?? '');

  /** Whom this answers, or nothing when that is not clear: no name is better than a wrong one. */
  const replyToOf = (c: CommentRow): ReplyTo | undefined => {
    if (!c.reply_to_comment_id) return undefined;
    let target = byId.get(c.reply_to_target_id ?? '');
    if (!c.reply_to_target_id) {
      const fits = couldAnswer(c, all.slice(0, all.indexOf(c)));
      if (fits.length !== 1) return undefined;
      target = fits[0];
    }
    if (target && visible.has(target.author_id)) {
      return { kind: 'visible', commentId: target.id, authorId: target.author_id };
    }
    // To everybody else it stays "someone": that it is gone would be news about a stranger
    return !target && visible.has(c.reply_to_author_id ?? '') ? { kind: 'deleted' } : { kind: 'hidden' };
  };

  return all
    .filter((c) => visible.has(c.author_id) && (!onlyId || c.id === onlyId))
    .map((c) => {
      const { id, reply_to_comment_id: topId } = c;
      const audio = c.audio_json ? JSON.parse(c.audio_json) : undefined;
      const words = c.text ? read(c.text) : undefined;

      return {
        id,
        authorId: c.author_id,
        type: c.type,
        // Your own words stay as you typed them: changing them would tell you whose handle exists
        text: c.author_id === viewerId ? (c.text ?? undefined) : words?.text,
        mentions: words?.mentions ?? [],
        /** Comments with the same threadId belong together, at the place of the first of them. */
        threadId: !topId ? id : canSee(topId) ? topId : hiddenThreadName(viewerId, topId),
        replyTo: replyToOf(c),
        /** The top comment of the conversation, if this viewer can see it. Older apps group by it. */
        replyToCommentId: topId && canSee(topId) ? topId : undefined,
        audioUrl: audio?.audioUrl as string | undefined,
        audioDurationSec: audio?.durationSec as number | undefined,
        audioBars: audio?.bars as number[] | undefined,
        gif: c.gif_json ? readJson(c.gif_json, c.author_id === viewerId ? asTyped : (title) => read(title).text) : undefined,
        createdAt: Number(c.created_at),
      };
    });
}

function hiddenThreadName(viewerId: string, topId: string): string {
  return `thread_${crypto.createHmac('sha256', THREAD_SECRET).update(`${viewerId}:${topId}`).digest('hex').slice(0, 12)}`;
}
