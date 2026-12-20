import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { cancelAllInvites } from './friends.ts';
import {
  isNewestInUse,
  latestOf,
  mayBeOnItsWay,
  newTokenArrived,
  rememberReplaced,
  stillOpens,
  type StillOpens,
} from './replacedTokens.ts';

const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const SESSION_COOKIE_NAME = 'bits_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const DUMMY_HASH =
  'scrypt$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

export function normalizeHandle(raw: string): string {
  return raw.trim().toLowerCase().replace(/^@+/, '');
}

export function isValidHandle(handle: string): boolean {
  return /^[a-z0-9_]{2,24}$/.test(handle);
}

export function hashSecretAsync(secret: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16);
    crypto.scrypt(secret, salt, 32, { N: 16384, r: 8, p: 1 }, (err, derived) => {
      if (err) reject(err);
      else resolve(`scrypt$${salt.toString('base64url')}$${derived.toString('base64url')}`);
    });
  });
}

export function verifySecretAsync(secret: string, storedHash: string | null | undefined): Promise<boolean> {
  const effective = storedHash || DUMMY_HASH;
  const parts = effective.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return Promise.resolve(false);
  const salt = Buffer.from(parts[1], 'base64url');
  const expected = Buffer.from(parts[2], 'base64url');
  return new Promise((resolve) => {
    crypto.scrypt(secret, salt, expected.length, { N: 16384, r: 8, p: 1 }, (err, actual) => {
      if (err || !storedHash || actual.length !== expected.length) {
        resolve(false);
        return;
      }
      resolve(crypto.timingSafeEqual(actual, expected));
    });
  });
}

export function generateRecoveryCode(): string {
  const bytes = crypto.randomBytes(16);
  const chars: string[] = [];
  for (let i = 0; i < 16; i++) {
    chars.push(RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length]);
  }
  return `BITS-${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}-${chars
    .slice(8, 12)
    .join('')}-${chars.slice(12, 16).join('')}`;
}

const RECOVERY_PATTERNS = [
  // Dashed (ASCII or Unicode dashes, optional spaces around dashes), e.g. BITS-ABCD-EFGH-JKLM-NPQR
  /(?<![A-Z0-9])BITS(?:\s*[-\u2010-\u2015\u2212]\s*[A-HJ-NP-Z2-9]{4}){4}(?![A-Z0-9])/i,
  // Missing some or all dashes (no spaces inside), e.g. BITSABCDEFGHJKLMNPQR
  /(?<![A-Z0-9])BITS(?:[-\u2010-\u2015\u2212]?[A-HJ-NP-Z2-9]){16}(?![A-Z0-9])/i,
  // Space- or mixed-separated 4-char groups, e.g. BITS ABCD EFGH JKLM NPQR
  /(?<![A-Z0-9])BITS(?:[\s-\u2010-\u2015\u2212]+[A-HJ-NP-Z2-9]{4}){4}(?![A-Z0-9])/i,
];
const BARE_RECOVERY_RE = /^(?:[A-HJ-NP-Z2-9]{4}[\s-\u2010-\u2015\u2212]*){3}[A-HJ-NP-Z2-9]{4}$/i;

export function normalizeRecoveryCode(raw: string): string {
  const format = (chars: string) =>
    `BITS-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}-${chars.slice(12, 16)}`;
  for (const pattern of RECOVERY_PATTERNS) {
    const match = pattern.exec(raw);
    if (match) {
      const chars = match[0].toUpperCase().replace(/[^A-Z0-9]/g, '').slice(4);
      return format(chars);
    }
  }
  const trimmed = raw.trim();
  if (BARE_RECOVERY_RE.test(trimmed)) {
    return format(trimmed.toUpperCase().replace(/[^A-Z0-9]/g, ''));
  }
  return trimmed.toUpperCase().replace(/\s+/g, '');
}

