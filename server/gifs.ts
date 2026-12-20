import crypto from 'node:crypto';
import type { Express, RequestHandler } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { AuthedRequest } from './app.ts';
import type { SlidingWindowLimiter } from './auth.ts';
import { areConnected } from './db.ts';
import { deleteWithMedia, discardMedia, mediaOf } from './deletion.ts';
import { circleWithSelf, wordsReaderFor } from './handles.ts';
import type { MediaStorageManager } from './storage.ts';
import { startOf } from './textLimits.ts';

const MAX_SAVED_GIFS = 60;
const MAX_TITLE_LEN = 40;
const SAFE_GIF_ID_RE = /^gif_[a-f0-9]{16}$/;
const MEDIA_KEY_RE = /^[a-f0-9]{32}\.[a-z0-9]{2,5}$/;

export interface SavedGifDto {
  provider: 'bits';
  id: string;
  mp4Url: string;
  webpUrl?: string;
  width: number;
  height: number;
  title: string;
  createdAt?: number;
}

interface SavedGifRow {
  id: string;
  owner_id: string;
  media_key: string;
  poster_key: string | null;
  source_post_id: string | null;
  width: number;
  height: number;
  title: string;
  created_at: number;
}

function toDto(row: SavedGifRow): SavedGifDto {
  return {
    provider: 'bits',
    id: row.id,
    mp4Url: `/media/${row.media_key}`,
    webpUrl: row.poster_key ? `/media/${row.poster_key}` : undefined,
    width: row.width,
    height: row.height,
    title: row.title,
    createdAt: Number(row.created_at),
  };
}

/**
 * Resolves a custom `provider: 'bits'` GIF strictly from the caller's own `saved_gifs` table.
 * Never trusts client-supplied media URLs, so other users' private media keys or external URLs
 * can never be forged into comments.
 */
export function resolveSavedGifForComment(
  db: DatabaseSync,
  ownerId: string,
  input: unknown
): { ok: true; gif: Omit<SavedGifDto, 'createdAt'> } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'Missing GIF payload' };
  }
  const obj = input as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!SAFE_GIF_ID_RE.test(id)) {
    return { ok: false, error: 'Invalid saved GIF identifier' };
  }
  const row = db
    .prepare('SELECT * FROM saved_gifs WHERE id = ? AND owner_id = ?')
    .get(id, ownerId) as SavedGifRow | undefined;
  if (!row) {
    return { ok: false, error: 'That GIF is no longer in your saved GIFs.' };
  }
  return {
    ok: true,
    gif: {
      provider: 'bits',
      id: row.id,
      mp4Url: `/media/${row.media_key}`,
      webpUrl: row.poster_key ? `/media/${row.poster_key}` : undefined,
      width: row.width,
      height: row.height,
      title: row.title,
    },
  };
}

interface Context {
  db: DatabaseSync;
  storage: MediaStorageManager;
  limiter: SlidingWindowLimiter;
  requireAuth: RequestHandler;
  limitChanges: RequestHandler;
  resolveVerifiedMediaRef: (
    ownerId: string,
    opts: { mediaKey?: unknown; mediaUrl?: unknown; expectedKind: 'photo' | 'video' | 'audio' }
  ) => { ok: true; key: string | null; url: string | null; authSource: string } | { ok: false; error: string };
}

