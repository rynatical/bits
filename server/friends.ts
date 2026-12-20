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
      .prepare(
        `SELECT code, label, uses, max_uses, expires_at, created_at FROM nfc_invites
         WHERE creator_user_id = ? AND expires_at >= ? AND uses < max_uses ORDER BY created_at DESC, rowid DESC`
      )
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
        createdAt: r.created_at,
        expiresAt: r.expires_at,
      })),
    });
  });

  app.delete('/api/nfc/invites', requireAuth, (req: AuthedRequest, res) => {
    const info = db.prepare('DELETE FROM nfc_invites WHERE creator_user_id = ?').run(req.user!.id);
    res.json({ ok: true, cancelled: Number(info.changes) });
  });

  app.delete('/api/nfc/invites/:code', requireAuth, (req: AuthedRequest, res) => {
    const info = db
      .prepare('DELETE FROM nfc_invites WHERE code = ? AND creator_user_id = ?')
      .run(String(req.params.code), req.user!.id);
    if (Number(info.changes) === 0) {
      res.status(404).json({ error: 'That invite is not open any more' });
      return;
    }
    res.json({ ok: true });
  });
}
