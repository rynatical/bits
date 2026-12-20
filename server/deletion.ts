import type { Express, RequestHandler, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { AuthedRequest } from './app.ts';
import type { CaptionWriter } from './captions.ts';
import { countVisibleComments, rememberWhoWasAnswered } from './comments.ts';
import { areConnected, emptyWal, inTransaction } from './db.ts';
import { circleWithSelf } from './handles.ts';
import { kindOf } from './errorLog.ts';
import type { MediaStorageManager } from './storage.ts';
import { refuseTooLong } from './textLimits.ts';
import type { LiveEventBus } from './updates.ts';

type MediaTable = 'posts' | 'comments' | 'prompt_responses' | 'prompt_visual_replies' | 'saved_gifs';

const inside = (column: string, field: string) =>
  `CASE WHEN json_valid(${column}) THEN json_extract(${column}, '$.${field}') END`;

/**
 * Every place that can name an uploaded file. Only these are read, never the whole JSON: the text
 * on a video is typed by people and may look like the address of somebody else's file.
 */
const MEDIA_COLUMNS: Record<MediaTable, string[]> = {
  posts: [
    'media_key',
    'media_url',
    'video_key',
    'video_url',
    inside('voice_memo_json', 'audioUrl'),
    inside('video_edit_json', 'secondLayerUrl'),
  ],
  comments: [inside('audio_json', 'audioUrl'), inside('gif_json', 'mp4Url'), inside('gif_json', 'webpUrl')],
  prompt_responses: ['media_url', 'video_url'],
  prompt_visual_replies: ['media_url', 'video_url'],
  saved_gifs: ['media_key', 'poster_key'],
};

/** Keys of the files these rows use, as long as they belong to the person who wrote the row. */
export function mediaOf(db: DatabaseSync, table: MediaTable, where: string, ...params: string[]): string[] {
  const ownerCol = table === 'saved_gifs' ? 'owner_id' : 'author_id';
  const refs = MEDIA_COLUMNS[table].map((column) => `SELECT ${ownerCol} AS author_id, ${column} AS ref FROM picked`);
  const rows = db
    .prepare(
      `WITH picked AS (SELECT * FROM ${table} WHERE ${where}), refs AS (${refs.join(' UNION ALL ')})
       SELECT DISTINCT m.media_key FROM refs
       JOIN media_objects m ON m.media_key = replace(refs.ref, '/media/', '') AND m.owner_id = refs.author_id`
    )
    .all(...params) as Array<{ media_key: string }>;
  return rows.map((r) => r.media_key);
}

/**
 * Deletes rows, and then those of `files` that no other row uses. From the moment the rows are gone
 * nobody can open the files, so the person hears "deleted" also when the disk needs another try.
 */
export async function deleteWithMedia(
  db: DatabaseSync,
  storage: MediaStorageManager,
  files: string[],
  deleteRows: () => void
) {
  inTransaction(db, () => {
    deleteRows();
    const tables = Object.keys(MEDIA_COLUMNS) as MediaTable[];
    const used = files.length ? new Set(tables.flatMap((table) => mediaOf(db, table, '1'))) : new Set<string>();
    const forget = db.prepare('DELETE FROM media_objects WHERE media_key = ?');
    for (const key of files) {
      if (used.has(key)) continue;
      forget.run(key);
      queueRemoval(db, key);
    }
  });
  const emptied = await removeQueuedFiles(db, storage, files);
  if (!emptied) emptyWal(db);
}

export function queueRemoval(db: DatabaseSync, mediaKey: string) {
  db.prepare('INSERT OR IGNORE INTO media_removals (media_key, queued_at) VALUES (?, ?)').run(mediaKey, Date.now());
}

/** Removes a file that was saved to disk and then never became part of anything. */
export async function discardMedia(db: DatabaseSync, storage: MediaStorageManager, mediaKey: string) {
  try {
    await storage.deleteMedia(mediaKey);
  } catch (err) {
    console.error(`[bits] Could not remove a deleted file, will try again: ${kindOf(err)}`);
    queueRemoval(db, mediaKey);
  }
}

/** Removes the files on the list, or only those of `files` that are on it. What fails stays there for the next try. */
export async function removeQueuedFiles(db: DatabaseSync, storage: MediaStorageManager, files?: string[]): Promise<boolean> {
  const queued = db
    .prepare('SELECT media_key FROM media_removals WHERE media_key NOT IN (SELECT media_key FROM media_objects)')
    .all() as Array<{ media_key: string }>;
  let removed = false;
  for (const { media_key: key } of queued) {
    if (files && !files.includes(key)) continue;
    try {
      await storage.deleteMedia(key);
      db.prepare('DELETE FROM media_removals WHERE media_key = ?').run(key);
      removed = true;
    } catch (err) {
      console.error(`[bits] Could not remove a deleted file, will try again: ${kindOf(err)}`);
    }
  }
  if (removed) emptyWal(db);
  return removed;
}

interface Context {
  db: DatabaseSync;
  storage: MediaStorageManager;
  bus: LiveEventBus;
  captions: CaptionWriter;
  requireAuth: RequestHandler;
  limitChanges: RequestHandler;
  serializePost: (row: Record<string, unknown>, viewerId: string) => unknown;
}

/** Deleting and editing what you shared yourself. Being the admin gives no say over what others shared. */
export function mountDeletionRoutes(app: Express, { db, storage, bus, captions, requireAuth, limitChanges, serializePost }: Context) {
  /**
   * Answers for rows that are not yours. Outside your circle that is the same answer as for
   * something that does not exist.
   */
  function refuse(req: AuthedRequest, res: Response, authorId: string | undefined, what: string): boolean {
    if (authorId === req.user!.id) return false;
    if (authorId && areConnected(db, req.user!.id, authorId)) {
      res.status(403).json({ error: 'Only the person who shared this can do that' });
    } else {
      res.status(404).json({ error: `${what} not found` });
    }
    return true;
  }

  app.delete('/api/posts/:id', requireAuth, limitChanges, async (req: AuthedRequest, res) => {
    const id = String(req.params.id);
    const post = db
      .prepare('SELECT author_id, type, replying_to_post_id, replying_to_author_id FROM posts WHERE id = ?')
      .get(id) as
      | { author_id: string; type: string; replying_to_post_id: string | null; replying_to_author_id: string | null }
      | undefined;
    if (refuse(req, res, post?.author_id, 'Post')) return;

    const files = [...mediaOf(db, 'posts', 'id = ?', id), ...mediaOf(db, 'comments', 'post_id = ?', id)];
    await deleteWithMedia(db, storage, files, () => {
      db.prepare('DELETE FROM notifications WHERE target_post_id = ?').run(id);
      db.prepare('DELETE FROM posts WHERE id = ?').run(id); // its comments go with it
    });
    bus.publish('post.deleted', { postId: id, authorId: req.user!.id });
    if (post!.type === 'video-reply' && post!.replying_to_post_id && post!.replying_to_author_id) {
      bus.publish(
        'post.comments',
        { postId: post!.replying_to_post_id, authorId: post!.replying_to_author_id },
        [req.user!.id]
      );
    }
    res.json({ ok: true });
  });

  app.patch('/api/posts/:id', requireAuth, limitChanges, (req: AuthedRequest, res) => {
    const id = String(req.params.id);
    const read = () => db.prepare('SELECT * FROM posts WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    const post = read();
    if (refuse(req, res, post?.author_id as string | undefined, 'Post')) return;

    // The words of a Talk are its text; everything else has a caption
    const isTalk = post!.type === 'discussion';
    const field = isTalk ? 'text' : 'caption';
    if (typeof req.body?.[field] !== 'string') {
      res.status(400).json({ error: isTalk ? 'Send the new text' : 'Send the new caption' });
      return;
    }
    if (refuseTooLong(res, { [isTalk ? 'talk' : 'caption']: req.body[field] })) return;
    const words: string | null = req.body[field].trim() || null;
    if (isTalk && !words && !post!.voice_memo_json) {
      res.status(400).json({ error: 'A Talk cannot be empty. You can delete it instead.' });
      return;
    }

    if (words !== ((post![field] as string | null) || null)) {
      db.prepare(`UPDATE posts SET ${field} = ?, edited_at = ? WHERE id = ?`).run(words, Date.now(), id);
      bus.publish('post.updated', { postId: id, authorId: req.user!.id });
      if (post!.type === 'video-reply' && post!.replying_to_post_id && post!.replying_to_author_id) {
        bus.publish(
          'post.comments',
          { postId: post!.replying_to_post_id as string, authorId: post!.replying_to_author_id as string },
          [req.user!.id]
        );
      }
      captions.sweep(); // a recording that is left without words gets its caption
    }
    res.json({ post: serializePost(read()!, req.user!.id) });
  });

  app.delete('/api/posts/:id/comments/:commentId', requireAuth, limitChanges, async (req: AuthedRequest, res) => {
    const myId = req.user!.id;
    const postId = String(req.params.id);
    const commentId = String(req.params.commentId);
    const row = db
      .prepare(
        `SELECT c.author_id, p.author_id AS post_author_id
         FROM comments c JOIN posts p ON p.id = c.post_id WHERE c.id = ? AND p.id = ?`
      )
      .get(commentId, postId) as { author_id: string; post_author_id: string } | undefined;

    // Only who wrote it, and nobody else: not the author of the post, not the admin
    const visible = circleWithSelf(db, myId);
    const seesPost = Boolean(row && visible.has(row.post_author_id));
    if (refuse(req, res, seesPost || row?.author_id === myId ? row?.author_id : undefined, 'Comment')) return;

    await deleteWithMedia(db, storage, mediaOf(db, 'comments', 'id = ?', commentId), () => {
      rememberWhoWasAnswered(db, commentId, true);
      db.prepare('DELETE FROM notifications WHERE target_comment_id = ?').run(commentId);
      db.prepare('DELETE FROM comments WHERE id = ?').run(commentId); // replies to it stay
    });
    bus.publish('post.comments', { postId, authorId: row!.post_author_id }, [row!.author_id]);
    res.json({ ok: true, commentCount: seesPost ? countVisibleComments(db, postId, visible) : 0 });
  });

  app.delete('/api/prompt/responses/:responseId', requireAuth, limitChanges, async (req: AuthedRequest, res) => {
    const id = String(req.params.responseId);
    const answer = db
      .prepare(
        `SELECT r.author_id, r.prompt_id, p.expires_at
         FROM prompt_responses r JOIN daily_prompts p ON p.id = r.prompt_id WHERE r.id = ?`
      )
      .get(id) as { author_id: string; prompt_id: string; expires_at: number } | undefined;
    if (refuse(req, res, answer?.author_id, 'Prompt answer')) return;

    const files = [
      ...mediaOf(db, 'prompt_responses', 'id = ?', id),
      ...mediaOf(db, 'prompt_visual_replies', 'response_id = ?', id),
    ];
    await deleteWithMedia(db, storage, files, () => {
      db.prepare('DELETE FROM notifications WHERE target_response_id = ?').run(id);
      db.prepare('DELETE FROM prompt_responses WHERE id = ?').run(id); // the replies to it go with it
    });
    bus.publish('prompt.answers', { promptId: answer!.prompt_id, authorId: req.user!.id });
    res.json({ ok: true, canAnswerAgain: Date.now() < answer!.expires_at });
  });

  app.delete('/api/prompt/replies/:replyId', requireAuth, limitChanges, async (req: AuthedRequest, res) => {
    const id = String(req.params.replyId);
    const reply = db
      .prepare(
        `SELECT v.author_id, r.author_id AS answer_author_id, r.prompt_id
         FROM prompt_visual_replies v JOIN prompt_responses r ON r.id = v.response_id WHERE v.id = ?`
      )
      .get(id) as { author_id: string; answer_author_id: string; prompt_id: string } | undefined;
    // A friend of the person who replied cannot see the reply without knowing the answer's author too
    const seesAnswer = Boolean(reply && areConnected(db, req.user!.id, reply.answer_author_id));
    const isMine = reply?.author_id === req.user!.id;
    if (refuse(req, res, isMine || seesAnswer ? reply!.author_id : undefined, 'Prompt reply')) return;

    await deleteWithMedia(db, storage, mediaOf(db, 'prompt_visual_replies', 'id = ?', id), () => {
      db.prepare('DELETE FROM notifications WHERE target_reply_id = ?').run(id);
      db.prepare('DELETE FROM prompt_visual_replies WHERE id = ?').run(id);
    });
    bus.publish('prompt.answers', { promptId: reply!.prompt_id, authorId: reply!.answer_author_id }, [req.user!.id]);
    res.json({ ok: true });
  });
}
