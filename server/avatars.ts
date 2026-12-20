import type { DatabaseSync } from 'node:sqlite';
import express, { Express, Request, RequestHandler } from 'express';
import { getAuthenticatedUser, type SlidingWindowLimiter } from './auth.ts';
import { deleteWithMedia, queueRemoval, removeQueuedFiles } from './deletion.ts';
import { kindAndPlace, routeOf } from './errorLog.ts';
import { inviteIsFromBeforeRemoval } from './friends.ts';
import type { MediaStorageManager } from './storage.ts';
import type { LiveEventBus } from './updates.ts';

/** The app sends a 512 px square, well under this. */
export const MAX_AVATAR_BYTES = 512 * 1024;
const MAX_AVATAR_SIDE = 1024;

/**
 * Marks a profile picture's row in media_objects. It sits next to post media so that GET /media and the
 * daily backup treat both the same, but it never went through the camera check, so posts must refuse it.
 */
export const AVATAR_AUTH_SOURCE = 'profile-picture';

/**
 * Whether a decoder needs this block: frames, tables, scans and restarts, and how the colours are stored.
 * Everything else is left out, because words can hide in it: EXIF with the place and phone, XMP, thumbnails,
 * comments. Also colour profiles, which the app's own pictures do without (their colours are plain sRGB).
 */
function isPartOfPicture(marker: number, payload: Buffer): boolean {
  const startsWith = (id: string) => payload.toString('latin1', 0, id.length) === id;
  if (marker === 0xe0) return payload.length === 14 && startsWith('JFIF\0'); // longer ones hold a thumbnail
  if (marker === 0xee) return payload.length === 12 && startsWith('Adobe');
  return (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc8) || [0xda, 0xdb, 0xdd].includes(marker);
}

/** Returns the picture with nothing hidden in it, or null when the bytes are not a whole, normal-sized JPEG. */
export function cleanAvatarJpeg(buf: Buffer): Buffer | null {
  if (buf.length < 4 || buf.readUInt16BE(0) !== 0xffd8) return null;
  const kept = [buf.subarray(0, 2)];
  let hasSize = false;
  let hasImage = false;

  let pos = 2;
  while (pos + 2 <= buf.length) {
    if (buf[pos] !== 0xff) return null;
    const marker = buf[pos + 1];
    if (marker === 0xd9) {
      if (!hasSize || !hasImage) return null;
      kept.push(buf.subarray(pos, pos + 2));
      return Buffer.concat(kept); // anything after the end of the picture is left behind
    }

    if (pos + 4 > buf.length) return null;
    const length = buf.readUInt16BE(pos + 2);
    let end = pos + 2 + length;
    if (length < 2 || end > buf.length) return null;
    const payload = buf.subarray(pos + 4, end);

    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (payload.length < 5) return null;
      const height = payload.readUInt16BE(1);
      const width = payload.readUInt16BE(3);
      if (!width || !height || width > MAX_AVATAR_SIDE || height > MAX_AVATAR_SIDE) return null;
      hasSize = true;
    }
    if (marker === 0xda) {
      // Image data runs to the next real marker: 0xff00 is an escaped byte, 0xffd0-d7 are restarts.
      hasImage = true;
      while (
        end < buf.length &&
        (buf[end] !== 0xff || buf[end + 1] === 0x00 || (buf[end + 1] >= 0xd0 && buf[end + 1] <= 0xd7))
      ) {
        end++;
      }
    }

    if (isPartOfPicture(marker, payload)) kept.push(buf.subarray(pos, end));
    pos = end;
  }
  return null;
}

interface AvatarRouteDeps {
  db: DatabaseSync;
  storage: MediaStorageManager;
  bus: LiveEventBus;
  limiter: SlidingWindowLimiter;
  requireAuth: RequestHandler;
  /** The same user object every other route returns. */
  publicUser: (userId: string) => unknown;
}

