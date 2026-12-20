// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/App.tsx';
import { FeedPost } from '../../src/types.ts';

const person = (id: string, name: string) => ({
  id,
  handle: id,
  displayName: name,
  firstName: name,
  initials: name.slice(0, 2).toUpperCase(),
  bio: '',
  avatarGradient: '#333',
  role: 'member',
});
const post = (id: string, over: Partial<FeedPost>): FeedPost => ({
  id,
  authorId: 'kim',
  type: 'photo',
  timestamp: 'now',
  createdAt: 1000,
  commentCount: 0,
  replies: [],
  ...over,
});

const PHOTO = post('photo', { mediaUrl: '/media/photo.jpg', caption: 'Lighthouse at dusk', commentCount: 1 });
const CLIP = post('clip', { type: 'video', mediaUrl: '/media/clip.jpg', videoUrl: '/media/clip.mp4', caption: 'Waves' });
const THOUGHT = post('thought', { type: 'discussion', text: 'Who is in for Friday?' });
const MEMO = post('memo', {
  type: 'discussion',
  voiceMemo: { audioUrl: '/media/memo.m4a', durationSec: 5, bars: [20, 40, 60, 40] },
});
const MINE = post('mine', { authorId: 'sam', type: 'video', mediaUrl: '/media/mine.jpg', videoUrl: '/media/mine.mp4', caption: 'My street' });
const REPLY = post('reply', {
  type: 'video-reply',
  mediaUrl: '/media/reply.jpg',
  videoUrl: '/media/reply.mp4',
  caption: 'Same here',
  replyingTo: { postId: 'mine', authorId: 'sam', authorName: 'Your', snippet: 'My street', originalInCircle: true } as never,
});

let feed: FeedPost[];
let all: FeedPost[];
let comments: Record<string, unknown[]>;
let offline: boolean;

function answer(url: string, method: string, body?: string): unknown {
  const { pathname: path, searchParams } = new URL(url, 'http://x');
  const postId = path.match(/^\/api\/posts\/([^/]+)/)?.[1];
  const author = searchParams.get('author');
  if (path === '/api/auth/me') return { user: person('sam', 'Sam') };
  if (path === '/healthz') return { version: '1', firstAccount: false };
  if (path === '/api/circle') return { friends: [{ ...person('kim', 'Kim'), metViaNfcDate: 'May 1', mutualFriendIds: [] }] };
  if (path === '/api/feed' && author) {
    const theirs = all.filter((p) => p.authorId === author);
    const talk = theirs.filter((p) => p.type === 'discussion').length;
    return { posts: theirs, nextCursor: null, hasMore: false, counts: { bits: theirs.length - talk, talk } };
  }
  if (path === '/api/feed') return { posts: feed, nextCursor: null, hasMore: false };
  if (path === '/api/prompt/today') return { prompt: null };
  if (path.endsWith('/prefs')) return { prefs: {} };
  if (path === '/api/live') return { bootId: 'b', version: '1', seq: 0, reset: false, events: [] };
  if (postId && path.endsWith('/comments')) {
    if (method === 'GET') return { comments: comments[postId] ?? [] };
    const added = { id: `new${Date.now()}`, authorId: 'sam', timestamp: 'now', ...JSON.parse(body!) };
    comments[postId] = [...(comments[postId] ?? []), added];
    return { comment: added };
  }
  const found = all.find((p) => p.id === postId);
  return found ? { post: found } : undefined;
}

const wait = (ms = 400) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const tap = async (el: HTMLElement) => {
  fireEvent.click(el);
  await wait();
};
const button = (name: string | RegExp, inside: HTMLElement = document.body) =>
  within(inside).getAllByRole('button', { name }).at(-1)!;
/** The screens pushed over the tabs, lowest first. */
const pushed = () => screen.queryAllByTestId('pushed-screen');
const top = () => pushed().at(-1)!;
const back = () => tap(button('Back', top()));
const openKim = async () => {
  await tap(button('Circle'));
  await tap(button(/Kim/));
  expect(pushed()).toHaveLength(1);
};

