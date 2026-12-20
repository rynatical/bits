// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { uploadLocalMediaIfNeeded } from '../../src/utils/uploadMedia.ts';

afterEach(() => vi.unstubAllGlobals());

/** Answers the blob: read and the upload, and returns the upload bodies. */
function stubUpload(recorded: Blob) {
  const bodies: Array<Record<string, unknown>> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('blob:')) return { blob: async () => recorded };
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ mediaKey: 'k1.m4a', mediaUrl: '/media/k1.m4a' }), {
        status: 200,
        headers: { 'x-bits-app': '1' },
      });
    })
  );
  return bodies;
}

describe('uploadLocalMediaIfNeeded', () => {
  it.each([
    ['audio', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4'],
    ['audio', 'audio/webm;codecs=opus', 'audio/webm'],
    ['video', 'video/webm;codecs=vp8,opus', 'video/webm'],
  ] as const)('sends a recorded %s as %s under the type the server knows', async (kind, recordedType, sentType) => {
    const bodies = stubUpload(new Blob(['sound'], { type: recordedType }));

    const up = await uploadLocalMediaIfNeeded('blob:http://localhost/rec', kind);

    expect(up).toEqual({ mediaKey: 'k1.m4a', mediaUrl: '/media/k1.m4a' });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ kind, mimeType: sentType, dataBase64: btoa('sound') });
  });
});
