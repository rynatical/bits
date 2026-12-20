import type { Express, RequestHandler, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { AuthedRequest } from './app.ts';
import { Attempts, attemptIdOf } from './attempts.ts';
import {
  clearSessionCookie,
  describeDevice,
  endSession,
  findRecoveryCode,
  generateRecoveryCode,
  getAuthenticatedUser,
  hashSecretAsync,
  hashSessionToken,
  isStillSignedIn,
  lockOthersOut,
  recoveryCodesOf,
  replaceToken,
  sessionHashOf,
  setSessionCookie,
  SlidingWindowLimiter,
  verifySecretAsync,
} from './auth.ts';
import { rememberWhoWasAnswered } from './comments.ts';
import { getCircleIds, inTransaction, orderedPair } from './db.ts';
import { deleteWithMedia, mediaOf } from './deletion.ts';
import { peopleWhoKnow, retireHandle } from './handles.ts';
import { latestOf } from './replacedTokens.ts';
import type { MediaStorageManager } from './storage.ts';
import type { LiveEventBus } from './updates.ts';

interface Context {
  db: DatabaseSync;
  storage: MediaStorageManager;
  bus: LiveEventBus;
  limiter: SlidingWindowLimiter;
  requireAuth: RequestHandler;
  requireAuthOrRetry: RequestHandler;
  isSecureReq: (req: AuthedRequest) => boolean;
}

/** Short enough for a list, long enough that nobody can guess another one. Not the secret itself. */
const SESSION_ID = 'substr(token_hash, 1, 16)';

/** A name as people typed it, without line breaks or characters that turn the text around. Empty if nothing is left. */
export function cleanDisplayName(raw: string): string {
  const name = raw.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ').replace(/\s+/g, ' ').trim();
  return /[^\s\p{Cf}]/u.test(name) ? name : '';
}

export function mountAccountRoutes(app: Express, context: Context) {
  const { db, storage, bus, limiter, requireAuth, requireAuthOrRetry, isSecureReq } = context;
  const passwordHashOf = (userId: string) =>
    (db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId) as { password_hash: string } | undefined)
      ?.password_hash;

  const refusePassword = (res: Response) =>
    // 403, not 401: the person is still signed in
    void res.status(403).json({ error: 'That password is not right', code: 'WRONG_PASSWORD' });

  /**
   * Checking and hashing take a moment, in which this device can be signed out or the password be
   * changed somewhere else. So ask this after every wait, right before saving.
   */
  function isStillAllowed(req: AuthedRequest, res: Response, checkedHash: string): boolean {
    if (!isStillSignedIn(db, req)) {
      res.status(401).json({ error: 'Authentication required' });
      return false;
    }
    if (passwordHashOf(req.user!.id) !== checkedHash) {
      refusePassword(res);
      return false;
    }
    return true;
  }

  function isGuessing(req: AuthedRequest, res: Response): boolean {
    const rl = limiter.check(`password:${req.user!.id}`, 10, 60_000);
    if (rl.allowed) return false;
    res
      .status(429)
      .setHeader('Retry-After', String(rl.retryAfterSec))
      .json({ error: 'Too many attempts. Wait a minute and try again.' });
    return true;
  }

  /**
   * Asks for the password again and returns the hash it matched, or null after refusing. One limit
   * for every route that does, so none of them helps guessing.
   */
  async function confirmPassword(req: AuthedRequest, res: Response, password: unknown): Promise<string | null> {
    if (isGuessing(req, res)) return null;
    const stored = passwordHashOf(req.user!.id);
    if (!stored || !(await verifySecretAsync(typeof password === 'string' ? password : '', stored))) {
      refusePassword(res);
      return null;
    }
    return isStillAllowed(req, res, stored) ? stored : null;
  }

  /** `passwords` is a hash of the old and the new one together, so that a retry can be told from a guess */
  const changes = new Attempts<{
    tokenHash: string;
    passwords: string;
    passwordHash: string;
    hasCode: boolean;
    ended: ReturnType<typeof lockOthersOut>;
  }>();

  app.post('/api/auth/password', requireAuthOrRetry, (req: AuthedRequest, res) => {
    const id = attemptIdOf(req);
    const attempt = id && `${req.user!.id}:${id}`;
    return changes.inTurn(attempt, () => changePassword(req, res, attempt));
  });

  async function changePassword(req: AuthedRequest, res: Response, attempt: string | undefined) {
    res.setHeader('Cache-Control', 'no-store');
    const next = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
    if (next.length < 8 || next.length > 128) {
      res.status(400).json({ error: 'The new password needs 8 to 128 characters' });
      return;
    }
    const passwords = JSON.stringify([req.body?.currentPassword, next]);
    const recoveryCode = generateRecoveryCode();
    const setCode = (codeHash: string) =>
      db.prepare('UPDATE users SET recovery_code_hash = ? WHERE id = ?').run(codeHash, req.user!.id);

    const done = changes.get(attempt);
    const isRetry = done && latestOf(done.tokenHash) === sessionHashOf(req); // from the device that did it
    if (isRetry) {
      if (isGuessing(req, res)) return;
      if (await verifySecretAsync(passwords, done.passwords)) {
        const codeHash = await hashSecretAsync(recoveryCode);
        if (!isStillAllowed(req, res, done.passwordHash)) return;
        const token = inTransaction(db, () => {
          if (done.hasCode) setCode(codeHash); // nobody saw the last one
          return replaceToken(db, sessionHashOf(req), 'retry');
        });
        setSessionCookie(res, token, isSecureReq(req));
        res.json({ ok: true, ...done.ended, ...(done.hasCode && { recoveryCode }) });
        return;
      }
    }
    if (!getAuthenticatedUser(db, req)) {
      // The old token is only good for a retry
      if (isRetry) refusePassword(res);
      else requireAuth(req, res, () => {});
      return;
    }

    const checked = await confirmPassword(req, res, req.body?.currentPassword);
    if (!checked) return;
    const [hash, codeHash, passwordsHash] = await Promise.all(
      [next, recoveryCode, ...(attempt ? [passwords] : [])].map((secret) => hashSecretAsync(secret))
    );
    if (!isStillAllowed(req, res, checked)) return;
    const { ended, hasCode, token } = inTransaction(db, () => {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, req.user!.id);
      const hasCode = recoveryCodesOf(db, req.user!.id).length > 0;
      if (hasCode) setCode(codeHash); // whoever knew the old password may have made the one before
      return {
        ended: lockOthersOut(db, req.user!.id, sessionHashOf(req), req.body?.pushEndpoint),
        hasCode,
        token: replaceToken(db, sessionHashOf(req), attempt ? 'retry' : 'nothing'),
      };
    });
    const tokenHash = hashSessionToken(token);
    changes.set(attempt, { tokenHash, passwords: passwordsHash, passwordHash: hash, hasCode, ended });
    setSessionCookie(res, token, isSecureReq(req));
    res.json({ ok: true, ...ended, ...(hasCode && { recoveryCode }) });
  }

  const codes = new Attempts<never>();
  app.post('/api/auth/recovery-code', requireAuth, (req: AuthedRequest, res) => {
    const id = attemptIdOf(req);
    return codes.inTurn(id && `${req.user!.id}:${id}`, () => makeRecoveryCode(req, res));
  });

  /** The one before stays valid until `/saved`, so whatever gets lost, one that somebody has seen works. */
  async function makeRecoveryCode(req: AuthedRequest, res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    const before = recoveryCodesOf(db, req.user!.id).join();
    const checked = await confirmPassword(req, res, req.body?.password);
    if (!checked) return;
    const recoveryCode = generateRecoveryCode();
    const hash = await hashSecretAsync(recoveryCode);
    if (!isStillAllowed(req, res, checked)) return;
    if (recoveryCodesOf(db, req.user!.id).join() !== before) {
      res.status(409).json({ error: 'A new recovery code was made just now. Use that one, or try again.' });
      return;
    }
    db.prepare('INSERT OR REPLACE INTO unsaved_recovery_codes (user_id, code_hash) VALUES (?, ?)').run(req.user!.id, hash);
    res.json({ recoveryCode });
  }

  /** "I saved it": from now on only this code works. May be said again, and about any code that is in use. */
  app.post('/api/auth/recovery-code/saved', requireAuth, async (req: AuthedRequest, res) => {
    if (isGuessing(req, res)) return;
    const myId = req.user!.id;
    const codeHash = await findRecoveryCode(req.body?.recoveryCode, recoveryCodesOf(db, myId));
    if (!isStillSignedIn(db, req)) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!codeHash || !recoveryCodesOf(db, myId).includes(codeHash)) {
      res.status(409).json({ error: 'This code does not work any more. Make a new one.', code: 'CODE_ENDED' });
      return;
    }
    db.prepare('UPDATE users SET recovery_code_hash = ? WHERE id = ? AND recovery_code_hash <> ?').run(codeHash, myId, codeHash);
    res.json({ ok: true });
  });

  app.get('/api/auth/sessions', requireAuth, (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const rows = db
      .prepare(
        `SELECT ${SESSION_ID} AS id, token_hash = ? AS here, device_label, created_at, last_seen_at
         FROM sessions WHERE user_id = ? AND expires_at >= ? ORDER BY here DESC, last_seen_at DESC, rowid DESC`
      )
      .all(sessionHashOf(req), req.user!.id, Date.now()) as Record<string, unknown>[];
    res.json({
      sessions: rows.map((r) => ({
        id: r.id,
        name: describeDevice(r.device_label as string),
        current: r.here === 1,
        createdAt: r.created_at,
        lastSeenAt: r.last_seen_at,
      })),
    });
  });

  app.delete('/api/auth/sessions', requireAuth, (req: AuthedRequest, res) => {
    const { ended, token } = inTransaction(db, () => ({
      ended: lockOthersOut(db, req.user!.id, sessionHashOf(req), req.body?.pushEndpoint),
      // A copy of this device's cookie is another device too
      token: replaceToken(db, sessionHashOf(req), 'everything'),
    }));
    setSessionCookie(res, token, isSecureReq(req));
    res.json({ ok: true, ...ended });
  });

  app.delete('/api/auth/sessions/:id', requireAuth, (req: AuthedRequest, res) => {
    const row = db
      .prepare(`SELECT token_hash FROM sessions WHERE user_id = ? AND ${SESSION_ID} = ?`)
      .get(req.user!.id, String(req.params.id)) as { token_hash: string } | undefined;
    if (!row) {
      res.status(404).json({ error: 'That device is not signed in any more' });
      return;
    }
    endSession(db, req.user!.id, row.token_hash);
    res.json({ ok: true });
  });

  app.post('/api/account/delete', requireAuth, async (req: AuthedRequest, res) => {
    if (!(await confirmPassword(req, res, req.body?.password))) return;
    const { id, handle, role } = req.user!;
    const otherAdmin = db.prepare("SELECT 1 FROM users WHERE role = 'admin' AND id <> ?").get(id);
    if (role === 'admin' && !otherAdmin) {
      res.status(409).json({
        error: 'You are the only admin of this bits, so your account cannot be deleted.',
        code: 'ONLY_ADMIN',
      });
      return;
    }

    const friends = getCircleIds(db, id);
    const uploads = db.prepare('SELECT media_key FROM media_objects WHERE owner_id = ?').all(id) as Array<{
      media_key: string;
    }>;
    const files = [
      ...uploads.map((u) => u.media_key),
      // What others left under this person's posts and prompt answers goes with them
      ...mediaOf(db, 'comments', 'post_id IN (SELECT id FROM posts WHERE author_id = ?)', id),
      ...mediaOf(db, 'prompt_visual_replies', 'response_id IN (SELECT id FROM prompt_responses WHERE author_id = ?)', id),
    ];
    await deleteWithMedia(db, storage, files, () => {
      const knewThem = peopleWhoKnow(db, id);
      db.prepare(
        `DELETE FROM notifications WHERE actor_id = ? OR target_post_id IN (SELECT id FROM posts WHERE author_id = ?)`
      ).run(id, id);
      db.prepare('UPDATE posts SET replying_to_author_id = NULL WHERE replying_to_author_id = ?').run(id);
      db.prepare('DELETE FROM waitlist_signups WHERE joined_user_id = ?').run(id);
      const comments = db.prepare('SELECT id FROM comments WHERE author_id = ?').all(id) as Array<{ id: string }>;
      for (const comment of comments) rememberWhoWasAnswered(db, comment.id, false);
      db.prepare('UPDATE comments SET reply_to_author_id = NULL WHERE reply_to_author_id = ?').run(id);
      retireHandle(db, handle, knewThem);
      db.prepare('DELETE FROM users WHERE id = ?').run(id); // everything else hangs off this row
    });
    for (const friend of friends) {
      const [userA, userB] = orderedPair(id, friend);
      bus.publish('circle.disconnected', { userA, userB });
    }
    clearSessionCookie(res, isSecureReq(req));
    res.setHeader('Clear-Site-Data', '"cache"');
    res.json({ ok: true });
  });
}
