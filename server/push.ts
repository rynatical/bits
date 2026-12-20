import crypto from 'node:crypto';
import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import { createRequire } from 'node:module';
import type { DatabaseSync } from 'node:sqlite';
import { isStillVisible, notificationPath } from './activity.ts';
import { DEFAULT_NOTIF_PREFS, NotificationPrefs, parseNotifPrefs } from './db.ts';
import { circleWithSelf, readerFor } from './handles.ts';

const require = createRequire(import.meta.url);
const webpush = require('web-push') as typeof import('web-push');

const MAX_PER_USER_DEVICES = 10;
const MAX_TOTAL_DEVICES = 200;

export type NotificationKind =
  | 'comment_reply'
  | 'mention'
  | 'video_reply'
  | 'nfc_connect'
  | 'daily_prompt';

export interface PushDeviceView {
  id: string;
  endpointKey: string;
  service: string;
  label: string;
  createdAt: number;
  lastOkAt: number | null;
  lastError: string | null;
  lastErrorAt: number | null;
  testOkAt: number | null;
  fails: number;
}

const ALLOWED_PUSH_EXACT_HOSTS = new Set([
  'fcm.googleapis.com',
  'web.push.apple.com',
  'updates.push.services.mozilla.com',
]);

const ALLOWED_PUSH_SUFFIXES = [
  '.notify.windows.com',
  '.push.services.mozilla.com',
];

/**
 * Rejects loopback, RFC1918, link-local, CGNAT, ULA, multicast, and IPv4-mapped IPv6 addresses
 * so DNS rebinding against browser push hostnames can never hit internal/host services (fixes M2).
 */
export function isBlockedPushIp(ip: string): boolean {
  const lower = ip.toLowerCase();
  // Unwrap IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1)
  if (lower.startsWith('::ffff:')) {
    const v4 = lower.slice(7);
    if (net.isIPv4(v4)) return isBlockedPushIp(v4);
  }
  if (net.isIPv4(lower)) {
    const parts = lower.split('.').map((n) => Number.parseInt(n, 10));
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return true; // Link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true; // Multicast + reserved
    return false;
  }
  if (net.isIPv6(lower)) {
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA fc00::/7
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
      return true; // Link-local fe80::/10
    }
    if (lower.startsWith('ff')) return true; // Multicast
    return false;
  }
  return true;
}

const safePushHttpsAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 16,
  lookup: (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) {
        callback(err, '', 4);
        return;
      }
      const list = Array.isArray(addresses) ? addresses : [];
      if (list.length === 0) {
        callback(new Error('Push host resolved to no addresses'), '', 4);
        return;
      }
      for (const entry of list) {
        if (isBlockedPushIp(entry.address)) {
          callback(new Error('Push host resolved to a blocked private/internal IP'), '', 4);
          return;
        }
      }
      const first = list[0];
      if ((options as { all?: boolean }).all) {
        (callback as unknown as (e: null, addrs: dns.LookupAddress[]) => void)(null, list);
      } else {
        callback(null, first.address, first.family);
      }
    });
  },
});

export function sanitizePushRelativeUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '/';
  if (/[\x00-\x1f\x7f]/.test(raw)) return '/';
  const trimmed = raw.trim();
  if (/^\/(?![/\\])/.test(trimmed)) return trimmed.slice(0, 200);
  return '/';
}

export function computeEndpointKey(endpoint: string): string {
  return crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 16);
}

export function classifyPushService(endpoint: string): string {
  try {
    const host = new URL(endpoint).hostname.toLowerCase();
    if (host === 'web.push.apple.com') return 'Apple (Safari)';
    if (host === 'fcm.googleapis.com') return 'Google (Chrome / Android)';
    if (host.endsWith('.notify.windows.com')) return 'Microsoft (Edge)';
    if (host === 'updates.push.services.mozilla.com' || host.endsWith('.push.services.mozilla.com')) {
      return 'Mozilla (Firefox)';
    }
    return 'Web Push';
  } catch {
    return 'Web Push';
  }
}

