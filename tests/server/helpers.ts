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

export const segment = (marker: number, payload: Buffer | string) => {
  const body = Buffer.from(payload);
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
};
const JFIF = segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1'));
const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);

/** A picture with the structure of a real JPEG. `note` makes two of them differ; `extra` goes before the image data. */
export function jpeg({ width = 512, height = 512, note = 'a', extra = [] as Buffer[] } = {}) {
  const size = Buffer.alloc(15);
  size[0] = 8;
  size.writeUInt16BE(height, 1);
  size.writeUInt16BE(width, 3);
  return Buffer.concat([
    SOI,
    JFIF,
    ...extra,
    segment(0xdb, Buffer.alloc(65, 1)),
    segment(0xc0, size),
    segment(0xc4, Buffer.alloc(20)),
    segment(0xda, Buffer.alloc(10)),
    Buffer.from(`pixels-${note}`),
    Buffer.from([0xff, 0x00, 0xff, 0xd0, 0x12]), // escaped 0xff and a restart marker inside the image data
    EOI,
  ]);
}