const playing = new Set<HTMLMediaElement>();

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
  feed = [REPLY, MINE];
  all = [REPLY, MINE, PHOTO, CLIP, THOUGHT, MEMO];
  comments = { photo: [{ id: 'c1', authorId: 'kim', type: 'text', text: 'Taken from the pier', timestamp: 'now' }] };
  offline = false;
  playing.clear();
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollTo = vi.fn() as never;
  Object.defineProperty(HTMLMediaElement.prototype, 'paused', {
    configurable: true,
    get(this: HTMLMediaElement) {
      return !playing.has(this);
    },
  });
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    playing.add(this);
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    playing.delete(this);
  });
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    if (offline) throw new TypeError('Failed to fetch');
    const body = answer(String(input), init?.method ?? 'GET', init?.body as string);
    return new Response(JSON.stringify(body ?? { error: 'Post not found' }), {
      status: body ? 200 : 404,
      headers: { 'x-bits-app': '1' },
    });
  });
  render(<App />);
  await wait(3000);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (HTMLMediaElement.prototype as { paused?: boolean }).paused;
});

const playingFiles = () => [...playing].map((el) => el.getAttribute('src'));

describe('tapping a picture in a profile', () => {
  it('opens the real post, with its author, caption and comments', async () => {
    await openKim();
    await tap(button(/Lighthouse at dusk/, top()));

    expect(pushed()).toHaveLength(2);
    expect(within(top()).getByText('Lighthouse at dusk')).toBeInTheDocument();
    expect(button('Kim', top())).toBeInTheDocument();
    expect(button('Video Reply', top())).toBeInTheDocument();
    expect(within(top()).queryByText('Original Bit')).toBeNull();

    await tap(button('1 comment', top()));
    expect(screen.getByText('Taken from the pier')).toBeInTheDocument();
  });

  it('goes back to the same place in the profile', async () => {
    await openKim();
    const profile = top();
    const list = profile.querySelector('.overflow-y-auto') as HTMLElement;
    list.scrollTop = 640;
    await tap(button(/Lighthouse at dusk/, profile));
    await back();

    expect(pushed()).toEqual([profile]);
    expect(list.isConnected).toBe(true);
    expect(list.scrollTop).toBe(640);
  });

  it('does the same in your own profile, where the posts are your own', async () => {
    await tap(button('Profile'));
    await tap(button(/My street/));
    expect(pushed()).toHaveLength(1);
    expect(button('Save', top())).toBeInTheDocument();
    await back();
    expect(pushed()).toHaveLength(0);
    expect(screen.getByText('Your Profile')).toBeInTheDocument();
  });

  it('opens one post on a double tap', async () => {
    await openKim();
    const tile = button(/Lighthouse at dusk/, top());
    fireEvent.click(tile);
    fireEvent.click(tile);
    await wait();
    expect(pushed()).toHaveLength(2);
  });

  it('goes back one step on a double tap on Back', async () => {
    await openKim();
    await tap(button(/Lighthouse at dusk/, top()));
    const backButton = button('Back', top());
    fireEvent.click(backButton);
    fireEvent.click(backButton);
    await wait();
    expect(pushed()).toHaveLength(1);
  });

  it('plays only the opened post, not the feed or the profile under it', async () => {
    expect(playingFiles()).toEqual(['/media/reply.mp4']);
    await openKim();
    expect(playingFiles()).toEqual([]);
    await tap(button(/Waves/, top()));
    expect(playingFiles()).toEqual(['/media/clip.mp4']);
    await back();
    expect(playingFiles()).toEqual([]);
  });

  it('gives an opened video the same shape rule and sound button as the feed', async () => {
    await openKim();
    await tap(button(/Waves/, top()));
    const el = top().querySelector<HTMLVideoElement>('video[src="/media/clip.mp4"]')!;
    Object.defineProperty(el, 'videoWidth', { value: 1280, configurable: true });
    Object.defineProperty(el, 'videoHeight', { value: 960, configurable: true });
    fireEvent(el, new Event('loadedmetadata'));
    expect(el.closest('[data-fit]')?.getAttribute('data-fit')).toBe('full-width');

    expect(el.muted).toBe(true);
    await tap(button('Turn sound on', top()));
    expect(el.muted).toBe(false);
  });

  it('is silent as soon as it starts sliding away', async () => {
    await openKim();
    await tap(button(/Waves/, top()));
    MotionGlobalConfig.skipAnimations = false;
    try {
      fireEvent.click(button('Back', top()));
      expect(pushed()).toHaveLength(2);
      expect(playingFiles()).toEqual([]);
    } finally {
      MotionGlobalConfig.skipAnimations = true;
    }
  });

  it('returns to the profile when you tap the round picture of the person you came from', async () => {
    await openKim();
    const profile = top();
    await tap(button(/Lighthouse at dusk/, profile));
    await tap(button('View Kim', top()));
    expect(pushed()).toEqual([profile]);
  });

  it('says so and returns when the post was deleted in the meantime', async () => {
    await openKim();
    all = all.filter((p) => p.id !== 'photo');
    await tap(button(/Lighthouse at dusk/, top()));
    expect(screen.getByText('This post was deleted')).toBeInTheDocument();
    expect(pushed()).toHaveLength(1);
    expect(within(top()).queryByText('Lighthouse at dusk')).toBeNull();
  });

  it('still shows what is already on the phone without a connection', async () => {
    await openKim();
    offline = true;
    await tap(button(/Lighthouse at dusk/, top()));
    expect(pushed()).toHaveLength(2);
    expect(within(top()).getByText('Lighthouse at dusk')).toBeInTheDocument();
  });
});