export function defaultDeviceLabelFromUA(ua = ''): string {
  const s = ua.toLowerCase();
  if (s.includes('iphone')) return 'Safari on iPhone';
  if (s.includes('ipad')) return 'Safari on iPad';
  if (s.includes('android') && s.includes('chrome')) return 'Chrome on Android';
  if (s.includes('android')) return 'Android Browser';
  if (s.includes('mac os') && s.includes('safari') && !s.includes('chrome')) return 'Safari on Mac';
  if (s.includes('chrome')) return 'Chrome';
  if (s.includes('firefox')) return 'Firefox';
  return 'Mobile Device';
}

/**
 * Mirrors GC Hub's strict SSRF-hardened Web Push endpoint validation:
 * HTTPS only, port 443, no IP literals/localhost/LAN, and exact official browser push host allowlist.
 */
export function validatePushEndpoint(endpoint: unknown): { ok: true; url: string } | { ok: false; error: string } {
  if (typeof endpoint !== 'string' || endpoint.length < 16 || endpoint.length > 2048) {
    return { ok: false, error: 'Invalid push endpoint length' };
  }
  if (/[^\x21-\x7e]/.test(endpoint)) {
    return { ok: false, error: 'Push endpoint contains invalid characters' };
  }

  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return { ok: false, error: 'Malformed push endpoint URL' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Push endpoint must use HTTPS' };
  }
  if (parsed.port && parsed.port !== '443') {
    return { ok: false, error: 'Push endpoint must use standard port 443' };
  }
  if (parsed.username || parsed.password || parsed.hash) {
    return { ok: false, error: 'Push endpoint must not include credentials or fragments' };
  }

  const host = parsed.hostname.toLowerCase();
  if (
    net.isIP(host) !== 0 ||
    host.includes(':') ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.lan') ||
    host.endsWith('.internal')
  ) {
    return { ok: false, error: 'Private or IP-literal push endpoints are blocked' };
  }

  const allowed =
    ALLOWED_PUSH_EXACT_HOSTS.has(host) ||
    ALLOWED_PUSH_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length);
  if (!allowed) {
    return { ok: false, error: 'Push endpoint host is not an allowlisted browser push service' };
  }

  return { ok: true, url: endpoint };
}

export function validatePushKeys(keys: unknown): { ok: true; p256dh: string; auth: string } | { ok: false; error: string } {
  if (!keys || typeof keys !== 'object') {
    return { ok: false, error: 'Missing push encryption keys' };
  }
  const obj = keys as Record<string, unknown>;
  const p256dh = typeof obj.p256dh === 'string' ? obj.p256dh.trim() : '';
  const auth = typeof obj.auth === 'string' ? obj.auth.trim() : '';

  if (!/^[A-Za-z0-9_-]{80,100}$/.test(p256dh) || !/^[A-Za-z0-9_-]{20,26}$/.test(auth)) {
    return { ok: false, error: 'Push keys must be valid unpadded base64url strings' };
  }

  const pubBuf = Buffer.from(p256dh, 'base64url');
  const authBuf = Buffer.from(auth, 'base64url');
  if (pubBuf.length !== 65 || pubBuf[0] !== 0x04) {
    return { ok: false, error: 'p256dh must be a 65-byte uncompressed P-256 public key' };
  }
  if (authBuf.length !== 16) {
    return { ok: false, error: 'auth secret must be 16 bytes' };
  }

  try {
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.generateKeys();
    ecdh.computeSecret(pubBuf);
  } catch {
    return { ok: false, error: 'p256dh is not a valid point on P-256' };
  }

  return { ok: true, p256dh, auth };
}

