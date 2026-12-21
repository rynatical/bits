import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import express, { Express, NextFunction, Request, Response } from 'express';
import { cleanDisplayName, mountAccountRoutes } from './account.ts';
import { countUnread, markPromptSeen, mountActivityRoutes } from './activity.ts';
import { Attempts, attemptIdOf } from './attempts.ts';
import {
  clearSessionCookie,
  createSession,
  describeDevice,
  endExpiredSessions,
  endSession,
  endUnheardSession,
  extractSessionToken,
  findRecoveryCode,
  generateRecoveryCode,
  getAuthenticatedUser,
  hashSecretAsync,
  hashSessionToken,
  isBetweenTokens,
  isStillSignedIn,
  isValidHandle,
  lockOthersOut,
  logOut,
  normalizeHandle,
  recoveryCodesOf,
  renewSession,
  sessionHashOf,
  SessionUserRow,
  setSessionCookie,
  SlidingWindowLimiter,
  verifySecretAsync,
} from './auth.ts';
import { AVATAR_AUTH_SOURCE, mountAvatarRoutes } from './avatars.ts';
import { countVisibleComments, findReplyTarget, listComments, listVideoReplies } from './comments.ts';
import {
  decryptPayloadAead,
  deserializeHybridKeyPair,
  encryptPayloadAead,
  generateHybridKeyPair,
  hybridDecapsulate,
  HybridKeyPair,
  serializeHybridKeyPair,
  serializeHybridPublicKey,
} from './crypto/pqc.ts';
import {
  areConnected,
  checkpointAndCloseDatabase,
  DEFAULT_NOTIF_PREFS,
  emptyWal,
  getCircleIds,
  inTransaction,
  openBitsDatabase,
  orderedPair,
  parseNotifPrefs,
} from './db.ts';
import { discardMedia, mountDeletionRoutes, removeQueuedFiles } from './deletion.ts';
import { kindAndPlace, kindOf, routeOf } from './errorLog.ts';
import { inviteIsFromBeforeRemoval, mountFriendRoutes, openClaims } from './friends.ts';
import { announcePost, mountNewPostRoutes, postsOffFor } from './newPosts.ts';
import { mountGifRoutes, resolveSavedGifForComment } from './gifs.ts';
import { validateOfficialGifPayload } from './gifValidator.ts';
import { asTyped, circleWithSelf, isHandleTaken, readerFor, readJson, type Reader } from './handles.ts';
import { currentPrompt, DailyPromptScheduler, isOnlyInPrompt, isPromptLockedFor } from './promptScheduler.ts';
import { CaptionWriter, type SubtitleCue } from './captions.ts';
import { computeEndpointKey, WebPushManager } from './push.ts';
import { latestOf } from './replacedTokens.ts';
import { MediaStorageManager, verifyUploadedBufferAuthenticity } from './storage.ts';
import { refuseTooLong, startOf } from './textLimits.ts';
import { GitUpdateManager, LiveEventBus } from './updates.ts';

export interface BitsServerOptions {
  dataDir?: string;
  repoDir?: string;
  publicDir?: string;
  distDir?: string;
  pushOffline?: boolean;
  atRestPqc?: boolean;
  enablePromptScheduler?: boolean;
  /** Speech-to-text service for voice-only Talk posts and video subtitles. Without one there are none. */
  captionsUrl?: string;
  /** Override idle delay (ms) before lazy background video subtitles start (for testing / tuning). */
  captionsVideoIdleDelayMs?: number;
  /** Override gap (ms) between consecutive background video subtitle jobs. */
  captionsVideoGapMs?: number;
  version?: string;
  onGracefulRestart?: () => Promise<void>;
}

export interface BitsServerInstance {
  app: Express;
  db: DatabaseSync;
  storage: MediaStorageManager;
  push: WebPushManager;
  bus: LiveEventBus;
  updates: GitUpdateManager;
  promptScheduler: DailyPromptScheduler;
  captions: CaptionWriter;
  pqcIdentity: HybridKeyPair;
  close: () => Promise<void>;
}

export interface AuthedRequest extends Request {
  user?: SessionUserRow;
}

const MENTION_RE = /(?:^|\s)@([a-z0-9_]{2,24})\b/gi;
const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const PROXY_DATA_URL_RE = /^data:image\/(?:jpeg|webp);base64,[A-Za-z0-9+/=]{4,11000}$/;

function csvSafeCell(raw: string): string {
  const clean = raw.replace(/[\r\n]+/g, ' ').trim();
  const guarded = /^[=+\-@\t]/.test(clean) ? `'${clean}` : clean;
  return `"${guarded.replace(/"/g, '""')}"`;
}
const MEDIA_KEY_RE = /^[a-f0-9]{32}\.[a-z0-9]{2,5}$/;
const MAX_PQC_SESSIONS = 1000;
/** Live events about something `authorId` shared, for that person's circle only. */
const AUTHOR_EVENTS = new Set(['feed.new_post', 'post.updated', 'post.deleted', 'post.comments', 'prompt.answers']);

function extractMentions(text?: string | null): string[] {
  if (!text) return [];
  const found = new Set<string>();
  let match: RegExpExecArray | null;
  const re = new RegExp(MENTION_RE.source, 'gi');
  while ((match = re.exec(text)) !== null) {
    found.add(match[1].toLowerCase());
  }
  return Array.from(found).slice(0, 10);
}

function getOrCreatePqcIdentity(db: DatabaseSync): HybridKeyPair {
  const row = db
    .prepare('SELECT value FROM settings_kv WHERE key = ?')
    .get('pqc_server_identity_v1') as { value: string } | undefined;
  if (row?.value) {
    return deserializeHybridKeyPair(JSON.parse(row.value));
  }
  const kp = generateHybridKeyPair();
  db.prepare(
    'INSERT INTO settings_kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING'
  ).run('pqc_server_identity_v1', JSON.stringify(serializeHybridKeyPair(kp)), Date.now());
  const finalRow = db
    .prepare('SELECT value FROM settings_kv WHERE key = ?')
    .get('pqc_server_identity_v1') as { value: string };
  return deserializeHybridKeyPair(JSON.parse(finalRow.value));
}

function readPackageVersion(repoDir: string): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoDir, 'package.json'), 'utf8')) as {
      version?: string;
    };
    return pkg.version || '1.0.0';
  } catch {
    return '1.0.0';
  }
}

