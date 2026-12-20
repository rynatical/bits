// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitsApi } from '../../src/api/client.ts';
import { App } from '../../src/App.tsx';
import { clearDrafts } from '../../src/utils/drafts.ts';
import { installServer, server, wait } from './appServer.ts';
import { installFakeMicrophone } from './fakeMedia.ts';

let mic: ReturnType<typeof installFakeMicrophone>;
let upload: ReturnType<typeof vi.spyOn>;

beforeAll(() => {
  vi.useFakeTimers();
  MotionGlobalConfig.skipAnimations = true;
});
afterAll(() => {
  vi.useRealTimers();
  MotionGlobalConfig.skipAnimations = false;
});
beforeEach(async () => {
  window.localStorage.clear();
  clearDrafts();
  mic = installFakeMicrophone();
  installServer();
  const app = globalThis.fetch;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
    String(url).startsWith('blob:') ? ({ blob: async () => new Blob(['my voice'], { type: 'audio/mp4;codecs=mp4a.40.2' }) }) : app(url, init)
  );
  URL.createObjectURL = vi.fn(() => 'blob:http://localhost/voice');
  URL.revokeObjectURL = vi.fn();
  upload = vi.spyOn(bitsApi, 'uploadMedia').mockImplementation(
    async (media) => ({ mediaKey: `key-${media.kind}`, mediaUrl: `/media/${media.kind}` }) as never
  );
  render(<App />);
  await wait(3000);
});
afterEach(() => {
  cleanup();
  mic.restore();
  vi.restoreAllMocks();
});

const tap = async (name: string | RegExp) => {
  fireEvent.click(screen.getAllByRole('button', { name }).at(-1)!);
  await wait(400);
};
/** FileReader reads the recording in real time, which the test's own clock knows nothing about. */
const until = (path: string) =>
  vi.waitFor(async () => {
    await wait(50);
    expect(server.sent[path]).toBeDefined();
  });
const myVoice = { kind: 'audio', mimeType: 'audio/mp4', dataBase64: btoa('my voice') };

describe('the promise of a caption under a voice post', () => {
  it.each([true, false])('is only made where the server can write one (it can: %s)', async (writesCaptions) => {
    cleanup();
    server.instead['/healthz'] = { status: 200, body: { version: '1', firstAccount: false, writesCaptions } };
    render(<App />);
    await wait(3000);
    await tap('Share a new Bit');
    await tap(/Record Voice Memo/);
    mic.advance(4000);
    await tap(/Tap to stop/);
    expect(screen.getByRole('button', { name: 'Remove voice memo' })).toBeInTheDocument();
    expect(screen.queryAllByText('A caption is added after you post.')).toHaveLength(writesCaptions ? 1 : 0);
  });
});

describe('the sound itself goes to the server', () => {
  it('with a voice post', async () => {
    await tap('Share a new Bit');
    await tap(/Record Voice Memo/);
    mic.advance(4000);
    await tap(/Tap to stop/);
    await tap('Post');
    await until('/api/posts');

    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0][0]).toMatchObject(myVoice);
    expect(server.sent['/api/posts']).toMatchObject({
      type: 'discussion',
      voiceMemo: { audioKey: 'key-audio', durationSec: 4 },
    });
  });

  it('with a voice comment', async () => {
    fireEvent.click(screen.getAllByRole('button', { name: /comment/i })[0]);
    await wait(400);
    await tap('Record voice comment');
    mic.advance(3000);
    await tap('Stop voice comment'); // sent at once
    await until('/api/posts/p3/comments');

    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0][0]).toMatchObject(myVoice);
    expect(server.sent['/api/posts/p3/comments']).toMatchObject({
      type: 'audio',
      audioKey: 'key-audio',
      audioDurationSec: 3,
    });
  });
});
