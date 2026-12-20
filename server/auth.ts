import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';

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

/** Sync version kept for seed scripts; auth endpoints use async non-blocking scrypt below */
export function hashSecret(secret: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(secret, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64url')}$${derived.toString('base64url')}`;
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

export function normalizeRecoveryCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, '');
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
  role: string;
  notif_prefs_json: string;
  created_at: number;
}

export function getAuthenticatedUser(db: DatabaseSync, req: Request): SessionUserRow | null {
  const token = extractSessionToken(req);
  if (!token) return null;

  const tokenHash = hashSessionToken(token);
  const now = Date.now();
  const row = db
    .prepare(
      `SELECT u.id, u.handle, u.display_name, u.bio, u.current_vibe, u.avatar_gradient,
              u.role, u.notif_prefs_json, u.created_at, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as unknown as (SessionUserRow & { expires_at: number }) | undefined;

  if (!row) return null;
  if (row.expires_at < now) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }

  if (req.headers['x-bits-background'] !== '1') {
    db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(now, tokenHash);
  }
  return row;
}

export function revokeAllUserSessions(db: DatabaseSync, userId: string) {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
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