/** `read` is how the person who gets this may read it. Leave it out only for themselves. */
function formatUserPublic(
  row: {
    id: string;
    handle: string;
    display_name: string;
    bio: string;
    current_vibe: string;
    avatar_gradient: string;
    avatar_key: string | null;
    role?: string;
    notif_prefs_json?: string;
    created_at?: number;
  },
  read: Reader = asTyped
) {
  const displayName = read(row.display_name);
  const parts = displayName.trim().split(/\s+/);
  const initials =
    parts.length >= 2
      ? `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
      : displayName.slice(0, 2).toUpperCase();
  return {
    id: row.id,
    handle: row.handle,
    displayName,
    firstName: parts[0] || displayName,
    initials,
    bio: read(row.bio),
    currentVibe: read(row.current_vibe) || undefined,
    avatarGradient: row.avatar_gradient,
    avatarUrl: row.avatar_key ? `/media/${row.avatar_key}` : undefined,
    role: row.role ?? 'member',
    notifPrefs: row.notif_prefs_json ? parseNotifPrefs(row.notif_prefs_json) : undefined,
    createdAt: row.created_at,
  };
}

function relativeTimeLabel(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  const days = Math.floor(diffSec / 86400);
  if (days === 1) return 'Yesterday';
  return `${days}d ago`;
}

function validateProxyDataUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw) return null;
  if (!PROXY_DATA_URL_RE.test(raw)) return null;
  return raw;
}

function sanitizeVideoEdit(
  raw: unknown,
  db: DatabaseSync,
  ownerId: string
): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const safe: Record<string, unknown> = {};

  if (typeof obj.brightness === 'number' && Number.isFinite(obj.brightness)) {
    safe.brightness = Math.max(-40, Math.min(40, Math.round(obj.brightness)));
  }
  if (typeof obj.contrast === 'number' && Number.isFinite(obj.contrast)) {
    safe.contrast = Math.max(-40, Math.min(40, Math.round(obj.contrast)));
  }
  if (typeof obj.overlayText === 'string' && obj.overlayText.trim()) {
    safe.overlayText = obj.overlayText.trim();
  }
  if (typeof obj.overlayTextY === 'number' && Number.isFinite(obj.overlayTextY)) {
    safe.overlayTextY = Math.max(15, Math.min(85, Math.round(obj.overlayTextY)));
  }
  if (typeof obj.secondLayerUrl === 'string' && obj.secondLayerUrl.trim()) {
    const u = obj.secondLayerUrl.trim();
    if (u.startsWith('/media/')) {
      const k = u.slice('/media/'.length);
      if (MEDIA_KEY_RE.test(k)) {
        const owned = db
          .prepare('SELECT 1 FROM media_objects WHERE media_key = ? AND owner_id = ? AND auth_source != ?')
          .get(k, ownerId, AVATAR_AUTH_SOURCE);
        if (owned) safe.secondLayerUrl = u;
      }
    }
  }
  const encoded = JSON.stringify(safe);
  return encoded.length <= 2048 ? encoded : null;
}

export function createBitsServer(options: BitsServerOptions = {}): BitsServerInstance {
  const repoDir = options.repoDir ?? process.cwd();
  const dataDir = options.dataDir ?? process.env.BITS_DATA_DIR ?? path.join(repoDir, 'data');
  const publicDir = options.publicDir ?? path.join(repoDir, 'public');
  const distDir = options.distDir ?? path.join(repoDir, 'dist');
  const version = options.version ?? readPackageVersion(repoDir);

  const db = openBitsDatabase(dataDir);

  const pqcIdentity = getOrCreatePqcIdentity(db);
  const pqcSessions = new Map<string, { key: Uint8Array; expiresAt: number }>();

  const atRestPqc = options.atRestPqc ?? process.env.BITS_AT_REST_PQC === '1';
  const storage = new MediaStorageManager(dataDir, {
    pqcAtRestKeyPair: atRestPqc ? pqcIdentity : undefined,
  });
  const push = new WebPushManager(db, { offline: options.pushOffline });

  const notSent = (err: unknown) => console.error('[push]', kindAndPlace(err));
  /** Nobody waits for a notification, and whatever becomes of it, the thing it is about has happened. */
  const notify = (about: Parameters<WebPushManager['notifyUser']>[0]) => void push.notifyUser(about).catch(notSent);

  const bus = new LiveEventBus(version);
  const limiter = new SlidingWindowLimiter();
  const promptScheduler = new DailyPromptScheduler({
    db,
    push,
    storage,
    bus,
    enabled:
      options.enablePromptScheduler ??
      (process.env.VITEST ? false : process.env.BITS_PROMPT_ENABLED !== '0'),
  });
  const clearingEarlierAnswers = promptScheduler.deleteEarlierAnswers().catch((err) => console.error('[prompt]', kindAndPlace(err)));
  promptScheduler.start();

  let activeApiRequests = 0;
  const captions = new CaptionWriter({
    db,
    storage,
    bus,
    url: options.captionsUrl ?? (process.env.VITEST ? undefined : process.env.BITS_CAPTIONS_URL),
    isBusy: () => activeApiRequests > 0 || storage.getActiveUploadCount() > 0,
    videoIdleDelayMs: options.captionsVideoIdleDelayMs,
    videoGapMs: options.captionsVideoGapMs,
  });
  captions.sweep();

  const updates = new GitUpdateManager({
    repoDir,
    version,
    bus,
    getBusyReasons: () => {
      const reasons: string[] = [];
      const active = storage.getActiveUploadCount();
      if (active > 0) reasons.push(`${active} media upload(s) in flight`);
      return reasons;
    },
    onGracefulRestart: options.onGracefulRestart,
  });

  // A new server has no accounts yet; its first one needs no invite, and the sign-in screen must offer it.
  let hasAccounts = Boolean(db.prepare('SELECT 1 FROM users LIMIT 1').get());

  // Cached non-blocking health snapshot (GC Hub pattern: /healthz never queries SQLite!)
  let healthSnapshot = {
    status: 'ok',
    version,
    bootId: bus.bootId,
    startedAt: bus.startedAt,
    refreshedAt: Date.now(),
  };
  const healthTimer = setInterval(() => {
    healthSnapshot = {
      status: 'ok',
      version,
      bootId: bus.bootId,
      startedAt: bus.startedAt,
      refreshedAt: Date.now(),
    };
  }, 5000);
  healthTimer.unref();

  // Periodic cleanup of expired sessions & expired PQ sessions (fixes M5!)
  endExpiredSessions(db);
  // What is left over when bits stopped in the middle of a deletion, or when the disk was busy
  const tidyUpFiles = () =>
    removeQueuedFiles(db, storage).catch((err) => console.error('[bits] Could not remove deleted files:', kindAndPlace(err)));
  let removingFiles = tidyUpFiles();
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    try {
      endExpiredSessions(db);
    } catch (err) {
      console.error('[bits] Could not end old sign-ins:', kindAndPlace(err));
    }
    emptyWal(db); // texts that were changed, invites that were cancelled
    removingFiles = removingFiles.then(tidyUpFiles);
    for (const [k, v] of pqcSessions) {
      if (v.expiresAt < now) {
        v.key.fill(0);
        pqcSessions.delete(k);
      }
    }
  }, 15 * 60_000);
  cleanupTimer.unref();

  const app = express();
  app.disable('x-powered-by');

  // Fixes H7: opt-in trust proxy ONLY when behind a trusted reverse proxy
  const trustProxyEnv = process.env.BITS_TRUST_PROXY;
  if (trustProxyEnv) {
    if (trustProxyEnv === 'true') app.set('trust proxy', true);
    else if (/^\d+$/.test(trustProxyEnv)) app.set('trust proxy', Number.parseInt(trustProxyEnv, 10));
    else app.set('trust proxy', trustProxyEnv);
  }

  // Tag all app responses with X-Bits-App: 1 + baseline security headers (M-P2-6: clickjacking guard)
  app.use((_req, res, next) => {
    res.setHeader('X-Bits-App', '1');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });

  // Fixes M4: Low global JSON limit (256KB) everywhere; 20MB parser mounted ONLY on /api/media/upload!
  const smallJsonParser = express.json({ limit: '256kb' });
  const uploadJsonParser = express.json({ limit: '20mb' });
  app.use((req, res, next) => {
    if (req.path === '/api/media/upload' && req.method === 'POST') {
      uploadJsonParser(req, res, next);
      return;
    }
    smallJsonParser(req, res, next);
  });

  const isSecureReq = (req: Request) =>
    req.secure ||
    (Boolean(trustProxyEnv) && String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https');

  /** Where links for friends point. Fixes H7 & C-P2-1: BITS_PUBLIC_ORIGIN, then a trusted x-forwarded-host, then Host. */
  const publicOrigin = (req: Request): string => {
    const configured = process.env.BITS_PUBLIC_ORIGIN?.replace(/\/+$/, '');
    if (configured) return configured;
    const fwdHost =
      trustProxyEnv && typeof req.headers['x-forwarded-host'] === 'string'
        ? req.headers['x-forwarded-host'].split(',')[0].trim()
        : '';
    const rawHost = fwdHost || String(req.headers.host ?? 'localhost:5173');
    const safeHost = /^[A-Za-z0-9.\-:[\]]+$/.test(rawHost) ? rawHost : 'localhost:5173';
    return `${isSecureReq(req) ? 'https' : 'http'}://${safeHost}`;
  };

  // Fixes H5: CSRF protection on cookie-authenticated /api/* mutations!
  const allowedOriginHost = (req: Request): Set<string> => {
    const hosts = new Set<string>();
    const reqHost = req.headers.host;
    if (reqHost) hosts.add(reqHost.toLowerCase());
    if (trustProxyEnv && typeof req.headers['x-forwarded-host'] === 'string') {
      const fwd = req.headers['x-forwarded-host'].split(',')[0].trim().toLowerCase();
      if (fwd) hosts.add(fwd);
    }
    if (process.env.BITS_PUBLIC_ORIGIN) {
      try {
        hosts.add(new URL(process.env.BITS_PUBLIC_ORIGIN).host.toLowerCase());
      } catch {
        // ignore invalid env
      }
    }
    return hosts;
  };

  app.use('/api', (req, res, next) => {
    // Track interactive traffic (ignoring long-lived SSE and passive live polls) so video subtitles
    // wait lazily until server resources open up.
    const countsAsLoad = req.path !== '/events' && req.path !== '/live';
    if (countsAsLoad) {
      activeApiRequests++;
      const isMutation = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
      if (isMutation) captions.noteActivity();
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        activeApiRequests = Math.max(0, activeApiRequests - 1);
        if (isMutation) captions.noteActivity();
      };
      res.once('finish', finish);
      res.once('close', finish);
    }

    // Never cache private API JSON, viewer-dependent previews, or recovery-code payloads
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      next();
      return;
    }

    const secFetchSite = String(req.headers['sec-fetch-site'] ?? '').toLowerCase();
    if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
      res.status(403).json({ error: 'Cross-site request blocked (CSRF protection)' });
      return;
    }

    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (originHeader) {
      try {
        const originHost = new URL(originHeader).host.toLowerCase();
        const allowed = allowedOriginHost(req);
        if (!allowed.has(originHost)) {
          res.status(403).json({ error: 'Cross-origin request blocked (CSRF protection)' });
          return;
        }
      } catch {
        res.status(403).json({ error: 'Malformed Origin header blocked' });
        return;
      }
    }

    // For browser-originated cookie-auth mutations, also require custom X-Bits-Client: 1 header
    const hasCookieSession = (req.headers.cookie ?? '').includes('bits_session=');
    const hasBearer = Boolean(req.headers.authorization?.startsWith('Bearer '));
    if (
      hasCookieSession &&
      !hasBearer &&
      (originHeader || secFetchSite || req.headers.referer) &&
      req.headers['x-bits-client'] !== '1'
    ) {
      res.status(403).json({ error: 'Missing X-Bits-Client header' });
      return;
    }

    next();
  });

  const requireAuth = (req: AuthedRequest, res: Response, next: NextFunction) => {
    const user = getAuthenticatedUser(db, req);
    if (!user && isBetweenTokens(db, req)) {
      // The app goes by the code, so the words can change
      res.status(409).json({ error: 'One moment. Please try again.', code: 'answer-outstanding' });
      return;
    }
    if (!user) {
      endUnheardSession(db, req);
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    req.user = user;
    next();
  };

  /** Also with the token from before a password change whose answer may have got lost. */
  const requireAuthOrRetry = (req: AuthedRequest, res: Response, next: NextFunction) => {
    const user = getAuthenticatedUser(db, req, true);
    if (!user) return requireAuth(req, res, next);
    req.user = user;
    next();
  };

  const requireAdmin = (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.user || req.user.role !== 'admin') {
      res.status(403).json({ error: 'Host admin privileges required' });
      return;
    }
    next();
  };

  /**
   * Resolves a verified media reference to an upload the caller owns.
   * Rejects arbitrary external URLs or unowned mediaKeys (fixes H1!).
   */
  function resolveVerifiedMediaRef(
    ownerId: string,
    opts: {
      mediaKey?: unknown;
      mediaUrl?: unknown;
      expectedKind: 'photo' | 'video' | 'audio';
    }
  ): { ok: true; key: string | null; url: string | null; authSource: string } | { ok: false; error: string } {
    const key = typeof opts.mediaKey === 'string' ? opts.mediaKey.trim() : '';
    const url = typeof opts.mediaUrl === 'string' ? opts.mediaUrl.trim() : '';

    if (key) {
      if (!MEDIA_KEY_RE.test(key)) {
        return { ok: false, error: 'Invalid media key format' };
      }
      const row = db
        .prepare('SELECT media_key, owner_id, kind, auth_source FROM media_objects WHERE media_key = ?')
        .get(key) as { media_key: string; owner_id: string; kind: string; auth_source: string } | undefined;
      // Profile pictures skip the camera check, so they are not media anyone can post.
      if (!row || row.owner_id !== ownerId || row.auth_source === AVATAR_AUTH_SOURCE) {
        return { ok: false, error: 'Media object not found or not owned by caller' };
      }
      // Fixes H-P2-2: prevent kind confusion (e.g. uploading unverified MP4 as kind='audio' then attaching as videoKey!)
      if (row.kind !== opts.expectedKind) {
        return { ok: false, error: `Media object kind (${row.kind}) does not match expected ${opts.expectedKind}` };
      }
      return { ok: true, key: row.media_key, url: `/media/${row.media_key}`, authSource: row.auth_source };
    }

    if (url) {
      // Allow /media/<ownedKey> shorthand if client passes mediaUrl derived from uploadMedia
      if (url.startsWith('/media/')) {
        const extractedKey = url.slice('/media/'.length);
        return resolveVerifiedMediaRef(ownerId, {
          mediaKey: extractedKey,
          expectedKind: opts.expectedKind,
        });
      }
      return {
        ok: false,
        error: 'Photos, videos and recordings have to be uploaded through bits first',
      };
    }

    return { ok: true, key: null, url: null, authSource: 'bits-camera' };
  }

  // =========================================================================
  // 1. UNAUTHENTICATED PWA & HEALTH ENDPOINTS (GC Hub critical rules!)
  // =========================================================================
  app.get('/sw.js', (_req, res) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    // `private` because Cloudflare stores .js files and rewrites plain no-cache to max-age=4h.
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('Service-Worker-Allowed', '/');
    const swPath = path.join(publicDir, 'sw.js');
    if (fs.existsSync(swPath)) {
      res.sendFile('sw.js', { root: publicDir });
    } else {
      res.send('self.addEventListener("install",()=>self.skipWaiting());');
    }
  });

  app.get('/manifest.webmanifest', (_req, res) => {
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    const mfPath = path.join(publicDir, 'manifest.webmanifest');
    if (fs.existsSync(mfPath)) {
      res.sendFile('manifest.webmanifest', { root: publicDir });
    } else {
      res.json({ name: 'bits', short_name: 'bits', display: 'standalone', theme_color: '#000000' });
    }
  });

  app.get('/healthz', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ...healthSnapshot,
      firstAccount: !hasAccounts,
      writesCaptions: captions.isSetUp,
      uptimeSec: Math.floor((Date.now() - bus.startedAt) / 1000),
    });
  });

  // =========================================================================
  // 2. POST-QUANTUM HYBRID HANDSHAKE (ML-KEM-768 + X25519 + AES-256-GCM)
  // Nothing the app sends is sealed with this key yet, so it is a test tool for the admin account.
  // =========================================================================
  app.get('/api/pqc/public-key', requireAuth, requireAdmin, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(serializeHybridPublicKey(pqcIdentity));
  });

  app.post('/api/pqc/handshake', requireAuth, requireAdmin, (req, res) => {
    const rl = limiter.check(`pqc:hs:${req.ip}`, 30, 60_000);
    if (!rl.allowed) {
      res.status(429).setHeader('Retry-After', String(rl.retryAfterSec)).json({ error: 'Too many PQ handshakes' });
      return;
    }

    try {
      const { mlkemCiphertext, x25519EphemeralPublicKey, salt } = req.body ?? {};
      if (
        typeof mlkemCiphertext !== 'string' ||
        typeof x25519EphemeralPublicKey !== 'string' ||
        typeof salt !== 'string'
      ) {
        res.status(400).json({ error: 'Missing PQ handshake parameters' });
        return;
      }

      const shared = hybridDecapsulate(
        pqcIdentity,
        new Uint8Array(Buffer.from(mlkemCiphertext, 'base64url')),
        new Uint8Array(Buffer.from(x25519EphemeralPublicKey, 'base64url')),
        new Uint8Array(Buffer.from(salt, 'base64url'))
      );

      const pqcSessionId = `pqc_${crypto.randomBytes(12).toString('hex')}`;
      const expiresAt = Date.now() + 12 * 3600 * 1000;

      // Hard cap on pqcSessions with FIFO eviction + key zeroing (fixes H6!)
      const now = Date.now();
      if (pqcSessions.size >= MAX_PQC_SESSIONS) {
        for (const [k, v] of pqcSessions) {
          if (v.expiresAt < now) {
            v.key.fill(0);
            pqcSessions.delete(k);
          }
        }
        while (pqcSessions.size >= MAX_PQC_SESSIONS) {
          const oldest = pqcSessions.keys().next().value;
          if (!oldest) break;
          pqcSessions.get(oldest)?.key.fill(0);
          pqcSessions.delete(oldest);
        }
      }
      pqcSessions.set(pqcSessionId, { key: shared, expiresAt });

      const confirm = encryptPayloadAead(
        shared,
        new TextEncoder().encode(JSON.stringify({ status: 'quantum-ready', keyId: pqcIdentity.keyId })),
        pqcSessionId
      );

      res.json({
        pqcSessionId,
        algorithm: 'ML-KEM-768+X25519+AES-256-GCM',
        keyId: pqcIdentity.keyId,
        expiresAt,
        confirm,
      });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'PQ handshake failed' });
    }
  });

  app.post('/api/pqc/echo', requireAuth, requireAdmin, (req, res) => {
    const rl = limiter.check(`pqc:echo:${req.ip}`, 60, 60_000);
    if (!rl.allowed) {
      res.status(429).setHeader('Retry-After', String(rl.retryAfterSec)).json({ error: 'Rate limit reached' });
      return;
    }

    const { pqcSessionId, sealed } = req.body ?? {};
    const sess = typeof pqcSessionId === 'string' ? pqcSessions.get(pqcSessionId) : undefined;
    if (!sess || sess.expiresAt < Date.now()) {
      res.status(401).json({ error: 'Expired or invalid PQ session' });
      return;
    }
    try {
      const opened = decryptPayloadAead(sess.key, sealed, pqcSessionId);
      const reply = encryptPayloadAead(sess.key, opened, pqcSessionId);
      res.json({ sealed: reply });
    } catch {
      res.status(400).json({ error: 'AEAD authentication failed' });
    }
  });

  // =========================================================================
  // 3. AUTHENTICATION, NOTES RECOVERY CODE & FORGOT PASSWORD
  // =========================================================================
  const readerOf = (userId: string) => readerFor(db, circleWithSelf(db, userId));

  const INVITE_DOES_NOT_WORK = 'Check the link, or ask your friend for a new invite.';

  /** Why this invite lets nobody in, in words for the person who opened it. Null while it works. */
  function whyInviteFails(code: string): string | null {
    const invite = db.prepare('SELECT uses, max_uses, expires_at FROM nfc_invites WHERE code = ?').get(code) as
      | { uses: number; max_uses: number; expires_at: number }
      | undefined;
    if (!invite) return INVITE_DOES_NOT_WORK;
    if (invite.expires_at < Date.now()) return 'This invite has expired. Ask your friend for a new one.';
    if (invite.uses >= invite.max_uses) {
      return 'This invite has been used as often as it can be. Ask your friend for a new one.';
    }
    return null;
  }

  function connectViaInviteCode(
    inviteCode: string,
    joiningUserId: string,
    joiningDisplayName: string
  ): { handle: string; displayName: string; id: string } | null {
    const inv = db
      .prepare(
        'SELECT code, creator_user_id, label, uses, max_uses, expires_at, created_at FROM nfc_invites WHERE code = ?'
      )
      .get(inviteCode.trim()) as
      | {
          code: string;
          creator_user_id: string;
          label: string;
          uses: number;
          max_uses: number;
          expires_at: number;
          created_at: number;
        }
      | undefined;

    if (!inv || inv.expires_at < Date.now() || inv.uses >= inv.max_uses) return null;
    if (inv.creator_user_id === joiningUserId) return null;
    if (inviteIsFromBeforeRemoval(db, inv.creator_user_id, joiningUserId, inv.created_at)) return null;

    const [a, b] = orderedPair(inv.creator_user_id, joiningUserId);
    const info = db
      .prepare(
        `INSERT INTO connections (user_a, user_b, met_via, met_context, created_at)
         VALUES (?, ?, 'nfc', ?, ?)
         ON CONFLICT(user_a, user_b) DO NOTHING`
      )
      .run(a, b, inv.label || 'Connected in person via NFC', Date.now());

    if (Number(info.changes) > 0) {
      db.prepare('UPDATE nfc_invites SET uses = uses + 1 WHERE code = ?').run(inv.code);
      notify({
        userId: inv.creator_user_id,
        kind: 'nfc_connect',
        actorId: joiningUserId,
        title: 'bits',
        body: `${joiningDisplayName} is in your circle now`,
        url: '/',
      });
      bus.publish('circle.connected', { userA: a, userB: b });
    }

    const creator = db
      .prepare('SELECT id, handle, display_name FROM users WHERE id = ?')
      .get(inv.creator_user_id) as { id: string; handle: string; display_name: string } | undefined;
    return creator
      ? { id: creator.id, handle: creator.handle, displayName: readerOf(joiningUserId)(creator.display_name) }
      : null;
  }

  /** Signup is invite-only: a live invite, or a waitlist claim token that was given out for one. */
  function mayRegister(inviteCode: string, waitlistClaimToken: string): boolean {
    if (!db.prepare('SELECT 1 FROM users LIMIT 1').get()) return true; // the host's own first account
    const invite = db
      .prepare('SELECT 1 FROM nfc_invites WHERE code = ? AND expires_at >= ? AND uses < max_uses')
      .get(inviteCode, Date.now());
    if (invite) return true;
    return openClaims(db, hashSessionToken(waitlistClaimToken)).length > 0;
  }

  /**
   * Retroactively connects a newly registered user with the friends who tapped them in on the TestFlight
   * waitlist. Only the claim token counts: an email address is not proof of who is signing up.
   */
  function claimWaitlistReferrals(
    joiningUserId: string,
    joiningDisplayName: string,
    waitlistClaimToken: string
  ): Array<{ id: string; handle: string; displayName: string }> {
    if (!waitlistClaimToken) return [];
    const tokenHash = hashSessionToken(waitlistClaimToken);

    const connectedFriends: Array<{ id: string; handle: string; displayName: string }> = [];
    const now = Date.now();

    for (const ref of openClaims(db, tokenHash)) {
      const [a, b] = orderedPair(ref.inviter_user_id, joiningUserId);
      const info = db
        .prepare(
          `INSERT INTO connections (user_a, user_b, met_via, met_context, created_at)
           VALUES (?, ?, 'nfc', ?, ?)
           ON CONFLICT(user_a, user_b) DO NOTHING`
        )
        .run(a, b, ref.met_context || 'Tapped in person via NFC (Waitlist)', now);

      if (Number(info.changes) > 0) {
        db.prepare('UPDATE nfc_invites SET uses = uses + 1 WHERE code = ?').run(ref.invite_code);
        notify({
          userId: ref.inviter_user_id,
          kind: 'nfc_connect',
          actorId: joiningUserId,
          title: 'bits',
          body: `${joiningDisplayName} is in your circle now`,
          url: '/',
        });
        bus.publish('circle.connected', { userA: a, userB: b });
      }

      const inviter = db
        .prepare('SELECT id, handle, display_name FROM users WHERE id = ?')
        .get(ref.inviter_user_id) as { id: string; handle: string; display_name: string } | undefined;
      if (inviter) {
        connectedFriends.push({
          id: inviter.id,
          handle: inviter.handle,
          displayName: readerOf(joiningUserId)(inviter.display_name),
        });
      }
    }

    // Also when the invite is over and somebody else let them in: the email address goes when the account does
    db.prepare(
      `UPDATE waitlist_signups SET status = 'joined', joined_user_id = ?, updated_at = ?
       WHERE claim_token_hash = ? OR id IN (SELECT waitlist_id FROM waitlist_referrals WHERE claim_token_hash = ?)`
    ).run(joiningUserId, now, tokenHash, tokenHash);
    db.prepare('UPDATE waitlist_referrals SET claim_token_hash = NULL WHERE claim_token_hash = ?').run(tokenHash);

    return connectedFriends;
  }

  /** The sign-in that an answer brought, by its hash, and the password that belongs to it */
  interface SignedIn {
    userId: string;
    tokenHash: string;
    passwordHash: string;
  }
  /**
   * The answer to that got lost, and the same was sent again. Nobody saw the recovery code or got the sign-in,
   * so new ones take their place. False when the account has changed since.
   */
  async function signInAgain(req: Request, res: Response, done: SignedIn, recoveryCode: string): Promise<boolean> {
    const codeHash = await hashSecretAsync(recoveryCode);
    const renewed = db
      .prepare('UPDATE users SET recovery_code_hash = ? WHERE id = ? AND password_hash = ?')
      .run(codeHash, done.userId, done.passwordHash);
    if (Number(renewed.changes) === 0) return false;
    endSession(db, done.userId, latestOf(done.tokenHash));
    done.tokenHash = signIn(req, res, done.userId);
    return true;
  }
  /** Signs this device in and returns the hash of its token. */
  function signIn(req: Request, res: Response, userId: string): string {
    const { token } = createSession(db, userId, describeDevice(String(req.headers['user-agent'] ?? '')));
    setSessionCookie(res, token, isSecureReq(req));
    return hashSessionToken(token);
  }

  const signUps = new Attempts<SignedIn & { connections: { connectedWith: unknown; retroactiveConnections: unknown } }>();
  app.post('/api/auth/register', (req, res) => signUps.inTurn(attemptIdOf(req), () => register(req, res)));

  async function register(req: Request, res: Response) {
    const rl = limiter.check(`reg:${req.ip}`, 20, 60_000);
    if (!rl.allowed) {
      res.status(429).setHeader('Retry-After', String(rl.retryAfterSec)).json({ error: 'Too many attempts. Wait a minute and try again.' });
      return;
    }

    const handle = normalizeHandle(String(req.body?.handle ?? ''));
    const displayName = cleanDisplayName(String(req.body?.displayName ?? ''));
    const password = String(req.body?.password ?? '');
    const inviteCode = typeof req.body?.inviteCode === 'string' ? req.body.inviteCode.trim() : '';
    const waitlistClaimToken =
      typeof req.body?.waitlistClaimToken === 'string' ? req.body.waitlistClaimToken.trim() : '';

    if (!isValidHandle(handle)) {
      res.status(400).json({ error: 'Handle must be 2 to 24 letters, numbers, or underscores' });
      return;
    }
    if (displayName.length < 1) {
      res.status(400).json({ error: 'Display name is required' });
      return;
    }
    if (refuseTooLong(res, { name: displayName })) return;
    if (password.length < 8 || password.length > 128) {
      res.status(400).json({ error: 'Password must be between 8 and 128 characters' });
      return;
    }
    const id = attemptIdOf(req);
    const attempt = id && `${handle}:${id}`;
    const recoveryCode = generateRecoveryCode();
    const welcome = (userId: string, connections: object) => {
      const userRow = db
        .prepare(
          'SELECT id, handle, display_name, bio, current_vibe, avatar_gradient, avatar_key, role, notif_prefs_json, created_at FROM users WHERE id = ?'
        )
        .get(userId) as unknown as SessionUserRow;
      res.status(201).json({ user: formatUserPublic(userRow), recoveryCode, ...connections });
    };

    const done = signUps.get(attempt);
    if (done && (await verifySecretAsync(password, done.passwordHash))) {
      if (await signInAgain(req, res, done, recoveryCode)) return welcome(done.userId, done.connections);
    }

    const refuse = () => {
      if (!mayRegister(inviteCode, waitlistClaimToken)) {
        res.status(403).json({
          error:
            (inviteCode && whyInviteFails(inviteCode)) ||
            'bits is invite-only. Ask a friend who is already here for an invite.',
        });
        return true;
      }
      if (isHandleTaken(db, handle)) {
        res.status(409).json({ error: 'That handle is already taken' });
        return true;
      }
      return false;
    };
    if (refuse()) return;

    const [passwordHash, recoveryHash] = await Promise.all([
      hashSecretAsync(password),
      hashSecretAsync(recoveryCode),
    ]);
    // Hashing takes a moment: the invite may have ended, and the handle been taken, in the meantime
    if (refuse()) return;

    const userCount = (db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c;
    const role = userCount === 0 ? 'admin' : 'member';
    const userId = `u_${crypto.randomBytes(8).toString('hex')}`;
    const now = Date.now();

    db.prepare(
      `INSERT INTO users (id, handle, display_name, bio, current_vibe, password_hash, recovery_code_hash, role, notif_prefs_json, created_at)
       VALUES (?, ?, ?, '', '', ?, ?, ?, ?, ?)`
    ).run(userId, handle, displayName, passwordHash, recoveryHash, role, JSON.stringify(DEFAULT_NOTIF_PREFS), now);

    hasAccounts = true;

    const retroactiveConnections = claimWaitlistReferrals(userId, displayName, waitlistClaimToken);
    const directConnected = inviteCode ? connectViaInviteCode(inviteCode, userId, displayName) : null;
    const connections = { connectedWith: directConnected ?? retroactiveConnections[0] ?? null, retroactiveConnections };
    signUps.set(attempt, { userId, tokenHash: signIn(req, res, userId), passwordHash, connections });
    welcome(userId, connections);
  }

  app.post('/api/auth/login', async (req, res) => {
    const rl = limiter.check(`login:${req.ip}`, 30, 60_000);
    if (!rl.allowed) {
      res.status(429).setHeader('Retry-After', String(rl.retryAfterSec)).json({ error: 'Too many attempts. Wait a minute and try again.' });
      return;
    }

    const handle = normalizeHandle(String(req.body?.handle ?? ''));
    const password = String(req.body?.password ?? '');
    const inviteCode = typeof req.body?.inviteCode === 'string' ? req.body.inviteCode.trim() : '';

    const row = db
      .prepare(
        'SELECT id, handle, display_name, bio, current_vibe, avatar_gradient, avatar_key, role, notif_prefs_json, password_hash, created_at FROM users WHERE handle = ?'
      )
      .get(handle) as (SessionUserRow & { password_hash: string }) | undefined;

    // Constant-time non-blocking verification even when user does not exist (fixes H7!)
    const valid = await verifySecretAsync(password, row?.password_hash);
    // Checking takes a moment, and the password may have been changed meanwhile to keep somebody out
    const now = db.prepare('SELECT password_hash FROM users WHERE handle = ?').get(handle) as
      | { password_hash: string }
      | undefined;
    if (!row || !valid || now?.password_hash !== row.password_hash) {
      res.status(401).json({ error: 'Invalid handle or password' });
      return;
    }

    const connectedWith = inviteCode ? connectViaInviteCode(inviteCode, row.id, row.display_name) : null;
    signIn(req, res, row.id);

    res.json({
      user: formatUserPublic(row),
      connectedWith,
    });
  });

  const recoveries = new Attempts<SignedIn & { codeHash: string; ended: ReturnType<typeof lockOthersOut> }>();
  app.post('/api/auth/recover', (req, res) => recoveries.inTurn(attemptIdOf(req), () => recover(req, res)));

  async function recover(req: Request, res: Response) {
    const rl = limiter.check(`recover:${req.ip}`, 10, 60_000);
    if (!rl.allowed) {
      res.status(429).setHeader('Retry-After', String(rl.retryAfterSec)).json({ error: 'Too many attempts. Wait a minute and try again.' });
      return;
    }

    const handle = normalizeHandle(String(req.body?.handle ?? ''));
    const { recoveryCode } = req.body ?? {};
    const newPassword = String(req.body?.newPassword ?? '');

    if (newPassword.length < 8 || newPassword.length > 128) {
      res.status(400).json({ error: 'New password must be 8 to 128 characters' });
      return;
    }

    const row = db
      .prepare(
        'SELECT id, handle, display_name, bio, current_vibe, avatar_gradient, avatar_key, role, notif_prefs_json, created_at FROM users WHERE handle = ?'
      )
      .get(handle) as SessionUserRow | undefined;

    const nextRecoveryCode = generateRecoveryCode();
    const id = attemptIdOf(req);
    const attempt = id && `${handle}:${id}`;
    const done = recoveries.get(attempt);
    if (row && done) {
      const [isCode, isPassword] = await Promise.all([
        findRecoveryCode(recoveryCode, [done.codeHash]),
        verifySecretAsync(newPassword, done.passwordHash),
      ]);
      if (isCode && isPassword && (await signInAgain(req, res, done, nextRecoveryCode))) {
        res.json({ user: formatUserPublic(row), recoveryCode: nextRecoveryCode, ...done.ended });
        return;
      }
    }

    const codeHash = await findRecoveryCode(recoveryCode, recoveryCodesOf(db, row?.id));
    if (!row || !codeHash) {
      res.status(401).json({ error: 'Invalid handle or recovery code' });
      return;
    }

    const [newPassHash, nextRecHash] = await Promise.all([
      hashSecretAsync(newPassword),
      hashSecretAsync(nextRecoveryCode),
    ]);

    const ended = inTransaction(db, () => {
      // A code works once: whoever sent the same one a moment earlier has used it up
      if (!recoveryCodesOf(db, row.id).includes(codeHash)) return null;
      db.prepare('UPDATE users SET password_hash = ?, recovery_code_hash = ? WHERE id = ?').run(newPassHash, nextRecHash, row.id);
      return lockOthersOut(db, row.id, null);
    });
    if (!ended) {
      res.status(401).json({ error: 'Invalid handle or recovery code' });
      return;
    }

    const tokenHash = signIn(req, res, row.id);
    recoveries.set(attempt, { userId: row.id, tokenHash, passwordHash: newPassHash, codeHash, ended });
    res.json({
      user: formatUserPublic(row),
      recoveryCode: nextRecoveryCode,
      ...ended,
    });
  }

  app.post('/api/auth/logout', (req, res) => {
    const token = extractSessionToken(req);
    if (token) {
      logOut(db, req);
    }
    clearSessionCookie(res, isSecureReq(req));
    res.setHeader('Clear-Site-Data', '"cache"');
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuthOrRetry, (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    renewSession(db, req, res, req.user!.session_expires_at!, isSecureReq(req));
    res.json({ user: formatUserPublic(req.user!) });
  });

  app.patch('/api/profile', requireAuth, (req: AuthedRequest, res) => {
    const bio = typeof req.body?.bio === 'string' ? req.body.bio.trim() : req.user!.bio;
    const currentVibe =
      typeof req.body?.currentVibe === 'string' ? req.body.currentVibe.trim() : req.user!.current_vibe;
    const displayName =
      typeof req.body?.displayName === 'string' ? cleanDisplayName(req.body.displayName) : req.user!.display_name;
    if (!displayName) {
      res.status(400).json({ error: 'Your name cannot be empty' });
      return;
    }
    const newName = displayName === req.user!.display_name ? undefined : displayName;
    if (refuseTooLong(res, { name: newName, bio, vibe: currentVibe })) return;
    db.prepare('UPDATE users SET bio = ?, current_vibe = ?, display_name = ? WHERE id = ?').run(
      bio,
      currentVibe,
      displayName,
      req.user!.id
    );
    bus.publish('profile.updated', { userId: req.user!.id });
    const updated = db
      .prepare(
        'SELECT id, handle, display_name, bio, current_vibe, avatar_gradient, avatar_key, role, notif_prefs_json, created_at FROM users WHERE id = ?'
      )
      .get(req.user!.id) as unknown as SessionUserRow;
    res.json({ user: formatUserPublic(updated) });
  });

  mountAvatarRoutes(app, {
    db,
    storage,
    bus,
    limiter,
    requireAuth,
    publicUser: (id) =>
      formatUserPublic(
        db
          .prepare(
            'SELECT id, handle, display_name, bio, current_vibe, avatar_gradient, avatar_key, role, notif_prefs_json, created_at FROM users WHERE id = ?'
          )
          .get(id) as unknown as SessionUserRow
      ),
  });

  // =========================================================================
  // 4. MUTUAL CIRCLE & NFC INVITE LINKS (iPhone + Android + Non-Account Onboarding)
  // =========================================================================
  app.get('/api/circle', requireAuth, (req: AuthedRequest, res) => {
    const myId = req.user!.id;
    const friendIds = getCircleIds(db, myId);
    const mySet = new Set(friendIds);
    const read = readerOf(myId);

    const friends = friendIds.map((fid) => {
      const u = db
        .prepare(
          'SELECT id, handle, display_name, bio, current_vibe, avatar_gradient, avatar_key, created_at FROM users WHERE id = ?'
        )
        .get(fid) as unknown as SessionUserRow;
      const [a, b] = orderedPair(myId, fid);
      const conn = db
        .prepare('SELECT met_context, created_at FROM connections WHERE user_a = ? AND user_b = ?')
        .get(a, b) as { met_context: string; created_at: number };
      const theirCircle = getCircleIds(db, fid);
      const mutualFriendIds = theirCircle.filter((x) => x !== myId && mySet.has(x));
      return {
        ...formatUserPublic(u, read),
        metContext: read(conn?.met_context ?? 'Connected in person via NFC'),
        metViaNfcDate: new Date(conn?.created_at ?? Date.now()).toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
        }),
        mutualFriendIds,
      };
    });

    res.json({ friends });
  });

  app.post('/api/nfc/invites', requireAuth, (req: AuthedRequest, res) => {
    const rl = limiter.check(`nfc:create:${req.user!.id}`, 20, 60_000);
    if (!rl.allowed) {
      res.status(429).setHeader('Retry-After', String(rl.retryAfterSec)).json({ error: 'Too many invite creations' });
      return;
    }

    const now = Date.now();
    if (req.body?.reuse === true) {
      // Not one that ends within a day, nor one from before a friend was removed: it could not bring them back
      const open = db
        .prepare(
          `SELECT code, label, expires_at FROM nfc_invites
           WHERE creator_user_id = ? AND uses = 0 AND expires_at > ? AND created_at > COALESCE(
             (SELECT MAX(removed_at) FROM connection_removals WHERE user_a = ? OR user_b = ?), 0)
           ORDER BY created_at DESC, rowid DESC LIMIT 1`
        )
        .get(req.user!.id, now + 24 * 3600 * 1000, req.user!.id, req.user!.id) as
        | { code: string; label: string; expires_at: number }
        | undefined;
      if (open) {
        const path = `/connect/${open.code}`;
        res.json({
          invite: { code: open.code, label: open.label, url: `${publicOrigin(req)}${path}`, path, expiresAt: open.expires_at },
        });
        return;
      }
    }

    const code = crypto.randomBytes(6).toString('base64url');
    const label = startOf(String(req.body?.label ?? 'Invite link').trim(), 60);
    const expiresAt = now + 14 * 24 * 3600 * 1000;
    db.prepare(
      `INSERT INTO nfc_invites (code, creator_user_id, label, uses, max_uses, expires_at, created_at)
       VALUES (?, ?, ?, 0, 25, ?, ?)`
    ).run(code, req.user!.id, label, expiresAt, now);

    res.status(201).json({
      invite: {
        code,
        label,
        url: `${publicOrigin(req)}/connect/${code}`,
        path: `/connect/${code}`,
        expiresAt,
      },
    });
  });

  app.get('/api/nfc/invites/:code', (req, res) => {
    const inv = db
      .prepare('SELECT code, creator_user_id, label, created_at FROM nfc_invites WHERE code = ?')
      .get(String(req.params.code)) as
      | {
          code: string;
          creator_user_id: string;
          label: string;
          created_at: number;
        }
      | undefined;

    const problem = whyInviteFails(String(req.params.code));
    if (!inv || problem) {
      res.status(404).json({ error: problem });
      return;
    }

    const creator = db
      .prepare('SELECT id, handle, display_name, bio, current_vibe, avatar_gradient, avatar_key FROM users WHERE id = ?')
      .get(inv.creator_user_id) as unknown as SessionUserRow;
    // Whoever holds the link may know who made it, and nobody else they are not friends with
    const viewer = getAuthenticatedUser(db, req);
    const read = readerFor(db, new Set([creator.id, ...(viewer ? circleWithSelf(db, viewer.id) : [])]));
    const pub = formatUserPublic(creator, read);
    const wasRemoved = viewer && inviteIsFromBeforeRemoval(db, creator.id, viewer.id, inv.created_at);
    res.setHeader('Vary', 'Cookie');
    res.json({
      code: inv.code,
      label: read(inv.label),
      inviter: {
        id: pub.id,
        handle: pub.handle,
        displayName: pub.displayName,
        initials: pub.initials,
        avatarGradient: pub.avatarGradient,
        avatarUrl: pub.avatarUrl && !wasRemoved ? `/api/nfc/invites/${inv.code}/avatar` : undefined,
      },
    });
  });

  app.post('/api/nfc/invites/:code/accept', requireAuth, (req: AuthedRequest, res) => {
    const code = String(req.params.code);
    const connected = connectViaInviteCode(code, req.user!.id, req.user!.display_name);
    if (!connected) {
      const own = db.prepare('SELECT 1 FROM nfc_invites WHERE code = ? AND creator_user_id = ?').get(code, req.user!.id);
      const error = own
        ? 'This is your own invite. Let a friend open it.'
        : INVITE_DOES_NOT_WORK; // the same as for a made-up one: nobody learns that they were removed
      res.status(404).json({ error: whyInviteFails(code) ?? error });
      return;
    }
    res.json({ ok: true, connectedWith: connected });
  });

  // =========================================================================
  // 4B. NFC TESTFLIGHT WAITLIST SIGNUP (Required Apple ID Email + Retroactive Tap Memory)
  // =========================================================================
  app.post('/api/waitlist', (req, res) => {
    const rl = limiter.check(`waitlist:${req.ip}`, 15, 60_000);
    if (!rl.allowed) {
      res.status(429).setHeader('Retry-After', String(rl.retryAfterSec)).json({ error: 'Too many attempts. Wait a minute and try again.' });
      return;
    }

    const appleIdEmail = String(req.body?.appleIdEmail ?? '').trim().toLowerCase();
    const displayName = startOf(String(req.body?.displayName ?? '').trim(), 60);
    const deviceType = req.body?.deviceType === 'android' ? 'android' : 'ios';
    const inviteCode = typeof req.body?.inviteCode === 'string' ? req.body.inviteCode.trim() : '';

    if (!appleIdEmail || appleIdEmail.length > 160 || !EMAIL_RE.test(appleIdEmail)) {
      res.status(400).json({ error: "That doesn't look like an email address." });
      return;
    }

    let inviter: { id: string; handle: string; display_name: string; label: string } | null = null;
    if (inviteCode) {
      const inv = db
        .prepare('SELECT code, creator_user_id, label, uses, max_uses, expires_at FROM nfc_invites WHERE code = ?')
        .get(inviteCode) as
        | { code: string; creator_user_id: string; label: string; uses: number; max_uses: number; expires_at: number }
        | undefined;
      if (!inv || inv.expires_at < Date.now() || inv.uses >= inv.max_uses) {
        res.status(404).json({ error: whyInviteFails(inviteCode) });
        return;
      }
      const creator = db
        .prepare('SELECT id, handle, display_name FROM users WHERE id = ?')
        .get(inv.creator_user_id) as { id: string; handle: string; display_name: string } | undefined;
      if (creator) {
        inviter = { ...creator, label: inv.label || 'Tapped in person via NFC' };
      }
    }

    const now = Date.now();
    const existing = db
      .prepare('SELECT id, display_name FROM waitlist_signups WHERE apple_id_email = ?')
      .get(appleIdEmail) as { id: string; display_name: string } | undefined;

    // A phone that sends its earlier claim token keeps it, so it can collect several inviters. Anyone
    // else submitting this email gets a new token that only covers the invite they present now.
    const earlierToken =
      typeof req.body?.waitlistClaimToken === 'string' ? req.body.waitlistClaimToken.trim() : '';
    const samePhone = Boolean(
      existing &&
        db
          .prepare('SELECT 1 FROM waitlist_referrals WHERE waitlist_id = ? AND claim_token_hash = ?')
          .get(existing.id, hashSessionToken(earlierToken))
    );
    const claimToken = samePhone ? earlierToken : crypto.randomBytes(24).toString('base64url');
    const claimTokenHash = hashSessionToken(claimToken);

    let waitlistId: string;
    if (existing) {
      waitlistId = existing.id;
      if (inviter || samePhone) {
        db.prepare(
          `UPDATE waitlist_signups
           SET display_name = CASE WHEN ? != '' THEN ? ELSE display_name END,
               device_type = ?,
               updated_at = ?
           WHERE id = ?`
        ).run(displayName, displayName, deviceType, now, waitlistId);
      }
    } else {
      waitlistId = `wl_${crypto.randomBytes(8).toString('hex')}`;
      db.prepare(
        `INSERT INTO waitlist_signups
         (id, apple_id_email, display_name, device_type, claim_token_hash, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`
      ).run(waitlistId, appleIdEmail, displayName, deviceType, claimTokenHash, now, now);
    }

    if (inviter && inviteCode) {
      db.prepare(
        `INSERT INTO waitlist_referrals
         (waitlist_id, inviter_user_id, invite_code, met_context, created_at, claim_token_hash)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(waitlist_id, inviter_user_id) DO UPDATE
         SET claim_token_hash = excluded.claim_token_hash, invite_code = excluded.invite_code`
      ).run(waitlistId, inviter.id, inviteCode, inviter.label, now, claimTokenHash);
    }

    res.status(201).json({
      ok: true,
      waitlistId,
      claimToken,
      appleIdEmail,
      tappedInBy: inviter
        ? {
            id: inviter.id,
            handle: inviter.handle,
            displayName: readerFor(db, new Set([inviter.id]))(inviter.display_name),
          }
        : null,
    });
  });

  // Admin-only TestFlight waitlist management + App Store Connect CSV export
  app.get('/api/admin/waitlist', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const read = readerOf(req.user!.id);
    const rows = db
      .prepare('SELECT id, apple_id_email, display_name, device_type, status, joined_user_id, created_at FROM waitlist_signups ORDER BY created_at DESC')
      .all() as Array<{
      id: string;
      apple_id_email: string;
      display_name: string;
      device_type: string;
      status: string;
      joined_user_id: string | null;
      created_at: number;
    }>;

    const entries = rows.map((r) => {
      const refs = db
        .prepare(
          `SELECT r.inviter_user_id, r.met_context, r.created_at, u.handle, u.display_name
           FROM waitlist_referrals r
           JOIN users u ON u.id = r.inviter_user_id
           WHERE r.waitlist_id = ?
           ORDER BY r.created_at ASC`
        )
        .all(r.id) as Array<{
        inviter_user_id: string;
        met_context: string;
        created_at: number;
        handle: string;
        display_name: string;
      }>;
      return {
        id: r.id,
        appleIdEmail: r.apple_id_email,
        displayName: read(r.display_name),
        deviceType: r.device_type,
        status: r.status,
        joinedUserId: r.joined_user_id,
        createdAt: r.created_at,
        tappedInBy: refs.map((rf) => ({
          id: rf.inviter_user_id,
          handle: rf.handle,
          displayName: read(rf.display_name),
          metContext: read(rf.met_context),
          tappedAt: rf.created_at,
        })),
      };
    });

    // App Store Connect TestFlight CSV format: First Name,Last Name,Email
    const csvLines = ['First Name,Last Name,Email'];
    for (const e of entries) {
      const parts = e.displayName.trim().split(/\s+/).filter(Boolean);
      const first = parts[0] ?? '';
      const last = parts.slice(1).join(' ');
      csvLines.push(`${csvSafeCell(first)},${csvSafeCell(last)},${csvSafeCell(e.appleIdEmail)}`);
    }

    res.json({
      entries,
      pendingCount: entries.filter((e) => e.status === 'pending').length,
      testFlightCsv: csvLines.join('\n'),
    });
  });

  app.patch('/api/admin/waitlist/:id', requireAuth, requireAdmin, (req, res) => {
    const status = req.body?.status;
    if (status !== 'pending' && status !== 'invited') {
      res.status(400).json({ error: 'Status must be pending or invited' });
      return;
    }
    const info = db
      .prepare('UPDATE waitlist_signups SET status = ?, updated_at = ? WHERE id = ? AND status != ?')
      .run(status, Date.now(), String(req.params.id), 'joined');
    if (Number(info.changes) === 0) {
      res.status(404).json({ error: 'Waitlist entry not found or already joined' });
      return;
    }
    res.json({ ok: true, status });
  });

  // =========================================================================
  // 5. MEDIA UPLOAD (Silent Authenticity Check) + CIRCLE-GATED RANGE STREAMING
  // =========================================================================
  app.post('/api/media/upload', requireAuth, async (req: AuthedRequest, res) => {
    const rl = limiter.check(`upload:${req.user!.id}`, 20, 60_000);
    if (!rl.allowed) {
      res.status(429).setHeader('Retry-After', String(rl.retryAfterSec)).json({ error: 'Upload rate limit reached' });
      return;
    }

    const kind = req.body?.kind;
    // Recorders add their codecs: "audio/mp4;codecs=mp4a.40.2". The checks below want the bare type.
    const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType.split(';')[0].trim() : '';
    const dataBase64 = typeof req.body?.dataBase64 === 'string' ? req.body.dataBase64 : '';
    const proxyDataUrl = validateProxyDataUrl(req.body?.proxyDataUrl) ?? undefined;

    if (kind !== 'photo' && kind !== 'video' && kind !== 'audio') {
      res.status(400).json({ error: 'Invalid media kind' });
      return;
    }
    if (!dataBase64) {
      res.status(400).json({ error: 'Missing media data' });
      return;
    }

    const raw = Buffer.from(dataBase64, 'base64');
    const authCheck = verifyUploadedBufferAuthenticity(raw, mimeType, kind);
    if (!authCheck.ok) {
      res.status(400).json({
        error: authCheck.reason,
        code: 'UNVERIFIED_MEDIA',
      });
      return;
    }

    let stored: string | undefined;
    try {
      const saved = await storage.saveVerifiedMedia(raw, mimeType, kind);
      stored = saved.mediaKey;
      // Saving takes a moment, in which the account can be deleted or this device signed out
      if (!isStillSignedIn(db, req)) {
        stored = undefined;
        await discardMedia(db, storage, saved.mediaKey);
        res.status(401).json({ error: 'Authentication required' });
        return;
      }
      db.prepare(
        `INSERT INTO media_objects (media_key, owner_id, kind, mime_type, auth_source, size_bytes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        saved.mediaKey,
        req.user!.id,
        kind,
        saved.mimeType,
        authCheck.source ?? 'bits-camera',
        saved.sizeBytes,
        Date.now()
      );
      stored = undefined;

      res.status(201).json({
        mediaKey: saved.mediaKey,
        mediaUrl: `/media/${saved.mediaKey}`,
        proxyDataUrl,
        sizeBytes: saved.sizeBytes,
        authSource: authCheck.source,
      });
    } catch (err: unknown) {
      const { statusCode, message } = err as { statusCode?: number; message?: string };
      if (!statusCode) console.error(`[bits] ${routeOf(req)}: 500 ${kindAndPlace(err)}`);
      if (stored) await discardMedia(db, storage, stored);
      res.status(statusCode ?? 500).json({ error: statusCode ? message : 'The upload did not work. Please try again.' });
    }
  });

  // Fixes C2: Strictly require auth + mutual circle connection with media owner!
  app.get('/media/:mediaKey', requireAuth, async (req: AuthedRequest, res) => {
    const mediaKey = String(req.params.mediaKey);
    if (!MEDIA_KEY_RE.test(mediaKey)) {
      res.status(400).json({ error: 'Invalid media key' });
      return;
    }
    const meta = db
      .prepare('SELECT owner_id, auth_source FROM media_objects WHERE media_key = ?')
      .get(mediaKey) as { owner_id: string; auth_source: string } | undefined;
    const isFriend = Boolean(meta && areConnected(db, req.user!.id, meta.owner_id));
    // A former friend cannot tell from an old address whether the profile picture has changed since
    if (!meta || (!isFriend && meta.auth_source === AVATAR_AUTH_SOURCE)) {
      res.status(404).json({ error: 'Media not found' });
      return;
    }
    if (!isFriend) {
      res.status(403).json({ error: 'You are not connected with this media owner' });
      return;
    }
    const isOwn = meta.owner_id === req.user!.id;
    const onlyInPrompt = isOnlyInPrompt(db, mediaKey, meta.owner_id);
    if (!isOwn && isPromptLockedFor(db, req.user!.id) && onlyInPrompt) {
      res.status(403).json({ error: "Answer today's prompt first to see this" });
      return;
    }
    // Ephemeral Daily Prompt photos/videos must never persist in HTTP disk cache after rollover
    await storage.serveMedia(mediaKey, req, res, onlyInPrompt ? 'private, no-store' : undefined);
  });

  // =========================================================================
  // 6. FEED (Paginated, Instant commentCount, Low-Res Proxy, Circle-Aware Video Replies)
  // =========================================================================
  function serializePostForViewer(
    row: Record<string, unknown>,
    viewerId: string,
    circleSet: Set<string>
  ) {
    // Fixes H-P2-4: count ONLY comments from people in viewer's mutual circle (plus viewer)
    const visible = new Set([viewerId, ...circleSet]);
    const commentCount = countVisibleComments(db, row.id as string, visible);
    /** How the viewer may read what this person wrote: without the handles of people they do not know. */
    const readerFrom = (authorId: unknown) => (authorId === viewerId ? asTyped : readerFor(db, visible));
    const read = readerFrom(row.author_id);

    let replyingTo = undefined;
    if (row.replying_to_post_id) {
      const origAuthorId = row.replying_to_author_id as string | null;
      const origInCircle = Boolean(origAuthorId && (origAuthorId === viewerId || circleSet.has(origAuthorId)));
      if (origInCircle && origAuthorId) {
        const origAuthor = db
          .prepare('SELECT display_name FROM users WHERE id = ?')
          .get(origAuthorId) as { display_name: string } | undefined;
        const origPost = db
          .prepare('SELECT text, caption FROM posts WHERE id = ?')
          .get(row.replying_to_post_id as string) as
          | { text: string | null; caption: string | null }
          | undefined;
        replyingTo = {
          postId: row.replying_to_post_id as string,
          authorId: origAuthorId,
          authorName:
            origAuthorId === viewerId ? 'Your' : origAuthor ? readerFrom(origAuthorId)(origAuthor.display_name).split(' ')[0] : 'Friend',
          // Hide, then shorten: what is cut off could be what a handle is recognised by
          snippet: origPost ? startOf(readerFrom(origAuthorId)(origPost.text ?? origPost.caption ?? 'Bit'), 62) : undefined,
          originalInCircle: true,
          originalDeleted: origPost ? undefined : true,
        };
      } else {
        // Also when that account is gone: to say so would tell people something about a stranger
        replyingTo = { originalInCircle: false };
      }
    }

    const createdAt = Number(row.created_at);
    const nowDate = new Date();
    const startOfLocalToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
    const isOlder = createdAt < startOfLocalToday;

    return {
      id: row.id as string,
      authorId: row.author_id as string,
      type: row.type as string,
      timestamp: relativeTimeLabel(createdAt),
      createdAt,
      editedAt: (row.edited_at as number | null) ?? undefined,
      isOlder,
      text: row.text === null ? undefined : read(row.text as string),
      caption: row.caption === null ? undefined : read(row.caption as string),
      mediaUrl: (row.media_url as string | null) ?? (row.media_key ? `/media/${row.media_key}` : undefined),
      proxyDataUrl: (row.proxy_data_url as string | null) ?? undefined,
      videoUrl: (row.video_url as string | null) ?? (row.video_key ? `/media/${row.video_key}` : undefined),
      durationSec: (row.duration_sec as number | null) ?? undefined,
      subtitles: row.subtitles_json ? readSubtitles(row.subtitles_json as string, read) : undefined,
      voiceMemo: row.voice_memo_json ? readVoiceMemo(row.voice_memo_json as string, row.text, read) : undefined,
      videoEdit: row.video_edit_json ? readJson(row.video_edit_json as string, read) : undefined,
      replyingTo,
      commentCount,
      isOwnPost: row.author_id === viewerId,
    };
  }

  /**
   * `caption` is what the caption writer heard. Older versions stored words nobody said as
   * `autoCaption`; those never leave the server.
   */
  function readVoiceMemo(json: string, text: unknown, read: Reader) {
    const { autoCaption: _invented, caption, ...memo } = readJson(json, read);
    return caption && !text ? { ...memo, autoCaption: caption } : memo; // next to words of their own it says nothing new
  }

  /** Timed subtitles for video posts, with any stranger handles redacted for the viewer. */
  function readSubtitles(json: string, read: Reader): SubtitleCue[] | undefined {
    try {
      const parsed = JSON.parse(json) as unknown;
      if (!Array.isArray(parsed) || parsed.length === 0) return undefined;
      const cues: SubtitleCue[] = [];
      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue;
        const { start, end, text } = item as { start?: unknown; end?: unknown; text?: unknown };
        if (typeof start !== 'number' || typeof end !== 'number' || typeof text !== 'string') continue;
        const visibleText = read(text).trim();
        if (visibleText) cues.push({ start, end, text: visibleText });
      }
      return cues.length > 0 ? cues : undefined;
    } catch {
      return undefined;
    }
  }

  /** The id a phone made up for this send. It repeats the id when it got no answer and sends again. */
  /** Made up by the phone for one send. The same one under another post or prompt answer is another send. */
  function clientIdOf(req: Request): string | null {
    const { clientId: asked, ...place } = req.params;
    const id = asked ?? req.body?.clientId;
    if (typeof id !== 'string' || !/^[\w-]{8,64}$/.test(id)) return null;
    return [...Object.values(place), id].join(':');
  }

  /**
   * What this same send already created, so that sending again never posts twice. Something that was changed
   * before it is sent again goes as "<id>-v2", "<id>-v3" ...: only one version of it is ever kept.
   */
  function findSentBefore(
    table: 'posts' | 'comments' | 'prompt_visual_replies',
    req: AuthedRequest
  ): Record<string, unknown> | undefined {
    const clientId = clientIdOf(req);
    if (!clientId) return undefined;
    const first = clientId.replace(/-v\d+$/, '');
    const changed = `${first}-v`;
    return db
      .prepare(`SELECT * FROM ${table} WHERE author_id = ? AND (client_id = ? OR substr(client_id, 1, ?) = ?)`)
      .get(req.user!.id, first, changed.length, changed) as Record<string, unknown> | undefined;
  }
  /** Which version of it that was, as the phone called it. */
  const sentAs = (row: Record<string, unknown>) => String(row.client_id).split(':').at(-1);

  app.get('/api/feed', requireAuth, (req: AuthedRequest, res) => {
    const myId = req.user!.id;
    const friendIds = getCircleIds(db, myId);
    const circleSet = new Set(friendIds);

    // A profile page asks for one person's posts.
    const author = typeof req.query.author === 'string' ? req.query.author : null;
    if (author && author !== myId && !circleSet.has(author)) {
      res.status(403).json({ error: 'You are not connected with this person' });
      return;
    }
    const visibleAuthors = author ? [author] : [myId, ...friendIds];

    const limit = Math.max(1, Math.min(30, Number.parseInt(String(req.query.limit ?? '12'), 10) || 12));
    const cursor = req.query.cursor ? Number.parseInt(String(req.query.cursor), 10) : null;

    const placeholders = visibleAuthors.map(() => '?').join(',');
    const sql = cursor
      ? `SELECT * FROM posts WHERE author_id IN (${placeholders}) AND created_at < ? ORDER BY created_at DESC LIMIT ?`
      : `SELECT * FROM posts WHERE author_id IN (${placeholders}) ORDER BY created_at DESC LIMIT ?`;

    const params = cursor ? [...visibleAuthors, cursor, limit + 1] : [...visibleAuthors, limit + 1];
    const rows = db.prepare(sql).all(...params) as Record<string, unknown>[];

    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;
    const posts = slice.map((r) => serializePostForViewer(r, myId, circleSet));
    const nextCursor = hasMore ? Number(slice[slice.length - 1].created_at) : null;

    if (!author) {
      res.json({ posts, nextCursor, hasMore });
      return;
    }
    const { total, talk } = db
      .prepare(
        `SELECT COUNT(*) AS total, COALESCE(SUM(type = 'discussion'), 0) AS talk FROM posts WHERE author_id = ?`
      )
      .get(author) as { total: number; talk: number };
    res.json({ posts, nextCursor, hasMore, counts: { bits: total - talk, talk } });
  });

  app.get('/api/posts/:id', requireAuth, (req: AuthedRequest, res) => {
    const row = db.prepare('SELECT * FROM posts WHERE id = ?').get(String(req.params.id)) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Post not found' });
      return;
    }
    const authorId = row.author_id as string;
    if (!areConnected(db, req.user!.id, authorId)) {
      res.status(403).json({ error: 'You are not connected with this poster' });
      return;
    }
    const circleSet = new Set(getCircleIds(db, req.user!.id));
    res.json({ post: serializePostForViewer(row, req.user!.id, circleSet) });
  });

  /** Did this send of mine arrive, and as which post? For a phone that got no answer. */
  app.get('/api/posts/sent/:clientId', requireAuth, (req: AuthedRequest, res) => {
    const row = findSentBefore('posts', req);
    if (!row) {
      res.json({ post: null });
      return;
    }
    const post = serializePostForViewer(row, req.user!.id, new Set(getCircleIds(db, req.user!.id)));
    res.json({ post, sentAs: sentAs(row) });
  });

  app.post('/api/posts', requireAuth, async (req: AuthedRequest, res) => {
    const rl = limiter.check(`post:${req.user!.id}`, 30, 60_000);
    if (!rl.allowed) {
      res.status(429).setHeader('Retry-After', String(rl.retryAfterSec)).json({ error: 'Slow down posting' });
      return;
    }

    const type = req.body?.type;
    if (type !== 'photo' && type !== 'video' && type !== 'discussion' && type !== 'video-reply') {
      res.status(400).json({ error: 'Invalid post type' });
      return;
    }

    const sentBefore = findSentBefore('posts', req);
    if (sentBefore) {
      const post = serializePostForViewer(sentBefore, req.user!.id, new Set(getCircleIds(db, req.user!.id)));
      res.json({ post, sentAs: sentAs(sentBefore) });
      return;
    }

    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : null;
    const caption = typeof req.body?.caption === 'string' ? req.body.caption.trim() : null;
    if (refuseTooLong(res, { talk: text, caption, onVideo: req.body?.videoEdit?.overlayText })) return;
    const proxyDataUrl = validateProxyDataUrl(req.body?.proxyDataUrl);
    const durationSec =
      typeof req.body?.durationSec === 'number'
        ? Math.max(1, Math.min(30, Math.round(req.body.durationSec)))
        : null;

    // Fixes H1: strictly verify owned mediaKey/videoKey (never accept arbitrary external URLs or client authSource!)
    const mediaRef = resolveVerifiedMediaRef(req.user!.id, {
      mediaKey: req.body?.mediaKey,
      mediaUrl: req.body?.mediaUrl,
      expectedKind: 'photo',
    });
    if (!mediaRef.ok) {
      res.status(400).json({ error: mediaRef.error });
      return;
    }

    const videoRef = resolveVerifiedMediaRef(req.user!.id, {
      mediaKey: req.body?.videoKey,
      mediaUrl: req.body?.videoUrl,
      expectedKind: 'video',
    });
    if (!videoRef.ok) {
      res.status(400).json({ error: videoRef.error });
      return;
    }

    if (type === 'photo' && !mediaRef.url) {
      res.status(400).json({ error: 'Photo post requires verified media' });
      return;
    }
    if ((type === 'video' || type === 'video-reply') && !mediaRef.url && !videoRef.url) {
      res.status(400).json({ error: 'Video post requires verified media' });
      return;
    }

    let voiceMemoJson: string | null = null;
    if (req.body?.voiceMemo) {
      const vm = req.body.voiceMemo;
      const dur = Number(vm.durationSec);
      if (!Number.isFinite(dur) || dur < 1 || dur > 60) {
        res.status(400).json({ error: 'Talk voice memos must be between 1 and 60 seconds' });
        return;
      }
      const audioRef = resolveVerifiedMediaRef(req.user!.id, { mediaKey: vm.audioKey, expectedKind: 'audio' });
      if (!audioRef.ok || !audioRef.url) {
        res.status(400).json({ error: audioRef.ok ? 'Voice memo has no recording' : audioRef.error });
        return;
      }
      const bars = Array.isArray(vm.bars)
        ? vm.bars.slice(0, 48).map((n: unknown) => Math.max(10, Math.min(100, Number(n) || 40)))
        : [30, 50, 75, 45, 80, 60];
      voiceMemoJson = JSON.stringify({ audioUrl: audioRef.url, durationSec: Math.round(dur), bars });
    }

    if (type === 'discussion' && !text && !voiceMemoJson) {
      res.status(400).json({ error: 'Talk requires text, a voice memo, or both' });
      return;
    }

    let replyingToPostId: string | null = null;
    let replyingToAuthorId: string | null = null;
    if (type === 'video-reply' && typeof req.body?.replyingToPostId === 'string') {
      const orig = db
        .prepare('SELECT id, author_id FROM posts WHERE id = ?')
        .get(req.body.replyingToPostId) as { id: string; author_id: string } | undefined;
      if (!orig || !areConnected(db, req.user!.id, orig.author_id)) {
        res.status(403).json({ error: 'Cannot video-reply to a post outside your circle' });
        return;
      }
      replyingToPostId = orig.id;
      replyingToAuthorId = orig.author_id;
    }

    const videoEditJson = sanitizeVideoEdit(req.body?.videoEdit, db, req.user!.id);
    const derivedAuthSource = videoRef.key ? videoRef.authSource : mediaRef.authSource;

    const id = `post_${crypto.randomBytes(8).toString('hex')}`;
    const now = Date.now();
    db.prepare(
      `INSERT INTO posts
       (id, author_id, type, text, caption, media_key, media_url, proxy_data_url, video_key, video_url, duration_sec, voice_memo_json, video_edit_json, replying_to_post_id, replying_to_author_id, auth_source, created_at, client_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      req.user!.id,
      type,
      text,
      caption,
      mediaRef.key,
      mediaRef.url,
      proxyDataUrl,
      videoRef.key,
      videoRef.url,
      durationSec,
      voiceMemoJson,
      videoEditJson,
      replyingToPostId,
      replyingToAuthorId,
      derivedAuthSource,
      now,
      clientIdOf(req)
    );

    if (replyingToAuthorId && replyingToAuthorId !== req.user!.id) {
      notify({
        userId: replyingToAuthorId,
        kind: 'video_reply',
        actorId: req.user!.id,
        targetPostId: id,
        title: 'bits',
        body: `${req.user!.display_name} sent a video reply to your bit`,
      });
    }
    const shared = { id, type, hasText: Boolean(text), hasVoice: Boolean(voiceMemoJson) };
    announcePost(db, push, shared, req.user!, replyingToAuthorId).catch(notSent);

    bus.publish('feed.new_post', { postId: id, authorId: req.user!.id });
    if (replyingToPostId && replyingToAuthorId) {
      bus.publish('post.comments', { postId: replyingToPostId, authorId: replyingToAuthorId }, [req.user!.id]);
    }
    if (voiceMemoJson && !text) captions.sweep();
    if (videoRef.url) res.once('finish', () => captions.sweep());

    const created = db.prepare('SELECT * FROM posts WHERE id = ?').get(id) as Record<string, unknown>;
    const circleSet = new Set(getCircleIds(db, req.user!.id));
    res.status(201).json({ post: serializePostForViewer(created, req.user!.id, circleSet) });
  });

  // =========================================================================
  // 7. LAZY COMMENTS + @MENTIONS + STRICT OFFICIAL GIF VALIDATION
  // =========================================================================
  app.get('/api/posts/:id/comments', requireAuth, (req: AuthedRequest, res) => {
    const post = db.prepare('SELECT id, author_id FROM posts WHERE id = ?').get(String(req.params.id)) as
      | { id: string; author_id: string }
      | undefined;
    if (!post) {
      res.status(404).json({ error: 'Post not found' });
      return;
    }
    if (!areConnected(db, req.user!.id, post.author_id)) {
      res.status(403).json({ error: 'You are not connected with this poster' });
      return;
    }

    // Fixes H-P2-4: only comments and video replies from the viewer's own circle, and nothing about anybody else in them
    res.json({
      comments: commentsForViewer(post.id, req.user!.id),
      videoReplies: videoRepliesForViewer(post.id, req.user!.id),
    });
  });

  function commentsForViewer(postId: string, viewerId: string, onlyId?: string) {
    return listComments(db, postId, viewerId, onlyId).map((c) => ({
      ...c,
      timestamp: relativeTimeLabel(c.createdAt),
    }));
  }

  function videoRepliesForViewer(postId: string, viewerId: string) {
    return listVideoReplies(db, postId, viewerId).map((v) => ({
      ...v,
      timestamp: relativeTimeLabel(v.createdAt),
    }));
  }

  app.post('/api/posts/:id/comments', requireAuth, async (req: AuthedRequest, res) => {
    const rl = limiter.check(`comment:${req.user!.id}`, 40, 60_000);
    if (!rl.allowed) {
      res.status(429).setHeader('Retry-After', String(rl.retryAfterSec)).json({ error: 'Slow down' });
      return;
    }

    const post = db.prepare('SELECT id, author_id FROM posts WHERE id = ?').get(String(req.params.id)) as
      | { id: string; author_id: string }
      | undefined;
    if (!post) {
      res.status(404).json({ error: 'Post not found' });
      return;
    }
    if (!areConnected(db, req.user!.id, post.author_id)) {
      res.status(403).json({ error: 'You are not connected with this poster' });
      return;
    }

    const type = req.body?.type;
    if (type !== 'text' && type !== 'audio' && type !== 'gif') {
      res.status(400).json({ error: 'Invalid comment type' });
      return;
    }

    const sentBefore = findSentBefore('comments', req);
    if (sentBefore) {
      res.json({ comment: commentsForViewer(post.id, req.user!.id, sentBefore.id as string)[0] });
      return;
    }

    let text: string | null = null;
    let mentions: string[] = [];
    let audioJson: string | null = null;
    let gifJson: string | null = null;

    if (type === 'text') {
      text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      if (!text) {
        res.status(400).json({ error: 'Comment text cannot be empty' });
        return;
      }
      if (refuseTooLong(res, { comment: text })) return;
      mentions = extractMentions(text);
    } else if (type === 'audio') {
      const dur = Number(req.body?.audioDurationSec);
      if (!Number.isFinite(dur) || dur < 1 || dur > 60) {
        res.status(400).json({ error: 'Audio comment must be 1 to 60 seconds' });
        return;
      }
      const audioRef = resolveVerifiedMediaRef(req.user!.id, {
        mediaKey: req.body?.audioKey,
        expectedKind: 'audio',
      });
      if (!audioRef.ok || !audioRef.url) {
        res.status(400).json({ error: audioRef.ok ? 'Voice comment has no recording' : audioRef.error });
        return;
      }
      const bars = Array.isArray(req.body?.audioBars)
        ? req.body.audioBars.slice(0, 24).map((n: unknown) => Math.max(15, Math.min(100, Number(n) || 40)))
        : [30, 60, 80, 50, 70, 40];
      audioJson = JSON.stringify({ audioUrl: audioRef.url, durationSec: Math.round(dur), bars });
    } else if (type === 'gif') {
      const check =
        req.body?.gif?.provider === 'bits'
          ? resolveSavedGifForComment(db, req.user!.id, req.body.gif)
          : validateOfficialGifPayload(req.body?.gif);
      if (!check.ok) {
        res.status(400).json({ error: check.error });
        return;
      }
      gifJson = JSON.stringify(check.gif);
    }

    // Who is being answered comes from the comment itself, never from a name the phone sends along
    const olderAppsName = typeof req.body?.replyToName === 'string' ? req.body.replyToName.slice(0, 40) : '';
    const target = findReplyTarget(
      db,
      post.id,
      req.user!.id,
      req.body?.replyToCommentId,
      olderAppsName ? { name: olderAppsName, text } : undefined
    );

    const id = `cmt_${crypto.randomBytes(8).toString('hex')}`;
    const now = Date.now();

    db.prepare(
      `INSERT INTO comments (id, post_id, author_id, type, text, reply_to_comment_id, reply_to_target_id, reply_to_name, audio_json, gif_json, created_at, client_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      post.id,
      req.user!.id,
      type,
      text,
      target?.topId ?? null,
      target?.id ?? null,
      target && !target.id ? olderAppsName : null,
      audioJson,
      gifJson,
      now,
      clientIdOf(req)
    );
    bus.publish('post.comments', { postId: post.id, authorId: post.author_id }, [req.user!.id]);

    const notifiedUserIds = new Set<string>();

    // Fixes H4: notify @mentioned user ONLY if connected to BOTH commenter AND post author!
    for (const handle of mentions) {
      const target = db.prepare('SELECT id FROM users WHERE handle = ?').get(handle) as
        | { id: string }
        | undefined;
      if (
        target &&
        target.id !== req.user!.id &&
        areConnected(db, req.user!.id, target.id) &&
        areConnected(db, post.author_id, target.id)
      ) {
        notifiedUserIds.add(target.id);
        notify({
          userId: target.id,
          kind: 'mention',
          actorId: req.user!.id,
          targetPostId: post.id,
          targetCommentId: id,
          title: 'bits',
          body: `${req.user!.display_name} mentioned you in a comment`,
        });
      }
    }

    /** What was said, as this person may read it. */
    const quoteFor = (userId: string) =>
      `: "${startOf(readerOf(userId)(text ?? ''), 60)}"`; // as with the quote above a video reply: hide, then shorten

    if (
      target?.authorId &&
      target.authorId !== req.user!.id &&
      !notifiedUserIds.has(target.authorId) &&
      areConnected(db, post.author_id, target.authorId)
    ) {
      notifiedUserIds.add(target.authorId);
      notify({
        userId: target.authorId,
        kind: 'comment_reply',
        actorId: req.user!.id,
        targetPostId: post.id,
        targetCommentId: id,
        title: 'bits',
        body: `${req.user!.display_name} replied to your comment${
          type === 'gif' ? ' with a GIF' : type === 'audio' ? ' with a voice comment' : quoteFor(target.authorId)
        }`,
      });
    }

    if (post.author_id !== req.user!.id && !notifiedUserIds.has(post.author_id)) {
      const summary =
        type === 'gif'
          ? 'replied with a GIF'
          : type === 'audio'
            ? 'left a voice comment'
            : `commented${quoteFor(post.author_id)}`;
      notify({
        userId: post.author_id,
        kind: 'comment_reply',
        actorId: req.user!.id,
        targetPostId: post.id,
        targetCommentId: id,
        title: 'bits',
        body: `${req.user!.display_name} ${summary}`,
      });
    }

    res.status(201).json({ comment: commentsForViewer(post.id, req.user!.id, id)[0] });
  });

  // =========================================================================
  // 8. DAILY PROMPT (10-Minute Window, Ephemeral Visual Replies, Full Persistence - H2/H3)
  // =========================================================================
  app.get('/api/prompt/today', requireAuth, (req: AuthedRequest, res) => {
    const prompt = currentPrompt(db);
    if (!prompt) {
      res.json({ prompt: null, scheduler: promptScheduler.getPublicStatus() });
      return;
    }

    const myId = req.user!.id;
    const visibleAuthors = [myId, ...getCircleIds(db, myId)];
    const ph = visibleAuthors.map(() => '?').join(',');
    const responses = db
      .prepare(
        `SELECT * FROM prompt_responses WHERE prompt_id = ? AND author_id IN (${ph}) ORDER BY created_at DESC`
      )
      .all(prompt.id, ...visibleAuthors) as Record<string, unknown>[];

    // Until you have answered you learn who did, and nothing more
    const locked = isPromptLockedFor(db, myId);
    const answeredBy = db
      .prepare(
        `SELECT u.id FROM users u JOIN prompt_responses r ON r.author_id = u.id
         WHERE r.prompt_id = ? AND u.id IN (${ph}) ORDER BY u.display_name COLLATE NOCASE, u.id`
      )
      .all(prompt.id, ...visibleAuthors) as { id: string }[];

    const toAnswerWithReplies = (r: Record<string, unknown>) => {
      const replies = db
        .prepare(
          `SELECT * FROM prompt_visual_replies WHERE response_id = ? AND author_id IN (${ph}) ORDER BY created_at ASC`
        )
        .all(r.id as string, ...visibleAuthors) as Record<string, unknown>[];
      return toPromptAnswer(r, myId, replies);
    };

    res.json({
      prompt: {
        id: prompt.id,
        question: prompt.question,
        windowMinutes: prompt.window_minutes,
        secondsRemaining: Math.max(0, Math.floor((prompt.expires_at - Date.now()) / 1000)),
        locked,
        answeredBy: answeredBy.map((u) => u.id),
        responses: locked ? [] : responses.map(toAnswerWithReplies),
      },
      scheduler: promptScheduler.getPublicStatus(),
    });
  });

  const toPromptReply = (r: Record<string, unknown>) => ({
    id: r.id as string,
    authorId: r.author_id as string,
    mediaType: r.media_type as 'photo' | 'video',
    mediaUrl: r.media_url as string,
    videoUrl: (r.video_url as string | null) ?? undefined,
    timestamp: relativeTimeLabel(Number(r.created_at)),
    createdAt: Number(r.created_at),
  });

  const toPromptAnswer = (r: Record<string, unknown>, viewerId: string, replies: Record<string, unknown>[]) => ({
    ...toPromptReply(r),
    durationSec: (r.duration_sec as number | null) ?? undefined,
    isOwnPost: r.author_id === viewerId,
    visualReplies: replies.map(toPromptReply),
  });

  // Fixes H3: Real persisted Daily Prompt answer endpoint (enforces 10-min expiry & 1 per user!)
  app.post('/api/prompt/:promptId/responses', requireAuth, (req: AuthedRequest, res) => {
    const promptId = String(req.params.promptId);
    const prompt = db
      .prepare('SELECT id, expires_at FROM daily_prompts WHERE id = ?')
      .get(promptId) as { id: string; expires_at: number } | undefined;
    if (!prompt) {
      res.status(404).json({ error: 'Daily prompt not found' });
      return;
    }
    if (Date.now() >= prompt.expires_at) {
      res.status(410).json({ error: 'The 10 minutes are up, so answers are closed' });
      return;
    }
    if (prompt.id !== currentPrompt(db)?.id) {
      res.status(410).json({ error: 'The next prompt has started, so this one is closed' });
      return;
    }

    const mediaType = req.body?.mediaType;
    if (mediaType !== 'photo' && mediaType !== 'video') {
      res.status(400).json({ error: 'Daily prompt accepts live photo or video only' });
      return;
    }

    const existing = db
      .prepare('SELECT * FROM prompt_responses WHERE prompt_id = ? AND author_id = ?')
      .get(prompt.id, req.user!.id) as Record<string, unknown> | undefined;
    const sentKey = mediaType === 'video' ? req.body?.videoKey : req.body?.mediaKey;
    const keptUrl = existing?.[mediaType === 'video' ? 'video_url' : 'media_url'];
    if (existing && sentKey && keptUrl === `/media/${sentKey}`) {
      res.json({ response: toPromptAnswer(existing, req.user!.id, []) }); // sent again: the phone got no answer
      return;
    }
    if (existing) {
      res.status(409).json({ error: 'You already answered today’s prompt' });
      return;
    }

    const photoRef = resolveVerifiedMediaRef(req.user!.id, {
      mediaKey: req.body?.mediaKey,
      mediaUrl: req.body?.mediaUrl,
      expectedKind: 'photo',
    });
    if (!photoRef.ok) {
      res.status(400).json({ error: photoRef.error });
      return;
    }

    const videoRef = resolveVerifiedMediaRef(req.user!.id, {
      mediaKey: req.body?.videoKey,
      mediaUrl: req.body?.videoUrl,
      expectedKind: 'video',
    });
    if (!videoRef.ok) {
      res.status(400).json({ error: videoRef.error });
      return;
    }

    const resolvedMediaUrl = photoRef.url || videoRef.url;
    if (!resolvedMediaUrl) {
      res.status(400).json({ error: 'Verified camera photo or video is required' });
      return;
    }

    const durationSec =
      mediaType === 'video' && typeof req.body?.durationSec === 'number'
        ? Math.max(1, Math.min(30, Math.round(req.body.durationSec)))
        : null;

    const id = `pr_${crypto.randomBytes(8).toString('hex')}`;
    const now = Date.now();
    db.prepare(
      `INSERT INTO prompt_responses (id, prompt_id, author_id, media_type, media_url, video_url, duration_sec, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, prompt.id, req.user!.id, mediaType, resolvedMediaUrl, videoRef.url, durationSec, now);
    markPromptSeen(db, req.user!.id);
    bus.publish('prompt.answers', { promptId: prompt.id, authorId: req.user!.id });

    const created = db.prepare('SELECT * FROM prompt_responses WHERE id = ?').get(id) as Record<string, unknown>;
    res.status(201).json({ response: toPromptAnswer(created, req.user!.id, []) });
  });

  // Fixes H3 & M-P2-6: Real persisted ephemeral visual reply with rate limit!
  app.post('/api/prompt/responses/:responseId/replies', requireAuth, async (req: AuthedRequest, res) => {
    const rl = limiter.check(`prompt:reply:${req.user!.id}`, 20, 60_000);
    if (!rl.allowed) {
      res.status(429).setHeader('Retry-After', String(rl.retryAfterSec)).json({ error: 'Slow down sending prompt replies' });
      return;
    }
    const responseId = String(req.params.responseId);
    const parent = db
      .prepare('SELECT id, prompt_id, author_id FROM prompt_responses WHERE id = ?')
      .get(responseId) as { id: string; prompt_id: string; author_id: string } | undefined;
    if (!parent) {
      res.status(404).json({ error: "This answer isn't available any more." }); // such as one to an earlier prompt
      return;
    }
    if (!areConnected(db, req.user!.id, parent.author_id)) {
      res.status(403).json({ error: 'You are not connected with this friend' });
      return;
    }
    if (isPromptLockedFor(db, req.user!.id)) {
      res.status(403).json({ error: "Answer today's prompt first, then you can reply" });
      return;
    }

    const mediaType = req.body?.mediaType;
    if (mediaType !== 'photo' && mediaType !== 'video') {
      res.status(400).json({ error: 'Prompt replies must be a photo or video' });
      return;
    }

    const sentBefore = findSentBefore('prompt_visual_replies', req);
    if (sentBefore) {
      res.json({ reply: toPromptReply(sentBefore), sentAs: sentAs(sentBefore) });
      return;
    }

    const photoRef = resolveVerifiedMediaRef(req.user!.id, {
      mediaKey: req.body?.mediaKey,
      mediaUrl: req.body?.mediaUrl,
      expectedKind: 'photo',
    });
    if (!photoRef.ok) {
      res.status(400).json({ error: photoRef.error });
      return;
    }
    const videoRef = resolveVerifiedMediaRef(req.user!.id, {
      mediaKey: req.body?.videoKey,
      mediaUrl: req.body?.videoUrl,
      expectedKind: 'video',
    });
    if (!videoRef.ok) {
      res.status(400).json({ error: videoRef.error });
      return;
    }
    const resolvedMediaUrl = photoRef.url || videoRef.url;
    if (!resolvedMediaUrl) {
      res.status(400).json({ error: 'Verified camera photo or video is required' });
      return;
    }

    const id = `pvr_${crypto.randomBytes(8).toString('hex')}`;
    const now = Date.now();
    db.prepare(
      `INSERT INTO prompt_visual_replies (id, response_id, author_id, media_type, media_url, video_url, created_at, client_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, parent.id, req.user!.id, mediaType, resolvedMediaUrl, videoRef.url, now, clientIdOf(req));
    bus.publish('prompt.answers', { promptId: parent.prompt_id, authorId: parent.author_id }, [req.user!.id]);

    if (parent.author_id !== req.user!.id) {
      notify({
        userId: parent.author_id,
        kind: 'comment_reply',
        actorId: req.user!.id,
        targetResponseId: parent.id,
        targetReplyId: id,
        title: 'bits',
        body: `${req.user!.display_name} sent a ${mediaType} reply to your Daily Prompt`,
      });
    }

    const created = db.prepare('SELECT * FROM prompt_visual_replies WHERE id = ?').get(id);
    res.status(201).json({ reply: toPromptReply(created as Record<string, unknown>) });
  });

  // Fixes H2 & H3: Admin-only + cooldown + delegates to DailyPromptScheduler.triggerNow()!
  app.post('/api/prompt/trigger', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
    const rl = limiter.check(`prompt:trigger:${req.user!.id}`, 2, 60_000);
    if (!rl.allowed) {
      res.status(429).setHeader('Retry-After', String(rl.retryAfterSec)).json({ error: 'Wait before triggering another prompt' });
      return;
    }
    const created = await promptScheduler.triggerNow(Date.now(), { test: true });
    res.status(201).json({ id: created.id, secondsRemaining: created.secondsRemaining });
  });

  // =========================================================================
  // 9. WEB PUSH & NOTIFICATION PREFERENCES (GC Hub Pattern, Hardened C3)
  // =========================================================================
  app.get('/api/push/key', requireAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ publicKey: push.getPublicKey() });
  });

  app.get('/api/push/devices', requireAuth, (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const here = typeof req.query.here === 'string' ? req.query.here : undefined;
    res.json(push.listDevices(req.user!.id, here));
  });

  app.post('/api/push/subscribe', requireAuth, (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const result = push.subscribe({
      userId: req.user!.id,
      endpoint: req.body?.endpoint,
      p256dh: req.body?.keys?.p256dh,
      auth: req.body?.keys?.auth,
      label: req.body?.label,
      userAgent: String(req.headers['user-agent'] ?? ''),
      takeOver: Boolean(req.body?.takeOver),
      sessionHash: sessionHashOf(req),
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error, reason: result.reason });
      return;
    }
    res.json({ ok: true, device: result.device });
  });

  app.post('/api/push/unsubscribe', requireAuthOrRetry, (req: AuthedRequest, res) => {
    // The app turns off this phone before it signs out, which has to work with an old token too. Only the phone
    // itself knows its endpoint, so somebody with a copy of that token can turn nothing off here.
    const isThisPhone = typeof req.body?.endpoint === 'string' && req.body.endpoint !== '';
    if (!isThisPhone && !getAuthenticatedUser(db, req)) return requireAuth(req, res, () => {});
    const removed = push.unsubscribe(req.user!.id, {
      id: typeof req.body?.id === 'string' ? req.body.id : undefined,
      endpoint: typeof req.body?.endpoint === 'string' ? req.body.endpoint : undefined,
    });
    res.json({ removed });
  });

  app.post('/api/push/test', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
    const id = typeof req.body?.id === 'string' ? req.body.id : '';
    // Fixes C3: enforce strict user_id ownership on test push!
    const dev = push.getDeviceViewById(id, req.user!.id);
    if (!dev) {
      res.status(404).json({ error: 'Device not found' });
      return;
    }

    const rlDev = limiter.check(`pushtest:dev:${dev.endpointKey}`, 1, 15_000);
    if (!rlDev.allowed) {
      res.status(429).setHeader('Retry-After', String(rlDev.retryAfterSec)).json({ error: 'Wait 15s before sending another test push' });
      return;
    }
    const rlUser = limiter.check(`pushtest:user:${req.user!.id}`, 10, 3600_000);
    if (!rlUser.allowed) {
      res.status(429).setHeader('Retry-After', String(rlUser.retryAfterSec)).json({ error: 'Hourly test push limit reached' });
      return;
    }

    const out = await push.sendToDevice(
      id,
      {
        title: 'bits',
        body: 'Test notification: push is working on this device.',
        tag: `bits-test-${computeEndpointKey(id)}`,
        url: '/',
      },
      { ttl: 600, isTest: true }
    );
    res.json({ ...out, device: push.getDeviceViewById(id, req.user!.id) });
  });

  app.get('/api/notifications/prefs', requireAuth, (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ prefs: parseNotifPrefs(req.user!.notif_prefs_json), postsOffFor: postsOffFor(db, req.user!.id) });
  });

  app.patch('/api/notifications/prefs', requireAuth, (req: AuthedRequest, res) => {
    const prefs = push.updatePrefs(req.user!.id, req.body ?? {});
    res.json({ prefs });
  });

  // =========================================================================
  // 9b. EVERYDAY THINGS: deleting and editing, friends and invites, account, activity list
  // =========================================================================
  const limitChanges = (req: AuthedRequest, res: Response, next: NextFunction) => {
    const rl = limiter.check(`change:${req.user!.id}`, 60, 60_000);
    if (!rl.allowed) {
      res.status(429).setHeader('Retry-After', String(rl.retryAfterSec)).json({ error: 'Slow down a little' });
      return;
    }
    next();
  };
  mountDeletionRoutes(app, {
    db,
    storage,
    bus,
    captions,
    requireAuth,
    limitChanges,
    serializePost: (row, viewerId) => serializePostForViewer(row, viewerId, new Set(getCircleIds(db, viewerId))),
  });
  mountFriendRoutes(app, { db, bus, requireAuth, publicOrigin });
  mountNewPostRoutes(app, { db, requireAuth, limitChanges });
  mountAccountRoutes(app, { db, storage, bus, limiter, requireAuth, requireAuthOrRetry, isSecureReq });
  mountActivityRoutes(app, { db, requireAuth });
  mountGifRoutes(app, { db, storage, limiter, requireAuth, limitChanges, resolveVerifiedMediaRef });

  // =========================================================================
  // 10. LIVE EVENT BUS (Circle-Filtered H4) & ADMIN-ONLY GRACEFUL GIT UPDATES (C4)
  // =========================================================================
  app.get('/api/live', requireAuth, (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const since = typeof req.query.since === 'string' ? req.query.since : undefined;
    const myId = req.user!.id;
    const isAdmin = req.user!.role === 'admin';
    const circleSet = new Set([myId, ...getCircleIds(db, myId)]);

    res.json({
      unread: countUnread(db, myId),
      ...bus.since(since, (ev) => {
        if (ev.involves?.some((id) => !circleSet.has(id))) return false;
        if (ev.type === 'prompt.triggered' || ev.type === 'hub.update_ready') return true;
        if (ev.type.startsWith('hub.')) return isAdmin;
        // `involves` is the friend who replied to an answer, or took the reply back
        if (ev.type === 'prompt.answers' && ev.involves && isPromptLockedFor(db, myId)) return false;
        if (AUTHOR_EVENTS.has(ev.type)) {
          const authorId = typeof ev.payload?.authorId === 'string' ? ev.payload.authorId : '';
          return circleSet.has(authorId);
        }
        if (ev.type === 'profile.updated') return circleSet.has(String(ev.payload?.userId));
        if (ev.type === 'circle.connected' || ev.type === 'circle.disconnected') {
          return ev.payload?.userA === myId || ev.payload?.userB === myId;
        }
        return false;
      }),
    });
  });

  app.get('/api/admin/status', requireAuth, requireAdmin, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      version,
      uptimeSec: Math.floor((Date.now() - bus.startedAt) / 1000),
      cache: storage.getCacheStats(),
      prompt: promptScheduler.getPublicStatus(),
    });
  });

  app.get('/api/updates/status', requireAuth, requireAdmin, async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await updates.getStatus());
  });

  app.post('/api/updates/check', requireAuth, requireAdmin, async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await updates.checkForUpdates());
  });

  app.post('/api/updates/apply', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
    const result = await updates.applyUpdate({
      dryRun: Boolean(req.body?.dryRun),
      force: Boolean(req.body?.force),
    });
    res.status(result.status).json(result);
  });

  // Machine-to-machine deploy hook for Mac `npm run ship -- web` CLI (protected by BITS_DEPLOY_TOKEN!)
  app.post('/api/updates/deploy', async (req, res) => {
    const rl = limiter.check(`deploy:${req.ip}`, 6, 60_000);
    if (!rl.allowed) {
      res.status(429).setHeader('Retry-After', String(rl.retryAfterSec)).json({ error: 'Deploy rate limit reached' });
      return;
    }

    const configuredToken = (process.env.BITS_DEPLOY_TOKEN ?? '').trim();
    if (configuredToken.length < 24) {
      res.status(503).json({ error: 'Remote deploy hook disabled (set BITS_DEPLOY_TOKEN >= 24 chars on host)' });
      return;
    }

    const authHeader = String(req.headers.authorization ?? '');
    const suppliedToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!suppliedToken) {
      res.status(401).json({ error: 'Missing Bearer deploy token' });
      return;
    }

    const expectedDigest = crypto.createHash('sha256').update(configuredToken).digest();
    const suppliedDigest = crypto.createHash('sha256').update(suppliedToken).digest();
    if (!crypto.timingSafeEqual(expectedDigest, suppliedDigest)) {
      res.status(403).json({ error: 'Invalid deploy token' });
      return;
    }

    if (req.body?.checkFirst !== false) {
      await updates.checkForUpdates();
    }
    const result = await updates.applyUpdate({
      dryRun: Boolean(req.body?.dryRun),
      force: Boolean(req.body?.force),
    });
    res.status(result.status).json(result);
  });

  // =========================================================================
  // 11. STATIC PUBLIC MEDIA + PRODUCTION SPA SERVING
  // =========================================================================
  if (fs.existsSync(publicDir)) {
    app.use(express.static(publicDir, { maxAge: '1h' }));
  }
  if (fs.existsSync(distDir)) {
    // Fixes M-P2-3: index: false so dist/index.html is ALWAYS served with Cache-Control: no-cache across updates!
    app.use(
      express.static(distDir, {
        maxAge: '7d',
        index: false,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get(/^(?!\/api\/|\/media\/|\/healthz$).*/, (_req, res) => {
      const idx = path.join(distDir, 'index.html');
      if (fs.existsSync(idx)) {
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile('index.html', { root: distDir });
      } else {
        res.status(404).send('Run npm run build to generate client bundle');
      }
    });
  }

  // Without this, a mistake would answer with a page that shows the inside of the server
  app.use((err: { status?: number }, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      console.error(`[bits] ${routeOf(req)}: ${res.statusCode} ${kindAndPlace(err)}`);
      res.destroy(); // too late for an answer; Express would end it too, but write the whole error down
      return;
    }
    const status = err.status && err.status >= 400 && err.status < 500 ? err.status : 500;
    console.error(`[bits] ${routeOf(req)}: ${status} ${status === 500 ? kindAndPlace(err) : kindOf(err)}`);
    res.status(status).json({
      error:
        status === 500
          ? 'Something went wrong. Please try again.'
          : status === 413
            ? 'That is too much to send at once.'
            : 'bits could not read that. Please try again.',
    });
  });

  const close = async () => {
    clearInterval(healthTimer);
    clearInterval(cleanupTimer);
    promptScheduler.stop();
    await clearingEarlierAnswers;
    await captions.stop();
    await removingFiles;
    for (const v of pqcSessions.values()) {
      v.key.fill(0);
    }
    pqcSessions.clear();
    checkpointAndCloseDatabase(db);
  };

  return { app, db, storage, push, bus, updates, promptScheduler, captions, pqcIdentity, close };
}
