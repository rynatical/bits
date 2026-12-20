import type { Express, RequestHandler } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { AuthedRequest } from './app.ts';
import { areConnected, getCircleIds, orderedPair, parseNotifPrefs } from './db.ts';
import type { WebPushManager } from './push.ts';

/** Friends whose new posts this person does not want to hear about. Only ever shown to that person. */
export function postsOffFor(db: DatabaseSync, userId: string): string[] {
  const rows = db
    .prepare('SELECT friend_id FROM muted_posters WHERE user_id = ? ORDER BY rowid')
    .all(userId) as Array<{ friend_id: string }>;
  return rows.map((r) => r.friend_id);
}

/** Asked right before sending, because all of it may have changed since the post was made. */
function wantsToHear(db: DatabaseSync, userId: string, postId: string, authorId: string): boolean {
  const row = db
    .prepare(
      `SELECT u.notif_prefs_json AS prefs FROM posts p
       JOIN users u ON u.id = ?
       JOIN connections c ON c.user_a = ? AND c.user_b = ?
       WHERE p.id = ?
         AND NOT EXISTS (SELECT 1 FROM muted_posters m WHERE m.user_id = u.id AND m.friend_id = p.author_id)
         -- A newer post replaces this one on the phone anyway
         AND NOT EXISTS (SELECT 1 FROM posts n
           WHERE n.author_id = p.author_id AND n.rowid > p.rowid AND n.replying_to_author_id IS NOT u.id)`
    )
    .get(userId, ...orderedPair(userId, authorId), postId) as { prefs: string } | undefined;
  return Boolean(row && parseNotifPrefs(row.prefs).newPosts);
}

/**
 * Tells the author's friends that there is something new, but not what: it shows on locked phones.
 * Nothing goes into the activity list, because the feed shows new posts already.
 */
export async function announcePost(
  db: DatabaseSync,
  push: WebPushManager,
  post: { id: string; type: string; hasText: boolean; hasVoice: boolean },
  author: { id: string; display_name: string },
  /** Gets "sent a video reply to your bit" instead, or nothing after switching those off */
  repliedTo: string | null
) {
  const what =
    post.type === 'photo'
      ? 'a photo'
      : post.type !== 'discussion'
        ? 'a video'
        : post.hasVoice && !post.hasText
          ? 'a voice message'
          : 'a Talk';
  const friends = getCircleIds(db, author.id).filter((id) => id !== repliedTo);
  for (let i = 0; i < friends.length; i += 4) {
    await Promise.all(
      friends
        .slice(i, i + 4)
        .filter((id) => wantsToHear(db, id, post.id, author.id))
        .map((id) =>
          push.sendToPhones(id, {
            title: 'bits',
            body: `${author.display_name} shared ${what}`,
            tag: `bits-new-${author.id}`, // one per friend: the next one takes its place
            url: `/post/${post.id}`,
          })
        )
    );
  }
}

export function mountNewPostRoutes(
  app: Express,
  { db, requireAuth, limitChanges }: { db: DatabaseSync; requireAuth: RequestHandler; limitChanges: RequestHandler }
) {
  app.put('/api/notifications/prefs/friends/:friendId', requireAuth, limitChanges, (req: AuthedRequest, res) => {
    const me = req.user!.id;
    const friend = String(req.params.friendId);
    if (friend === me || !areConnected(db, me, friend)) {
      res.status(404).json({ error: 'This person is not in your circle' });
      return;
    }
    if (typeof req.body?.posts !== 'boolean') {
      res.status(400).json({ error: 'Say whether new posts should be on or off' });
      return;
    }
    db.prepare(
      req.body.posts
        ? 'DELETE FROM muted_posters WHERE user_id = ? AND friend_id = ?'
        : 'INSERT OR IGNORE INTO muted_posters (user_id, friend_id) VALUES (?, ?)'
    ).run(me, friend);
    res.json({ postsOffFor: postsOffFor(db, me) });
  });
}