/** Custom looping GIFs clipped from circle videos, usable in comments and replies. */
export function mountGifRoutes(
  app: Express,
  { db, storage, limiter, requireAuth, limitChanges, resolveVerifiedMediaRef }: Context
) {
  app.get('/api/gifs', requireAuth, (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const rows = db
      .prepare('SELECT * FROM saved_gifs WHERE owner_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(req.user!.id, MAX_SAVED_GIFS) as unknown as SavedGifRow[];
    res.json({ gifs: rows.map(toDto) });
  });

  app.post('/api/gifs', requireAuth, (req: AuthedRequest, res) => {
    const myId = req.user!.id;
    const rl = limiter.check(`gif:${myId}`, 20, 60_000);
    if (!rl.allowed) {
      res.status(429).setHeader('Retry-After', String(rl.retryAfterSec)).json({ error: 'Slow down' });
      return;
    }

    const sourcePostId = typeof req.body?.sourcePostId === 'string' ? req.body.sourcePostId.trim() : '';
    if (!sourcePostId) {
      res.status(400).json({ error: 'Choose a video in your circle to make a GIF from.' });
      return;
    }

    const post = db
      .prepare('SELECT id, author_id, type, video_key, video_url FROM posts WHERE id = ?')
      .get(sourcePostId) as
      | { id: string; author_id: string; type: string; video_key: string | null; video_url: string | null }
      | undefined;
    // Never reveal whether a post outside the caller's circle exists.
    if (!post || !areConnected(db, myId, post.author_id)) {
      res.status(404).json({ error: 'Video post not found' });
      return;
    }
    if ((post.type !== 'video' && post.type !== 'video-reply') || (!post.video_key && !post.video_url)) {
      res.status(400).json({ error: 'GIFs can only be made from video posts.' });
      return;
    }

    const mediaRef = resolveVerifiedMediaRef(myId, {
      mediaKey: req.body?.mediaKey,
      expectedKind: 'video',
    });
    if (!mediaRef.ok || !mediaRef.key) {
      res.status(400).json({ error: mediaRef.ok ? 'Missing GIF clip upload' : mediaRef.error });
      return;
    }

    let posterKey: string | null = null;
    if (req.body?.posterKey !== undefined && req.body?.posterKey !== null && req.body?.posterKey !== '') {
      const posterRef = resolveVerifiedMediaRef(myId, {
        mediaKey: req.body.posterKey,
        expectedKind: 'photo',
      });
      if (!posterRef.ok) {
        res.status(400).json({ error: posterRef.error });
        return;
      }
      posterKey = posterRef.key;
    }

    const countRow = db
      .prepare('SELECT COUNT(*) AS c FROM saved_gifs WHERE owner_id = ?')
      .get(myId) as { c: number };
    if (countRow.c >= MAX_SAVED_GIFS) {
      res.status(400).json({ error: `You can keep up to ${MAX_SAVED_GIFS} saved GIFs. Remove an old one first.` });
      return;
    }

    const rawW = Number(req.body?.width);
    const rawH = Number(req.body?.height);
    const width = Number.isFinite(rawW) ? Math.max(64, Math.min(640, Math.round(rawW))) : 320;
    const height = Number.isFinite(rawH) ? Math.max(64, Math.min(640, Math.round(rawH))) : 240;
    const rawTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const title = rawTitle ? startOf(rawTitle, MAX_TITLE_LEN) : 'Clip GIF';

    const id = `gif_${crypto.randomBytes(8).toString('hex')}`;
    const createdAt = Date.now();
    db.prepare(
      `INSERT INTO saved_gifs (id, owner_id, media_key, poster_key, source_post_id, width, height, title, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, myId, mediaRef.key, posterKey, post.id, width, height, title, createdAt);

    const saved = db.prepare('SELECT * FROM saved_gifs WHERE id = ?').get(id) as unknown as SavedGifRow;
    res.status(201).json({ gif: toDto(saved) });
  });

  /**
   * Saves a friend's (or your own) custom `provider: 'bits'` GIF from a comment into the caller's
   * own My GIFs tray by copying the verified media into a fresh caller-owned media object.
   * This keeps circle access controls, deletion reference counting, and handle redaction airtight.
   */
  app.post('/api/gifs/save', requireAuth, async (req: AuthedRequest, res) => {
    const myId = req.user!.id;
    const rl = limiter.check(`gif-save:${myId}`, 20, 60_000);
    if (!rl.allowed) {
      res.status(429).setHeader('Retry-After', String(rl.retryAfterSec)).json({ error: 'Slow down' });
      return;
    }

    const postId = typeof req.body?.postId === 'string' ? req.body.postId.trim() : '';
    const commentId = typeof req.body?.commentId === 'string' ? req.body.commentId.trim() : '';
    if (!postId || !commentId) {
      res.status(400).json({ error: 'Missing comment reference' });
      return;
    }

    const post = db.prepare('SELECT id, author_id FROM posts WHERE id = ?').get(postId) as
      | { id: string; author_id: string }
      | undefined;
    if (!post || !areConnected(db, myId, post.author_id)) {
      res.status(404).json({ error: 'Comment not found' });
      return;
    }

    const comment = db
      .prepare('SELECT id, author_id, type, gif_json FROM comments WHERE id = ? AND post_id = ?')
      .get(commentId, post.id) as
      | { id: string; author_id: string; type: string; gif_json: string | null }
      | undefined;
    if (!comment || !areConnected(db, myId, comment.author_id)) {
      res.status(404).json({ error: 'Comment not found' });
      return;
    }

    if (comment.type !== 'gif' || !comment.gif_json) {
      res.status(400).json({ error: 'Only bits GIFs can be saved.' });
      return;
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(comment.gif_json) as Record<string, unknown>;
    } catch {
      res.status(400).json({ error: 'Only bits GIFs can be saved.' });
      return;
    }

    if (parsed.provider !== 'bits' || typeof parsed.mp4Url !== 'string' || !parsed.mp4Url.startsWith('/media/')) {
      res.status(400).json({ error: 'Only bits GIFs can be saved.' });
      return;
    }

    const srcMediaKey = parsed.mp4Url.slice('/media/'.length);
    if (!MEDIA_KEY_RE.test(srcMediaKey)) {
      res.status(400).json({ error: 'That GIF is no longer available.' });
      return;
    }

    const srcMedia = db
      .prepare('SELECT media_key, owner_id, kind FROM media_objects WHERE media_key = ? AND owner_id = ? AND kind = ?')
      .get(srcMediaKey, comment.author_id, 'video') as
      | { media_key: string; owner_id: string; kind: string }
      | undefined;
    if (!srcMedia) {
      res.status(404).json({ error: 'That GIF is no longer available.' });
      return;
    }

    const countRow = db
      .prepare('SELECT COUNT(*) AS c FROM saved_gifs WHERE owner_id = ?')
      .get(myId) as { c: number };
    if (countRow.c >= MAX_SAVED_GIFS) {
      res.status(400).json({ error: `You can keep up to ${MAX_SAVED_GIFS} saved GIFs. Remove an old one first.` });
      return;
    }

    const srcPosterKey =
      typeof parsed.webpUrl === 'string' && parsed.webpUrl.startsWith('/media/')
        ? parsed.webpUrl.slice('/media/'.length)
        : null;

    let copiedVideoKey: string | null = null;
    let copiedPosterKey: string | null = null;
    try {
      const { buffer: vidBuf, mimeType: vidMime } = await storage.readMedia(srcMediaKey);
      const savedVid = await storage.saveVerifiedMedia(vidBuf, vidMime, 'video');
      copiedVideoKey = savedVid.mediaKey;

      const now = Date.now();
      db.prepare(
        `INSERT INTO media_objects (media_key, owner_id, kind, mime_type, auth_source, size_bytes, created_at)
         VALUES (?, ?, 'video', ?, 'bits-draft', ?, ?)`
      ).run(savedVid.mediaKey, myId, savedVid.mimeType, savedVid.sizeBytes, now);

      if (srcPosterKey && MEDIA_KEY_RE.test(srcPosterKey)) {
        const posterMeta = db
          .prepare('SELECT media_key FROM media_objects WHERE media_key = ? AND owner_id = ? AND kind = ?')
          .get(srcPosterKey, comment.author_id, 'photo');
        if (posterMeta) {
          try {
            const { buffer: imgBuf, mimeType: imgMime } = await storage.readMedia(srcPosterKey);
            const savedPoster = await storage.saveVerifiedMedia(imgBuf, imgMime, 'photo');
            copiedPosterKey = savedPoster.mediaKey;
            db.prepare(
              `INSERT INTO media_objects (media_key, owner_id, kind, mime_type, auth_source, size_bytes, created_at)
               VALUES (?, ?, 'photo', ?, 'bits-draft', ?, ?)`
            ).run(savedPoster.mediaKey, myId, savedPoster.mimeType, savedPoster.sizeBytes, now);
          } catch {
            // Optional poster failure does not prevent saving the GIF video itself
          }
        }
      }

      const rawW = Number(parsed.width);
      const rawH = Number(parsed.height);
      const width = Number.isFinite(rawW) ? Math.max(64, Math.min(640, Math.round(rawW))) : 320;
      const height = Number.isFinite(rawH) ? Math.max(64, Math.min(640, Math.round(rawH))) : 240;

      // Redact any @handle outside the saver's circle from the GIF title before storing it
      const rawTitle = typeof parsed.title === 'string' ? parsed.title.trim() : '';
      const readTitle = wordsReaderFor(db, circleWithSelf(db, myId));
      const safeTitle =
        rawTitle && comment.author_id !== myId ? readTitle(rawTitle).text : rawTitle;
      const title = safeTitle ? startOf(safeTitle, MAX_TITLE_LEN) : 'Clip GIF';

      const id = `gif_${crypto.randomBytes(8).toString('hex')}`;
      db.prepare(
        `INSERT INTO saved_gifs (id, owner_id, media_key, poster_key, source_post_id, width, height, title, created_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)`
      ).run(id, myId, copiedVideoKey, copiedPosterKey, width, height, title, now);

      const saved = db.prepare('SELECT * FROM saved_gifs WHERE id = ?').get(id) as unknown as SavedGifRow;
      res.status(201).json({ gif: toDto(saved) });
    } catch (err: unknown) {
      if (copiedVideoKey) {
        db.prepare('DELETE FROM media_objects WHERE media_key = ?').run(copiedVideoKey);
        await discardMedia(db, storage, copiedVideoKey);
      }
      if (copiedPosterKey) {
        db.prepare('DELETE FROM media_objects WHERE media_key = ?').run(copiedPosterKey);
        await discardMedia(db, storage, copiedPosterKey);
      }
      const { statusCode, message } = err as { statusCode?: number; message?: string };
      res.status(statusCode ?? 500).json({ error: statusCode ? message : 'Could not save that GIF right now.' });
    }
  });

  app.delete('/api/gifs/:id', requireAuth, limitChanges, async (req: AuthedRequest, res) => {
    const myId = req.user!.id;
    const id = String(req.params.id);
    const row = db
      .prepare('SELECT id, owner_id FROM saved_gifs WHERE id = ? AND owner_id = ?')
      .get(id, myId) as { id: string; owner_id: string } | undefined;
    if (!row) {
      res.status(404).json({ error: 'GIF not found' });
      return;
    }

    const files = mediaOf(db, 'saved_gifs', 'id = ?', id);
    await deleteWithMedia(db, storage, files, () => {
      db.prepare('DELETE FROM saved_gifs WHERE id = ?').run(id);
    });
    res.json({ ok: true });
  });
}
