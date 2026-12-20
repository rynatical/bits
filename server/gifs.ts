import crypto from 'node:crypto';
import type { Express, RequestHandler } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { AuthedRequest } from './app.ts';
import type { SlidingWindowLimiter } from './auth.ts';
import { areConnected } from './db.ts';
import { deleteWithMedia, mediaOf } from './deletion.ts';
import type { MediaStorageManager } from './storage.ts';
import { startOf } from './textLimits.ts';

const MAX_SAVED_GIFS = 60;
const MAX_TITLE_LEN = 40;
const SAFE_GIF_ID_RE = /^gif_[a-f0-9]{16}$/;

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