export function mountAvatarRoutes(app: Express, deps: AvatarRouteDeps) {
  const { db, storage, bus, limiter, requireAuth, publicUser } = deps;
  const userId = (req: Request) => (req as Request & { user: { id: string } }).user.id;

  /** The person, and which save their picture came from: a phone that got no answer asks whether it was its own. */
  function current(ownerId: string) {
    const picture = db
      .prepare('SELECT m.client_id FROM users u JOIN media_objects m ON m.media_key = u.avatar_key WHERE u.id = ?')
      .get(ownerId) as { client_id: string | null } | undefined;
    return { user: publicUser(ownerId), saveId: picture?.client_id ?? undefined };
  }

  /** Points the person at a new picture (left out: initials) and deletes the old one. All of it, or nothing. */
  async function replaceAvatar(ownerId: string, addNext?: () => string) {
    // Read here, not from the session: another phone may have changed it while this one was uploading.
    const { avatar_key: oldKey } = db.prepare('SELECT avatar_key FROM users WHERE id = ?').get(ownerId) as {
      avatar_key: string | null;
    };
    if (!oldKey && !addNext) return;
    await deleteWithMedia(db, storage, oldKey ? [oldKey] : [], () => {
      db.prepare('UPDATE users SET avatar_key = ? WHERE id = ?').run(addNext?.() ?? null, ownerId);
    });
    bus.publish('profile.updated', { userId: ownerId });
  }

  /** For a file that was stored and then did not become anybody's picture. */
  async function discard(mediaKey: string) {
    queueRemoval(db, mediaKey);
    await removeQueuedFiles(db, storage, [mediaKey]);
  }

  const limitChanges: RequestHandler = (req, res, next) => {
    const rl = limiter.check(`avatar:${userId(req)}`, 20, 10 * 60_000);
    if (rl.allowed) return next();
    res
      .status(429)
      .setHeader('Retry-After', String(rl.retryAfterSec))
      .json({ error: "You've changed your picture a lot. Try again in a few minutes." });
  };

  const parseJpeg = express.raw({ type: 'image/jpeg', limit: MAX_AVATAR_BYTES });
  const readJpeg: RequestHandler = (req, res, next) =>
    parseJpeg(req, res, (err?: unknown) => {
      if (!err) return next();
      const tooLarge = (err as { status?: number }).status === 413;
      res
        .status(tooLarge ? 413 : 400)
        .json({ error: tooLarge ? 'This picture is too large.' : "This picture didn't arrive. Try again." });
    });

  app.get('/api/profile/avatar', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(current(userId(req)));
  });

  // The body is the JPEG itself: upright, square, at most 1024 px a side.
  app.put('/api/profile/avatar', requireAuth, limitChanges, readJpeg, async (req, res) => {
    const picture = Buffer.isBuffer(req.body) ? cleanAvatarJpeg(req.body) : null;
    if (!picture) {
      res.status(400).json({ error: "This file isn't a picture bits can use. Try another one." });
      return;
    }
    const sentId = req.get('X-Bits-Save-Id') ?? ''; // older versions of the app send none
    const saveId = /^[\w-]{8,64}$/.test(sentId) ? sentId : null;
    let stored: string | undefined;
    try {
      const saved = await storage.saveVerifiedMedia(picture, 'image/jpeg', 'photo');
      stored = saved.mediaKey;
      // Saving takes a moment, in which the account can be deleted or this device signed out
      if (!getAuthenticatedUser(db, req)) {
        await discard(saved.mediaKey);
        res.status(401).json({ error: 'Authentication required' });
        return;
      }
      await replaceAvatar(userId(req), () => {
        db.prepare(
          `INSERT INTO media_objects (media_key, owner_id, kind, mime_type, auth_source, size_bytes, created_at, client_id)
           VALUES (?, ?, 'photo', ?, ?, ?, ?, ?)`
        ).run(saved.mediaKey, userId(req), saved.mimeType, AVATAR_AUTH_SOURCE, saved.sizeBytes, Date.now(), saveId);
        return saved.mediaKey;
      });
      res.json(current(userId(req)));
    } catch (err: unknown) {
      const status = (err as { statusCode?: number }).statusCode;
      if (!status) console.error(`[bits] ${routeOf(req)}: 500 ${kindAndPlace(err)}`);
      if (stored) await discard(stored);
      res.status(status ?? 500).json({
        error: status ? (err as Error).message : "Your picture couldn't be saved. Try again.",
      });
    }
  });

  app.delete('/api/profile/avatar', requireAuth, async (req, res) => {
    await replaceAvatar(userId(req));
    res.json(current(userId(req)));
  });

  // For the invite page, which people see before they have an account. Not kept by the browser, so it
  // stops working with the invite and follows a changed picture.
  app.get('/api/nfc/invites/:code/avatar', async (req, res) => {
    const row = db
      .prepare(
        `SELECT u.id, u.avatar_key, i.created_at FROM nfc_invites i JOIN users u ON u.id = i.creator_user_id
         WHERE i.code = ? AND i.expires_at >= ? AND i.uses < i.max_uses`
      )
      .get(String(req.params.code), Date.now()) as { id: string; avatar_key: string | null; created_at: number } | undefined;
    const viewer = getAuthenticatedUser(db, req);
    const wasRemoved = row && viewer && inviteIsFromBeforeRemoval(db, row.id, viewer.id, row.created_at);
    if (!row?.avatar_key || wasRemoved) {
      res.status(404).json({ error: 'No picture' });
      return;
    }
    await storage.serveMedia(row.avatar_key, req, res, 'private, no-store');
  });
}
