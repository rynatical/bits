import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VIDEOS } from '../phoneLabels.ts';
import { World } from './world.ts';

describe('uploading a video, past the app', () => {
  let w: World;
  beforeAll(async () => void (w = await World.create()));
  afterAll(() => w.close());

  it.each(VIDEOS)('goes by the field that names the camera: %s', async (_from, bytes, isAllowed) => {
    const res = await w
      .call(isAllowed ? w.ana : w.cleo, 'post', '/api/media/upload') // two people: each may only send so many
      .send({ kind: 'video', mimeType: 'video/mp4', dataBase64: Buffer.from(bytes).toString('base64') });
    expect(res.status).toBe(isAllowed ? 201 : 400);
    if (isAllowed) expect(res.body.authSource).toBe('phone-camera');
    else expect(res.body.error).toMatch(/phone camera or from bits/);
  });

  it('copes with a damaged index', async () => {
    const pixel = VIDEOS.find(([from]) => from === 'a Pixel')![1];
    for (const length of [4030, 4050, 4250, pixel.length - 8]) {
      const dataBase64 = Buffer.from(pixel.subarray(0, length)).toString('base64');
      await w.call(w.ben, 'post', '/api/media/upload').send({ kind: 'video', mimeType: 'video/mp4', dataBase64 }).expect((res) => {
        expect([201, 400]).toContain(res.status);
      });
    }
  });
});
