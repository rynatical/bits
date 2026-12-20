// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitsApi, BitsApiError } from '../../src/api/client.ts';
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
const kim = { ...me, id: 'kim', handle: 'kim', displayName: 'Kim', firstName: 'Kim', initials: 'KI' };
let sent: { path: string; body: Record<string, unknown> }[];
let posts: Record<string, unknown>[];

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});
afterAll(() => {
  MotionGlobalConfig.skipAnimations = false;
});

beforeEach(() => {
  window.localStorage.clear();
  sent = [];
  posts = [];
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
  vi.spyOn(bitsApi, 'uploadMedia').mockImplementation(async (media) => ({
    mediaKey: media.kind === 'video' ? 'v.mp4' : 'p.jpg',
    mediaUrl: '/media/x',
    sizeBytes: 1,
  }));
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const path = String(input).split('?')[0];
    if (path.startsWith('blob:')) return new Response(new Blob(['finished'], { type: 'video/mp4' }));
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (body) sent.push({ path, body });
    const answers: Record<string, unknown> = {
      '/api/auth/me': { user: me },
      '/healthz': { version: '1', firstAccount: false },
      '/api/circle': { friends: [kim] },
      '/api/feed': { posts, nextCursor: null, hasMore: false },
      '/api/prompt/today': { prompt: null },
      '/api/live': { bootId: 'b', version: '1', seq: 0, reset: false, events: [] },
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
  return chooseClipAndEdit(container);
}
/** The same, as a reply to somebody's post via its Comments sheet. */
async function openStudioFromReply(authorId = 'kim') {
  posts = [{ id: 'p7', authorId, type: 'discussion', text: 'Hello', createdAt: 1, timestamp: 'now', commentCount: 0 }];
  const { container } = render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: /comment/i }));
  fireEvent.click(await screen.findByRole('button', { name: 'Video Reply' }));
  return chooseClipAndEdit(container);
}
async function chooseClipAndEdit(container: HTMLElement) {
  await waitFor(() => expect(container.querySelector('input[type="file"][accept^="video"]')).not.toBeNull());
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
    expect(studio).toMatchObject({ videoUrl: CLIP, initialCaption: 'Evening', isReply: false, file: expect.any(File) });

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

  const finished = { videoUrl: 'blob:http://localhost/finished', posterUrl: 'data:image/jpeg;base64,/9j/x', durationSec: 8, caption: 'Evening' };

  it('never uploads or posts the same video twice when sending has to be tried again', async () => {
    const container = await openStudioFromCompose();
    vi.spyOn(bitsApi, 'createPost').mockRejectedValueOnce(new Error('The answer got lost'));
    let posted: boolean | undefined;
    await act(async () => void (posted = await studio.onPublish(finished)));
    expect(posted).toBe(false);
    expect(studio.sendStatus).toMatchObject({ kind: 'failed' });
    // The sheet under the studio stays quiet about it.
    expect(container.querySelector('[inert] [role="alert"]')).toBeNull();
    await act(async () => void (posted = await studio.onPublish(finished)));
    expect(posted).toBe(true);
    expect(bitsApi.uploadMedia).toHaveBeenCalledTimes(2); // the video and its first picture
    const ids = vi.mocked(bitsApi.createPost).mock.calls.map(([post]) => post.clientId);
    expect(ids[0]).toMatch(/\w/);
    expect(ids[1]).toBe(ids[0]);
  });

  it('posts the finished video without edits, and closes both', async () => {
    await openStudioFromCompose();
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
      clientId: expect.any(String),
    });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Studio' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Edit in Video Studio' })).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(CLIP);
  });

  it('posts a video reply as a reply to that post', async () => {
    await openStudioFromReply();
    expect(studio.isReply).toBe(true);
    let posted: boolean | undefined;
    await act(async () => void (posted = await studio.onPublish(finished)));
    expect(posted).toBe(true);
    expect(sent.find((s) => s.path === '/api/posts')?.body).toMatchObject({ type: 'video-reply', replyingToPostId: 'p7' });
  });

  it('asks for a reply to your own bit in words that make sense', async () => {
    posts = [{ id: 'p7', authorId: 'sam', type: 'discussion', text: 'Hello', createdAt: 1, timestamp: 'now', commentCount: 0 }];
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: /comment/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Video Reply' }));
    expect(await screen.findByText('Video reply to yourself')).toBeInTheDocument();
  });

  // It was deleted, or its author took the person out of their circle. They are not told which.
  it.each([
    [403, 'Cannot video-reply to a post outside your circle'],
    [404, 'Post not found'],
  ])('says that the post is gone when there is nothing left to reply to (%s)', async (status, error) => {
    await openStudioFromReply();
    vi.spyOn(bitsApi, 'createPost').mockRejectedValue(new BitsApiError(error, status));
    await act(async () => void (await studio.onPublish(finished)));
    expect(studio.sendStatus).toEqual({ kind: 'failed', message: 'This post is gone.', final: true });
  });

  it('does not call a post gone that answers nothing', async () => {
    await openStudioFromCompose();
    vi.spyOn(bitsApi, 'createPost').mockRejectedValue(new BitsApiError('Cross-site request blocked', 403));
    await act(async () => void (await studio.onPublish(finished)));
    expect(studio.sendStatus).toMatchObject({ message: 'Cross-site request blocked' });
  });

  it('stops sending when asked to, and sends the same post when tried again', async () => {
    await openStudioFromCompose();
    const answer = globalThis.fetch;
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
      if (String(input) !== '/api/posts') return answer(input, init);
      bodies.push(JSON.parse(String(init!.body)));
      if (bodies.length > 1) return answer(input, init);
      return new Promise((_, fail) => init!.signal!.addEventListener('abort', () => fail(init!.signal!.reason)));
    });
    let posted: boolean | undefined;
    act(() => void studio.onPublish(finished).then((done) => (posted = done)));
    await waitFor(() => expect(bodies).toHaveLength(1));
    await act(async () => studio.onStopSending!());
    expect(posted).toBe(false);
    expect(studio.sendStatus).toMatchObject({ kind: 'failed', final: false });

    await act(async () => void (posted = await studio.onPublish(finished)));
    expect(posted).toBe(true);
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bitsApi.uploadMedia).toHaveBeenCalledTimes(2);
  });
});
