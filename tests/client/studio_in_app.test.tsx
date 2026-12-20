// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/App.tsx';
import type { VideoStudioPageProps } from '../../src/components/VideoStudioPage.tsx';
import * as mediaAuth from '../../src/utils/mediaAuth.ts';

// The way into the studio and back out, in the whole app. The studio itself is stood in for.
let studio: VideoStudioPageProps;
vi.mock('../../src/components/VideoStudioPage.tsx', () => ({
  VideoStudioPage: (props: VideoStudioPageProps) => {
    studio = props;
    return <div role="region" aria-label="Studio" />;
  },
}));

const playing = new Set<HTMLMediaElement>();
const CLIP = 'blob:http://localhost/my-clip';
const me = { id: 'sam', handle: 'sam', displayName: 'Sam', firstName: 'Sam', initials: 'SA', bio: '', avatarGradient: '#333', role: 'member' };
let sent: { path: string; body: Record<string, unknown> }[];

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});
afterAll(() => {
  MotionGlobalConfig.skipAnimations = false;
});

beforeEach(() => {
  window.localStorage.clear();
  sent = [];
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollTo = vi.fn() as never;
  playing.clear();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    playing.add(this);
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    playing.delete(this);
  });
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  URL.createObjectURL = vi.fn(() => CLIP);
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(mediaAuth, 'verifyMediaAuthenticity').mockResolvedValue({ ok: true, source: 'bits-camera' });
  vi.spyOn(mediaAuth, 'readCapturedVideo').mockResolvedValue({ posterUrl: 'data:image/jpeg;base64,/9j/clip', durationSec: 12 });
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const path = String(input).split('?')[0];
    if (path.startsWith('blob:')) return new Response(new Blob(['finished'], { type: 'video/mp4' }));
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (body) sent.push({ path, body });
    const answers: Record<string, unknown> = {
      '/api/auth/me': { user: me },
      '/healthz': { version: '1', firstAccount: false },
      '/api/circle': { friends: [] },
      '/api/feed': { posts: [], nextCursor: null, hasMore: false },
      '/api/prompt/today': { prompt: null },
      '/api/live': { bootId: 'b', version: '1', seq: 0, reset: false, events: [] },
      '/api/media/upload': { mediaKey: body?.kind === 'video' ? 'v.mp4' : 'p.jpg', mediaUrl: '/media/x' },
      '/api/posts': { post: { id: 'p1', authorId: 'sam', type: 'video', createdAt: 1, timestamp: 'now', commentCount: 0 } },
    };
    return new Response(JSON.stringify(answers[path] ?? { prefs: {} }), { status: 200, headers: { 'x-bits-app': '1' } });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openStudioFromCompose() {
  const { container } = render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'Share a new Bit' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Video' }));
  const input = container.querySelector('input[type="file"][accept^="video"]:not([capture])') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File(['clip'], 'me.mp4', { type: 'video/mp4' })] } });
  fireEvent.change(await screen.findByPlaceholderText(/caption/i), { target: { value: 'Evening' } });
  fireEvent.click(await screen.findByRole('button', { name: /Video Studio/ }));
  await screen.findByRole('region', { name: 'Studio' });
  return container;
}

describe('the studio in the app', () => {
  it('gives the clip and caption back when the person goes back', async () => {
    const container = await openStudioFromCompose();
    expect(studio).toMatchObject({ videoUrl: CLIP, initialCaption: 'Evening', file: expect.any(File) });

    act(() => studio.onBack());

    await waitFor(() => expect(screen.queryByRole('region', { name: 'Studio' })).toBeNull());
    expect(container.querySelector(`video[src="${CLIP}"]`)).not.toBeNull();
    expect(screen.getByDisplayValue('Evening')).toBeInTheDocument();
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith(CLIP);
  });

  it('does not keep the clip playing underneath the studio', async () => {
    const container = await openStudioFromCompose();
    expect(playing.size).toBe(0);
    // Nor can its buttons be reached there, by a screen reader for one.
    expect(container.querySelector('[inert]')).toContainElement(screen.getByRole('button', { name: 'Cancel' }));
    act(() => studio.onBack());
    await waitFor(() => expect(playing.size).toBe(1));
    expect(container.querySelector('[inert]')).toBeNull();
  });

  it('posts the finished video without edits, and closes both', async () => {
    await openStudioFromCompose();
    const finished = { videoUrl: 'blob:http://localhost/finished', posterUrl: 'data:image/jpeg;base64,/9j/x', durationSec: 8, caption: 'Evening' };
    let posted: boolean | undefined;
    await act(async () => {
      posted = await studio.onPublish(finished);
    });
    expect(posted).toBe(true);
    expect(sent.find((s) => s.path === '/api/posts')?.body).toEqual({
      type: 'video',
      mediaKey: 'p.jpg',
      videoKey: 'v.mp4',
      durationSec: 8,
      caption: 'Evening',
    });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Studio' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Edit in Video Studio' })).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(CLIP);
  });
});
