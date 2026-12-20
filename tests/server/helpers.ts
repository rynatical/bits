import crypto from 'node:crypto';
import request from 'supertest';
import type { BitsServerInstance } from '../../server/app.ts';

/** Signup needs an invite. Registers through one, then removes the connection it made. */
export async function registerUnconnected(
  srv: BitsServerInstance,
  body: { handle: string; displayName: string; password: string }
) {
  const host = srv.db.prepare('SELECT id FROM users ORDER BY created_at LIMIT 1').get() as { id: string };
  const inviteCode = crypto.randomBytes(6).toString('base64url');
  srv.db
    .prepare('INSERT INTO nfc_invites (code, creator_user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(inviteCode, host.id, Date.now() + 60_000, Date.now());
  const res = await request(srv.app).post('/api/auth/register').send({ ...body, inviteCode }).expect(201);
  srv.db.prepare('DELETE FROM connections WHERE user_a = ? OR user_b = ?').run(res.body.user.id, res.body.user.id);
  srv.db.prepare('DELETE FROM notifications WHERE actor_id = ?').run(res.body.user.id);
  return res;
}

/** Uploads a minimal MP4 audio file, as the in-app voice recorder does, and returns its media key. */
export async function uploadVoice(srv: BitsServerInstance, cookies: string[]): Promise<string> {
  const mp4 = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from('ftypM4A 00000000', 'ascii')]);
  const res = await request(srv.app)
    .post('/api/media/upload')
    .set('Cookie', cookies)
    .send({ kind: 'audio', mimeType: 'audio/mp4', dataBase64: mp4.toString('base64') })
    .expect(201);
  return res.body.mediaKey;
}