export function isNotifKindEnabled(prefs: NotificationPrefs, kind: NotificationKind): boolean {
  switch (kind) {
    case 'comment_reply':
      return prefs.replies;
    case 'mention':
      return prefs.mentions;
    case 'video_reply':
      return prefs.videoReplies;
    case 'nfc_connect':
      return prefs.nfcConnects;
    case 'daily_prompt':
      return prefs.dailyPrompt;
  }
}

export class WebPushManager {
  private db: DatabaseSync;
  private offline: boolean;
  private subject: string;

  constructor(db: DatabaseSync, options?: { offline?: boolean; subject?: string }) {
    this.db = db;
    this.offline = options?.offline ?? process.env.BITS_PUSH_OFFLINE === '1';
    this.subject = this.sanitizeSubject(
      options?.subject ?? process.env.BITS_VAPID_SUBJECT ?? 'mailto:bits-admin@bits.app'
    );
  }

  private sanitizeSubject(raw: string): string {
    if (raw.startsWith('mailto:')) return raw;
    try {
      const u = new URL(raw);
      if (
        u.protocol === 'https:' &&
        !u.port &&
        net.isIP(u.hostname) === 0 &&
        u.hostname !== 'localhost'
      ) {
        return `https://${u.hostname}`;
      }
    } catch {
      // fall through
    }
    return 'mailto:bits-admin@bits.app';
  }

  /**
   * Lazily generates and persists a single atomic VAPID JSON keypair row (fixes H6 race!).
   */
  getOrCreateVapidKeys(): { publicKey: string; privateKey: string } {
    const row = this.db
      .prepare('SELECT value FROM settings_kv WHERE key = ?')
      .get('push_vapid_keypair_v1') as { value: string } | undefined;

    if (row?.value) {
      return JSON.parse(row.value) as { publicKey: string; privateKey: string };
    }

    const generated = webpush.generateVAPIDKeys();
    const now = Date.now();
    this.db
      .prepare(
        'INSERT INTO settings_kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING'
      )
      .run(
        'push_vapid_keypair_v1',
        JSON.stringify({ publicKey: generated.publicKey, privateKey: generated.privateKey }),
        now
      );

    const finalRow = this.db
      .prepare('SELECT value FROM settings_kv WHERE key = ?')
      .get('push_vapid_keypair_v1') as { value: string };
    return JSON.parse(finalRow.value) as { publicKey: string; privateKey: string };
  }

  getPublicKey(): string {
    return this.getOrCreateVapidKeys().publicKey;
  }

