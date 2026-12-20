import type { Express, RequestHandler } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { AuthedRequest } from './app.ts';
import { inTransaction, orderedPair } from './db.ts';
import type { LiveEventBus } from './updates.ts';

interface Context {
  db: DatabaseSync;
  bus: LiveEventBus;
  requireAuth: RequestHandler;
  publicOrigin: (req: AuthedRequest) => string;
}

/** True when these two stopped being friends after the invite was made. It takes a new one to connect again. */
export function inviteIsFromBeforeRemoval(db: DatabaseSync, a: string, b: string, inviteCreatedAt: number): boolean {
  return Boolean(
    db
      .prepare('SELECT 1 FROM connection_removals WHERE user_a = ? AND user_b = ? AND removed_at >= ?')
      .get(...orderedPair(a, b), inviteCreatedAt)
  );
}

/** Whom this claim token still connects with. It is worth as much as the invite it was given out for, and ends with it. */
export function openClaims(db: DatabaseSync, tokenHash: string) {
  return db
    .prepare(
      `SELECT r.inviter_user_id, r.met_context, r.invite_code FROM waitlist_referrals r
       JOIN nfc_invites i ON i.code = r.invite_code AND i.creator_user_id = r.inviter_user_id
       WHERE r.claim_token_hash = ? AND i.expires_at >= ? AND i.uses < i.max_uses`
    )
    .all(tokenHash, Date.now()) as Array<{ inviter_user_id: string; met_context: string; invite_code: string }>;
}

const OPEN_INVITES = `
  SELECT code, label, uses, max_uses, expires_at, created_at,
    (SELECT COUNT(*) FROM waitlist_referrals r
     WHERE r.invite_code = i.code AND r.inviter_user_id = i.creator_user_id AND r.claim_token_hash IS NOT NULL) AS waiting
  FROM nfc_invites i WHERE creator_user_id = ? AND expires_at >= ? AND uses < max_uses`;

/**
 * Ends all invites of this person, and the place of everybody who waits with one. Says how many were
 * still open. Call it in a transaction.
 */
export function cancelAllInvites(db: DatabaseSync, userId: string): { invites: number; waiting: number } {
  const ended = db
    .prepare(`SELECT COUNT(*) AS invites, COALESCE(SUM(waiting), 0) AS waiting FROM (${OPEN_INVITES})`)
    .get(userId, Date.now()) as { invites: number; waiting: number };
  db.prepare('DELETE FROM nfc_invites WHERE creator_user_id = ?').run(userId);
  db.prepare('UPDATE waitlist_referrals SET claim_token_hash = NULL WHERE inviter_user_id = ?').run(userId);
  return ended;
}

export function mountFriendRoutes(app: Express, { db, bus, requireAuth, publicOrigin }: Context) {
  /** Ends a friendship for both. The other person is not told; the two simply stop seeing each other. */
  app.delete('/api/circle/:friendId', requireAuth, (req: AuthedRequest, res) => {
    const me = req.user!.id;
    const friend = String(req.params.friendId);
    const [userA, userB] = orderedPair(me, friend);
    const removed = inTransaction(db, () => {
      const info = db.prepare('DELETE FROM connections WHERE user_a = ? AND user_b = ?').run(userA, userB);
      if (Number(info.changes) === 0) return false;
      db.prepare(
        `INSERT INTO connection_removals (user_a, user_b, removed_at) VALUES (?, ?, ?)
         ON CONFLICT(user_a, user_b) DO UPDATE SET removed_at = excluded.removed_at`
      ).run(userA, userB, Date.now());
      db.prepare(
        'DELETE FROM notifications WHERE (user_id = ? AND actor_id = ?) OR (user_id = ? AND actor_id = ?)'
      ).run(me, friend, friend, me);
      db.prepare('DELETE FROM muted_posters WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)').run(
        me, friend, friend, me
      );
      return true;
    });
    if (!removed) {
      res.status(404).json({ error: 'This person is not in your circle' });
      return;
    }
    bus.publish('circle.disconnected', { userA, userB });
    res.json({ ok: true });
  });

  app.get('/api/nfc/invites', requireAuth, (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const rows = db
      .prepare(`${OPEN_INVITES} ORDER BY created_at DESC, rowid DESC`)
      .all(req.user!.id, Date.now()) as Record<string, unknown>[];
    const origin = publicOrigin(req);
    res.json({
      invites: rows.map((r) => ({
        code: r.code,
        label: r.label,
        url: `${origin}/connect/${r.code}`,
        path: `/connect/${r.code}`,
        uses: r.uses,
        maxUses: r.max_uses,
        /** People who left an email address under this invite and can still sign up with it */
        waiting: r.waiting,
        createdAt: r.created_at,
        expiresAt: r.expires_at,
      })),
    });
  });

  app.delete('/api/nfc/invites', requireAuth, (req: AuthedRequest, res) => {
    const { invites } = inTransaction(db, () => cancelAllInvites(db, req.user!.id));
    res.json({ ok: true, cancelled: invites });
  });

  app.delete('/api/nfc/invites/:code', requireAuth, (req: AuthedRequest, res) => {
    const invite = [String(req.params.code), req.user!.id];
    const cancelled = inTransaction(db, () => {
      const info = db.prepare('DELETE FROM nfc_invites WHERE code = ? AND creator_user_id = ?').run(...invite);
      if (Number(info.changes) === 0) return false;
      db.prepare(
        'UPDATE waitlist_referrals SET claim_token_hash = NULL WHERE invite_code = ? AND inviter_user_id = ?'
      ).run(...invite);
      return true;
    });
    if (!cancelled) {
      res.status(404).json({ error: 'That invite is not open any more' });
      return;
    }
    res.json({ ok: true });
  });
}