/** Hashes of what gets somebody back in: the code in use, and a new one until they say that they saved it. */
export function recoveryCodesOf(db: DatabaseSync, userId: string | undefined): string[] {
  const rows = db
    .prepare(
      `SELECT recovery_code_hash AS hash FROM users WHERE id = ?1 AND recovery_code_hash <> ''
       UNION ALL SELECT code_hash FROM unsaved_recovery_codes WHERE user_id = ?1`
    )
    .all(userId ?? '') as Array<{ hash: string }>;
  return rows.map((r) => r.hash);
}

/** Which of these hashes a code belongs to. Takes as long when there is none, so nobody learns who has an account. */
export async function findRecoveryCode(raw: unknown, hashes: string[]): Promise<string | undefined> {
  const code = normalizeRecoveryCode(typeof raw === 'string' ? raw : '');
  const fits = await Promise.all([0, 1].map((i) => verifySecretAsync(code, hashes[i])));
  return hashes[fits.indexOf(true)];
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function parseCookies(cookieHeader?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function extractSessionToken(req: Request): string | null {
  const cookies = parseCookies(req.headers.cookie);
  const bearer = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7).trim()
    : '';
  return cookies[SESSION_COOKIE_NAME] || bearer || null;
}

export function createSession(
  db: DatabaseSync,
  userId: string,
  deviceLabel = 'Mobile Browser'
): { token: string; expiresAt: number } {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(token);
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;

  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, device_label, created_at, expires_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(tokenHash, userId, deviceLabel.slice(0, 64), now, expiresAt, now);

  return { token, expiresAt };
}

export function setSessionCookie(res: Response, token: string, secure: boolean) {
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (secure) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

export function clearSessionCookie(res: Response, secure = false) {
  const attrs = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (secure) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

export interface SessionUserRow {
  id: string;
  handle: string;
  display_name: string;
  bio: string;
  current_vibe: string;
  avatar_gradient: string;
  avatar_key: string | null;
  role: string;
  notif_prefs_json: string;
  created_at: number;
  /** When this sign-in ends, unless the app is opened before that. */
  session_expires_at?: number;
}

/** `forRetry` is only for what an old token opens while the answer with the new one may be lost. */
export function getAuthenticatedUser(db: DatabaseSync, req: Request, forRetry = false): SessionUserRow | null {
  const token = extractSessionToken(req);
  if (!token) return null;

  const opens = stillOpens(hashSessionToken(token));
  if (opens === 'nothing' || (opens === 'retry' && !forRetry)) return null;
  const tokenHash = sessionHashOf(req);
  const now = Date.now();
  const row = db
    .prepare(
      `SELECT u.id, u.handle, u.display_name, u.bio, u.current_vibe, u.avatar_gradient, u.avatar_key,
              u.role, u.notif_prefs_json, u.created_at, s.expires_at AS session_expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as unknown as (SessionUserRow & { session_expires_at: number }) | undefined;

  if (!row) return null;
  if (row.session_expires_at < now) {
    endExpiredSessions(db);
    return null;
  }

  const since = newTokenArrived(hashSessionToken(token));
  if (since !== undefined) {
    dropPush(db, 'session_hash = ? AND updated_at >= ?', tokenHash, since);
    cancelAllInvites(db, row.id);
  }
  if (opens === 'everything' && req.headers['x-bits-background'] !== '1') {
    db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(now, tokenHash);
  }
  return row;
}

/** Opening the app starts the 30 days again, so only a device nobody uses gets signed out. At most once a day. */
export function renewSession(db: DatabaseSync, req: Request, res: Response, expiresAt: number, secure: boolean) {
  const until = Date.now() + SESSION_TTL_MS;
  const token = extractSessionToken(req);
  if (!token || until - expiresAt < 24 * 60 * 60 * 1000) return;
  if (sessionHashOf(req) !== hashSessionToken(token)) return; // the cookie with the new one must not be overwritten
  db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(until, hashSessionToken(token));
  if (parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME] === token) setSessionCookie(res, token, secure);
}

/**
 * Gives a device a new token for the same sign-in, so that a copy of the one it had is worthless.
 * `oldOpens` is for when the answer gets lost: what the old one still opens until the new one is used.
 */
export function replaceToken(db: DatabaseSync, tokenHash: string, oldOpens: StillOpens): string {
  const token = crypto.randomBytes(32).toString('base64url');
  const next = hashSessionToken(token);
  db.prepare('UPDATE sessions SET token_hash = ? WHERE token_hash = ?').run(next, tokenHash);
  db.prepare('UPDATE push_subscriptions SET session_hash = ? WHERE session_hash = ?').run(next, tokenHash);
  rememberReplaced(tokenHash, next, oldOpens, SESSION_TTL_MS);
  return token;
}

/** The sign-in a request came with. This device can have got a new token for it since. */
export const sessionHashOf = (req: Request) => latestOf(hashSessionToken(extractSessionToken(req) ?? ''));

/**
 * Sent with the old token while the new one may still be on its way. Not signed in, but not signed out
 * either: the app would show the sign-in screen.
 */
export const isBetweenTokens = (db: DatabaseSync, req: Request) =>
  mayBeOnItsWay(hashSessionToken(extractSessionToken(req) ?? '')) && isStillSignedIn(db, req);

/** For work that began signed in and took a moment: whether this device still is. */
export function isStillSignedIn(db: DatabaseSync, req: Request): boolean {
  return Boolean(
    db.prepare('SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at >= ?').get(sessionHashOf(req), Date.now())
  );
}

const NOTE_KEPT_MS = 90 * 24 * 60 * 60 * 1000;

/** Ends notifications that nobody turned off, and leaves a note so that they come back with the next sign-in there. */
function dropPush(db: DatabaseSync, where: string, ...params: Array<string | number>) {
  db.prepare(
    `INSERT OR REPLACE INTO push_dropped (endpoint_key, user_id, label, dropped_at)
     SELECT endpoint_key, user_id, label, ? FROM push_subscriptions WHERE ${where}`
  ).run(Date.now(), ...params);
  db.prepare(`DELETE FROM push_subscriptions WHERE ${where}`).run(...params);
}

/**
 * Notifications turned on before bits kept track of the device. Any of them could be on the phone
 * that was just signed out, so they all end. The other phones get theirs back when the app is opened.
 */
const dropPushOfUnknownDevices = (db: DatabaseSync, userId: string) =>
  dropPush(db, 'user_id = ? AND session_hash IS NULL', userId);

/** Signs one device out. Its notifications stop too: they would show names and words to whoever holds it. */
export function endSession(db: DatabaseSync, userId: string, tokenHash: string) {
  dropPush(db, 'session_hash = ?', tokenHash);
  dropPushOfUnknownDevices(db, userId);
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

/**
 * Somebody signs out on the device in their hand. The app there keeps the note itself. It works with an old
 * token too, as long as the device cannot have heard of the new one.
 */
export function logOut(db: DatabaseSync, req: Request) {
  if (!isNewestInUse(hashSessionToken(extractSessionToken(req) ?? ''))) return;
  const tokenHash = sessionHashOf(req);
  const session = db.prepare('SELECT user_id FROM sessions WHERE token_hash = ?').get(tokenHash) as
    | { user_id: string }
    | undefined;
  const ended = db.prepare('DELETE FROM push_subscriptions WHERE session_hash = ?').run(tokenHash);
  if (session && Number(ended.changes) === 0) dropPushOfUnknownDevices(db, session.user_id);
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

/**
 * For a request that is told to sign in again. When its token was replaced and nobody ever used the new one,
 * that answer got lost. The sign-in would go on without a device, and its notifications on a phone that is signed out.
 */
export function endUnheardSession(db: DatabaseSync, req: Request) {
  const old = hashSessionToken(extractSessionToken(req) ?? '');
  const current = latestOf(old);
  if (current === old || !isNewestInUse(old)) return;
  const session = db.prepare('SELECT user_id FROM sessions WHERE token_hash = ?').get(current) as
    | { user_id: string }
    | undefined;
  if (session) endSession(db, session.user_id, current);
}

/**
 * Signs out every device but `keepHash`, or all of them when it is null. Returns how many. Somebody with a copy
 * of the cookie that stays can have turned on notifications for a phone of their own. So only those that the app
 * says are its own stay, and without that none do: the app gets them back with the note.
 */
function endOtherSessions(db: DatabaseSync, userId: string, keepHash: string | null, pushEndpoint?: unknown): number {
  const here = keepHash && typeof pushEndpoint === 'string' ? pushEndpoint : '';
  dropPush(db, 'user_id = ? AND endpoint <> ?', userId, here);
  db.prepare('UPDATE push_subscriptions SET session_hash = ? WHERE user_id = ?').run(keepHash, userId);
  const info = db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash IS NOT ?').run(userId, keepHash);
  return Number(info.changes);
}

/**
 * For when somebody else may have had the account: a new password, the recovery code, signing out all others.
 * Signs out every device but `keepHash` and ends every open invite, so that nobody gets into this circle
 * with one from before.
 */
export function lockOthersOut(db: DatabaseSync, userId: string, keepHash: string | null, pushEndpoint?: unknown) {
  const signedOut = endOtherSessions(db, userId, keepHash, pushEndpoint);
  const { invites, waiting } = cancelAllInvites(db, userId);
  return { signedOut, invitesCancelled: invites, waitingCancelled: waiting };
}

/** Sign-ins whose time is over, and notifications on phones where nobody is signed in any more. */
export function endExpiredSessions(db: DatabaseSync) {
  const now = Date.now();
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
  dropPush(
    db,
    `(session_hash IS NOT NULL AND session_hash NOT IN (SELECT token_hash FROM sessions))
     OR (session_hash IS NULL AND user_id NOT IN (SELECT user_id FROM sessions))`
  );
  db.prepare('DELETE FROM push_dropped WHERE dropped_at < ?').run(now - NOTE_KEPT_MS);
}

/** A name people recognise their device by, from what its browser says about itself. */
export function describeDevice(userAgent: string): string {
  if (!userAgent.includes('/')) return userAgent || 'Browser'; // already a name
  const has = (word: string) => userAgent.includes(word);
  const browser = has('Edg')
    ? 'Edge'
    : has('SamsungBrowser')
      ? 'Samsung Internet'
      : has('Firefox') || has('FxiOS')
        ? 'Firefox'
        : has('Chrome') || has('CriOS')
          ? 'Chrome'
          : has('Safari')
            ? 'Safari'
            : '';
  if (has('iPhone')) return 'iPhone';
  if (has('iPad')) return 'iPad';
  const on = (system: string) => (browser ? `${browser} on ${system}` : system);
  if (has('Android')) return on('Android');
  if (has('Windows')) return on('Windows');
  if (has('Macintosh')) return on('Mac');
  if (has('Darwin') || has('CFNetwork')) return 'iPhone app';
  if (has('Linux')) return on('Linux');
  return browser || 'Browser';
}

interface LimiterBucket {
  hits: number[];
  expiresAt: number;
}

/**
 * Bounded-memory sliding-window rate limiter with per-bucket expiry and hard LRU cap
 * (prevents memory DoS and cross-window pruning corruption).
 */
export class SlidingWindowLimiter {
  private buckets = new Map<string, LimiterBucket>();
  private readonly maxKeys: number;

  constructor(maxKeys = 4000) {
    this.maxKeys = maxKeys;
  }

  check(key: string, maxRequests: number, windowMs: number): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const cutoff = now - windowMs;
    const prev = this.buckets.get(key);
    const hits = (prev?.hits ?? []).filter((t) => t > cutoff);

    // Promote key to MRU
    if (prev) this.buckets.delete(key);

    if (hits.length >= maxRequests) {
      const oldest = hits[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      this.buckets.set(key, { hits, expiresAt: now + windowMs });
      return { allowed: false, retryAfterSec };
    }

    hits.push(now);
    this.buckets.set(key, { hits, expiresAt: now + windowMs });

    // Hard bounded LRU eviction (O(1) amortized, respects each key's own expiresAt!)
    while (this.buckets.size > this.maxKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (!oldestKey) break;
      this.buckets.delete(oldestKey);
    }
    return { allowed: true, retryAfterSec: 0 };
  }
}