  subscribe(params: {
    userId: string;
    endpoint: string;
    p256dh: string;
    auth: string;
    label?: string;
    userAgent?: string;
    takeOver?: boolean;
    sessionHash?: string;
  }): { ok: true; device: PushDeviceView } | { ok: false; status: number; error: string; reason?: string } {
    const epCheck = validatePushEndpoint(params.endpoint);
    if (!epCheck.ok) return { ok: false, status: 400, error: epCheck.error };

    const keyCheck = validatePushKeys({ p256dh: params.p256dh, auth: params.auth });
    if (!keyCheck.ok) return { ok: false, status: 400, error: keyCheck.error };

    const now = Date.now();
    const endpointKey = computeEndpointKey(epCheck.url);
    const existing = this.db
      .prepare('SELECT id, user_id, label FROM push_subscriptions WHERE endpoint = ?')
      .get(epCheck.url) as { id: string; user_id: string; label: string } | undefined;

    const isTakeOver = Boolean(existing && existing.user_id !== params.userId);
    if (isTakeOver && !params.takeOver) {
      return {
        ok: false,
        status: 409,
        error: 'This browser is currently registered to another Bits account',
        reason: 'owned',
      };
    }

    // Enforce per-user device cap on new registrations AND cross-user takeOvers (fixes C3!)
    if (!existing || isTakeOver) {
      const userCount = (
        this.db
          .prepare('SELECT COUNT(*) AS c FROM push_subscriptions WHERE user_id = ?')
          .get(params.userId) as { c: number }
      ).c;
      if (userCount >= MAX_PER_USER_DEVICES) {
        return {
          ok: false,
          status: 409,
          error: 'Device limit reached. Remove an old device in Settings first',
          reason: 'too-many-devices',
        };
      }
    }

    // Never inherit previous owner's label on takeOver (fixes C3!)
    const cleanLabel = (
      params.label?.replace(/[\x00-\x1f\x7f]/g, '').trim() ||
      (!isTakeOver ? existing?.label : undefined) ||
      defaultDeviceLabelFromUA(params.userAgent)
    ).slice(0, 40);

    if (existing) {
      this.db
        .prepare(
          `UPDATE push_subscriptions
           SET user_id = ?, p256dh = ?, auth = ?, label = ?, user_agent = ?, updated_at = ?, session_hash = ?, fails = 0,
               last_ok_at = CASE WHEN ? THEN NULL ELSE last_ok_at END,
               last_error = CASE WHEN ? THEN NULL ELSE last_error END,
               last_error_at = CASE WHEN ? THEN NULL ELSE last_error_at END,
               test_ok_at = CASE WHEN ? THEN NULL ELSE test_ok_at END
           WHERE id = ?`
        )
        .run(
          params.userId,
          keyCheck.p256dh,
          keyCheck.auth,
          cleanLabel,
          (params.userAgent ?? '').slice(0, 240),
          now,
          params.sessionHash ?? null,
          isTakeOver ? 1 : 0,
          isTakeOver ? 1 : 0,
          isTakeOver ? 1 : 0,
          isTakeOver ? 1 : 0,
          existing.id
        );
      return { ok: true, device: this.getDeviceViewById(existing.id, params.userId)! };
    }

    const totalCount = (
      this.db.prepare('SELECT COUNT(*) AS c FROM push_subscriptions').get() as { c: number }
    ).c;
    if (totalCount >= MAX_TOTAL_DEVICES) {
      return {
        ok: false,
        status: 409,
        error: 'Server device limit reached. Contact the host admin',
        reason: 'too-many-devices',
      };
    }

    const id = `dev_${crypto.randomBytes(8).toString('hex')}`;
    this.db
      .prepare(
        `INSERT INTO push_subscriptions
         (id, endpoint, endpoint_key, p256dh, auth, user_id, label, user_agent, created_at, updated_at, session_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        epCheck.url,
        endpointKey,
        keyCheck.p256dh,
        keyCheck.auth,
        params.userId,
        cleanLabel,
        (params.userAgent ?? '').slice(0, 240),
        now,
        now,
        params.sessionHash ?? null
      );

    return { ok: true, device: this.getDeviceViewById(id, params.userId)! };
  }

  listDevices(userId: string, hereEndpointKey?: string) {
    const rows = this.db
      .prepare(
        `SELECT id, endpoint, endpoint_key, label, created_at, last_ok_at, last_error, last_error_at, fails, test_ok_at
         FROM push_subscriptions WHERE user_id = ? ORDER BY updated_at DESC`
      )
      .all(userId) as Array<{
      id: string;
      endpoint: string;
      endpoint_key: string;
      label: string;
      created_at: number;
      last_ok_at: number | null;
      last_error: string | null;
      last_error_at: number | null;
      fails: number;
      test_ok_at: number | null;
    }>;

    const devices: PushDeviceView[] = rows.map((r) => ({
      id: r.id,
      endpointKey: r.endpoint_key,
      service: classifyPushService(r.endpoint),
      label: r.label,
      createdAt: r.created_at,
      lastOkAt: r.last_ok_at,
      lastError: r.last_error,
      lastErrorAt: r.last_error_at,
      testOkAt: r.test_ok_at,
      fails: r.fails,
    }));

    let here = null;
    if (hereEndpointKey && /^[a-f0-9]{16}$/.test(hereEndpointKey)) {
      const match = this.db
        .prepare(
          `SELECT id, user_id, label, last_ok_at, last_error, last_error_at, test_ok_at
           FROM push_subscriptions WHERE endpoint_key = ?`
        )
        .get(hereEndpointKey) as
        | {
            id: string;
            user_id: string;
            label: string;
            last_ok_at: number | null;
            last_error: string | null;
            last_error_at: number | null;
            test_ok_at: number | null;
          }
        | undefined;

      if (match) {
        const mine = match.user_id === userId;
        // Redact ALL metadata when owned by another user (fixes C3 metadata leak!)
        here = {
          on: true,
          mine,
          id: mine ? match.id : null,
          label: mine ? match.label : null,
          lastOkAt: mine ? match.last_ok_at : null,
          lastError: mine ? match.last_error : null,
          lastErrorAt: mine ? match.last_error_at : null,
          testOkAt: mine ? match.test_ok_at : null,
        };
      } else {
        const dropped = this.db
          .prepare('SELECT label FROM push_dropped WHERE endpoint_key = ? AND user_id = ?')
          .get(hereEndpointKey, userId) as { label: string } | undefined;
        here = {
          on: false,
          mine: false,
          id: null,
          label: dropped?.label ?? null,
          lastOkAt: null,
          lastError: null,
          lastErrorAt: null,
          testOkAt: null,
          // Nobody turned them off here, so the app may turn them on again
          ...(dropped && { droppedAtSignOut: true }),
        };
      }
    }

    return { devices, here };
  }

  getDeviceViewById(id: string, ownerUserId?: string): PushDeviceView | null {
    const r = (
      ownerUserId
        ? this.db
            .prepare(
              `SELECT id, endpoint, endpoint_key, label, created_at, last_ok_at, last_error, last_error_at, fails, test_ok_at
               FROM push_subscriptions WHERE id = ? AND user_id = ?`
            )
            .get(id, ownerUserId)
        : this.db
            .prepare(
              `SELECT id, endpoint, endpoint_key, label, created_at, last_ok_at, last_error, last_error_at, fails, test_ok_at
               FROM push_subscriptions WHERE id = ?`
            )
            .get(id)
    ) as
      | {
          id: string;
          endpoint: string;
          endpoint_key: string;
          label: string;
          created_at: number;
          last_ok_at: number | null;
          last_error: string | null;
          last_error_at: number | null;
          fails: number;
          test_ok_at: number | null;
        }
      | undefined;
    if (!r) return null;
    return {
      id: r.id,
      endpointKey: r.endpoint_key,
      service: classifyPushService(r.endpoint),
      label: r.label,
      createdAt: r.created_at,
      lastOkAt: r.last_ok_at,
      lastError: r.last_error,
      lastErrorAt: r.last_error_at,
      testOkAt: r.test_ok_at,
      fails: r.fails,
    };
  }

  /**
   * Always scoped by userId for both id and endpoint (fixes C3 cross-user unsubscribe IDOR!).
   */
  unsubscribe(userId: string, params: { id?: string; endpoint?: string }): boolean {
    if (params.endpoint) {
      this.db
        .prepare('DELETE FROM push_dropped WHERE endpoint_key = ? AND user_id = ?')
        .run(computeEndpointKey(params.endpoint), userId);
      const info = this.db
        .prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?')
        .run(params.endpoint, userId);
      return Number(info.changes) > 0;
    }
    if (params.id) {
      const info = this.db
        .prepare('DELETE FROM push_subscriptions WHERE id = ? AND user_id = ?')
        .run(params.id, userId);
      return Number(info.changes) > 0;
    }
    return false;
  }

  /** Hands one encrypted message to the push service of that phone. */
  async deliver(
    phone: { endpoint: string; p256dh: string; auth: string },
    content: string,
    { ttl, urgent }: { ttl?: number; urgent?: boolean }
  ) {
    const vapid = this.getOrCreateVapidKeys();
    await webpush.sendNotification(
      { endpoint: phone.endpoint, keys: { p256dh: phone.p256dh, auth: phone.auth } },
      content,
      {
        TTL: ttl ?? 86400,
        urgency: urgent ? 'high' : 'normal',
        timeout: 8000,
        agent: safePushHttpsAgent,
        vapidDetails: { subject: this.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
      } as Parameters<typeof webpush.sendNotification>[2]
    );
  }

  /**
   * Sends a single push payload to one subscription row with immediate 404/410 pruning
   * and DNS-rebinding-protected HTTPS agent.
   */
  async sendToDevice(
    deviceId: string,
    payload: { title: string; body: string; tag: string; url: string; urgent?: boolean },
    options?: { ttl?: number; isTest?: boolean }
  ): Promise<{ ok: boolean; gone?: boolean; error?: string; sentAt?: number }> {
    const row = this.db
      .prepare('SELECT id, user_id, endpoint, p256dh, auth FROM push_subscriptions WHERE id = ?')
      .get(deviceId) as
      | { id: string; user_id: string; endpoint: string; p256dh: string; auth: string }
      | undefined;

    if (!row) return { ok: false, gone: true, error: 'Device subscription not found' };

    const epCheck = validatePushEndpoint(row.endpoint);
    if (!epCheck.ok) {
      this.db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(row.id);
      return { ok: false, gone: true, error: epCheck.error };
    }

    const now = Date.now();
    this.db.prepare('UPDATE push_subscriptions SET last_try_at = ? WHERE id = ?').run(now, row.id);

    if (this.offline) {
      this.db
        .prepare(
          `UPDATE push_subscriptions SET fails = 0, last_ok_at = ?, test_ok_at = COALESCE(?, test_ok_at) WHERE id = ?`
        )
        .run(now, options?.isTest ? now : null, row.id);
      return { ok: true, sentAt: now };
    }

    const jsonPayload = JSON.stringify({
      title: payload.title.slice(0, 80),
      body: payload.body.slice(0, 240),
      tag: payload.tag.slice(0, 64),
      url: sanitizePushRelativeUrl(payload.url),
      urgent: Boolean(payload.urgent),
      account: row.user_id, // so a tap never opens it for somebody else who signed in here since
    });

    try {
      await this.deliver(row, jsonPayload, { ttl: options?.ttl, urgent: payload.urgent });

      this.db
        .prepare(
          `UPDATE push_subscriptions SET fails = 0, last_ok_at = ?, test_ok_at = COALESCE(?, test_ok_at) WHERE id = ?`
        )
        .run(now, options?.isTest ? now : null, row.id);
      return { ok: true, sentAt: now };
    } catch (err: unknown) {
      const statusCode =
        typeof err === 'object' && err !== null && 'statusCode' in err
          ? Number((err as { statusCode?: number }).statusCode)
          : 0;
      if (statusCode === 404 || statusCode === 410) {
        this.db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(row.id);
        return { ok: false, gone: true, error: 'Subscription expired and was removed' };
      }
      const safeErr =
        statusCode > 0 ? `Push service returned HTTP ${statusCode}` : 'Push delivery failed';
      this.db
        .prepare(
          `UPDATE push_subscriptions SET fails = fails + 1, last_error = ?, last_error_at = ? WHERE id = ?`
        )
        .run(safeErr, now, row.id);
      return { ok: false, error: safeErr };
    }
  }

  /**
   * Records an in-app notification AND dispatches Web Push strictly if the user's preferences allow it.
   * New posts of friends do not come through here (see newPosts.ts): those never enter the activity list.
   */
  async notifyUser(params: {
    userId: string;
    kind: NotificationKind;
    actorId?: string | null;
    targetPostId?: string | null;
    targetCommentId?: string | null;
    targetResponseId?: string | null;
    targetReplyId?: string | null;
    title: string;
    body: string;
    /** Where a tap leads, if not to what the notification is about. */
    url?: string;
    urgent?: boolean;
    /** Epoch ms after which pushing is pointless; sets remaining-seconds TTL and stops sends once past. */
    until?: number;
  }): Promise<boolean> {
    if (!this.isOn(params.userId, params.kind)) return false;

    const notifId = `ntf_${crypto.randomBytes(8).toString('hex')}`;
    const now = Date.now();
    const safeUrl = sanitizePushRelativeUrl(
      params.url && params.url !== '/' ? params.url : notificationPath(params)
    );

    this.db
      .prepare(
        `INSERT INTO notifications
         (id, user_id, kind, actor_id, target_post_id, target_comment_id, target_response_id, target_reply_id, title, body, url, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        notifId,
        params.userId,
        params.kind,
        params.actorId ?? null,
        params.targetPostId ?? null,
        params.targetCommentId ?? null,
        params.targetResponseId ?? null,
        params.targetReplyId ?? null,
        params.title,
        params.body,
        safeUrl,
        now
      );

    await this.sendToPhones(
      params.userId,
      {
        title: params.title,
        body: params.body,
        tag: `bits-${params.kind}-${params.targetPostId ?? notifId}`,
        url: safeUrl,
        urgent: params.urgent,
      },
      () => this.isOn(params.userId, params.kind) && isStillVisible(this.db, params.userId, notifId),
      params.until
    );
    return true;
  }

  /**
   * Sends to every phone of this person, at most four at a time, in words this person may read.
   * `stillWanted` is asked before each round, because what it is about can be gone by then.
   */
  async sendToPhones(
    userId: string,
    payload: Parameters<WebPushManager['sendToDevice']>[1],
    stillWanted: () => boolean,
    until?: number
  ) {
    const phones = this.db.prepare('SELECT id FROM push_subscriptions WHERE user_id = ?').all(userId) as Array<{
      id: string;
    }>;
    for (let i = 0; i < phones.length && stillWanted(); i += 4) {
      const ttl = until === undefined ? undefined : Math.floor((until - Date.now()) / 1000);
      if (ttl !== undefined && ttl <= 0) break;
      const body = readerFor(this.db, circleWithSelf(this.db, userId))(payload.body);
      await Promise.allSettled(
        phones
          .slice(i, i + 4)
          .map((p) => this.sendToDevice(p.id, { ...payload, body }, ttl === undefined ? undefined : { ttl }))
      );
    }
  }

  private isOn(userId: string, kind: NotificationKind): boolean {
    const row = this.db.prepare('SELECT notif_prefs_json FROM users WHERE id = ?').get(userId) as
      | { notif_prefs_json: string }
      | undefined;
    return Boolean(row && isNotifKindEnabled(parseNotifPrefs(row.notif_prefs_json), kind));
  }

  updatePrefs(userId: string, patch: Partial<NotificationPrefs>): NotificationPrefs {
    const row = this.db
      .prepare('SELECT notif_prefs_json FROM users WHERE id = ?')
      .get(userId) as { notif_prefs_json: string } | undefined;
    const curr = parseNotifPrefs(row?.notif_prefs_json);
    const next: NotificationPrefs = {
      replies: typeof patch.replies === 'boolean' ? patch.replies : curr.replies,
      mentions: typeof patch.mentions === 'boolean' ? patch.mentions : curr.mentions,
      videoReplies: typeof patch.videoReplies === 'boolean' ? patch.videoReplies : curr.videoReplies,
      nfcConnects: typeof patch.nfcConnects === 'boolean' ? patch.nfcConnects : curr.nfcConnects,
      dailyPrompt: typeof patch.dailyPrompt === 'boolean' ? patch.dailyPrompt : curr.dailyPrompt,
      newPosts: typeof patch.newPosts === 'boolean' ? patch.newPosts : curr.newPosts,
    };
    this.db
      .prepare('UPDATE users SET notif_prefs_json = ? WHERE id = ?')
      .run(JSON.stringify(next), userId);
    return next;
  }
}

export { DEFAULT_NOTIF_PREFS };