describe('voice and text posts in a profile', () => {
  it('open too, and the profile knows about a comment made there', async () => {
    await openKim();
    await tap(button(/^Talk/, top()));
    const profile = top();
    expect(within(profile).getAllByText('0 replies in circle')).toHaveLength(2);
    await tap(button(/Open: Who is in for Friday/, profile));
    expect(pushed()).toHaveLength(2);

    await tap(button(/comment/i, top()));
    const field = screen.getByPlaceholderText(/Add a comment/i);
    fireEvent.change(field, { target: { value: 'Me!' } });
    await tap(button('Post comment'));
    expect(screen.getByText('Me!')).toBeInTheDocument();
    await tap(button('Close comments'));
    await back();
    expect(within(profile).getByText('1 reply in circle')).toBeInTheDocument();
  });

  it('play a voice message in the list without opening it', async () => {
    await openKim();
    await tap(button(/^Talk/, top()));
    await tap(button(/^Play/, top()));
    expect(pushed()).toHaveLength(1);
    expect(playing.size).toBe(1);
    await tap(button('Open: Who is in for Friday?', top()));
    expect(pushed()).toHaveLength(2);
    expect(playing.size).toBe(0);
    await back();
    await tap(button('Open: Voice memo', top()));
    expect(pushed()).toHaveLength(2);
  });
});

describe('the original behind a video reply', () => {
  it('opens on top, and Back goes one step at a time', async () => {
    await openKim();
    await tap(button(/Same here/, top()));
    const reply = top();
    await tap(button(/View original/, reply));
    expect(pushed()).toHaveLength(3);
    expect(within(top()).getByText('Original Bit')).toBeInTheDocument();
    expect(within(top()).getByText('My street')).toBeInTheDocument();
    await back();
    expect(top()).toBe(reply);
    await back();
    expect(pushed()).toHaveLength(1);
  });

  it('is not called private when only the connection failed', async () => {
    feed = [REPLY];
    cleanup();
    render(<App />);
    await wait(3000);
    offline = true;
    await tap(button(/View original/));
    expect(screen.getByText(/Could not open/)).toBeInTheDocument();
    expect(screen.queryByText(/private/)).toBeNull();
  });
});
