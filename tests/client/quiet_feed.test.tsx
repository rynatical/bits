// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/App.tsx';
import type { InlineCameraViewfinder } from '../../src/components/InlineCameraViewfinder.tsx';
import { clearDrafts } from '../../src/utils/drafts.ts';
import { setSoundChoice } from '../../src/utils/videoStage.ts';
import { installServer, post, server, wait } from './appServer.ts';
import { installFakePlayback } from './fakeMedia.ts';
import { FakeAudioContext } from './fakeStudio.ts';

vi.mock('../../src/components/InlineCameraViewfinder.tsx', () => ({
  canUseInlineCamera: () => true,
  InlineCameraViewfinder: ({ onCapture }: React.ComponentProps<typeof InlineCameraViewfinder>) => (
    <button
      onClick={() =>
        onCapture({ kind: 'video', mediaUrl: 'data:image/jpeg;base64,/9j/real', videoUrl: 'blob:http://localhost/clip', durationSec: 3 })
      }
    >
      take video
    </button>
  ),
}));

let playback: ReturnType<typeof installFakePlayback>;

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
  installServer();
  vi.stubGlobal('AudioContext', FakeAudioContext); // the studio plays its sounds through one
  playback = installFakePlayback();
  setSoundChoice(true);
  server.posts = [post('p9', { type: 'video', authorId: 'kim', mediaUrl: '/media/sea.jpg', videoUrl: '/media/sea.mp4', durationSec: 8 }), ...server.posts];
  const answer = { id: 'a1', authorId: 'kim', mediaType: 'photo', mediaUrl: '/media/a1.jpg', createdAt: Date.now() };
  server.prompt = {
    id: 'q1', question: 'What is in front of you?', windowMinutes: 10, secondsRemaining: 0,
    locked: false, answeredBy: ['kim'], responses: [answer],
  };
  render(<App />);
  await wait(3000);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  playback.restore();
  vi.unstubAllGlobals();
});

const tap = async (name: string | RegExp) => {
  fireEvent.click(screen.getAllByRole('button', { name }).at(-1)!);
  await wait(500);
};
const feedPlays = () => [...playback.playing].some((el) => el.getAttribute('src') === '/media/sea.mp4');

describe('the video in the feed', () => {
  it.each<[string, () => Promise<void>, () => Promise<void>]>([
    ['writing a post', () => tap('Share a new Bit'), () => tap('Cancel')],
    ['the Daily Prompt', () => tap('Open Daily Prompt'), () => tap(/Close/)],
    ['the comments', () => tap(/^(\d+ )?Comments?$/), () => tap(/Close/)],
  ])('is still and silent under %s, and goes on afterwards', async (_what, open, close) => {
    expect(feedPlays()).toBe(true);
    await open();
    expect(feedPlays()).toBe(false);
    expect(playback.audible()).toEqual([]);
    await close();
    expect(feedPlays()).toBe(true);
  });

  it('is still and silent under the camera, a recording and the studio', async () => {
    await tap('Share a new Bit');
    await tap('Video');
    expect(feedPlays()).toBe(false);
    await tap('take video');
    expect(feedPlays()).toBe(false);
    await tap('Edit in Video Studio');
    expect(screen.getByRole('button', { name: 'Publish' })).toBeInTheDocument();
    expect(feedPlays()).toBe(false);
  });
});
