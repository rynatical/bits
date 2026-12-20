// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/App.tsx';
import { FeedPost } from '../../src/types.ts';

/** A small stand-in for the server: the app talks to it through fetch, as it does for real. */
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
const talk = (id: string, text: string, over: Partial<FeedPost> = {}): FeedPost => ({
  id,
  authorId: 'kim',
  type: 'discussion',
  text,
  timestamp: 'now',
  createdAt: Number(id.slice(1)),
  commentCount: 0,
  replies: [],
  ...over,
});

let posts: FeedPost[];
let comments: Record<string, unknown[]>;
let events: { seq: number; type: string; at: number; payload?: Record<string, unknown> }[];
let calls: string[];

function answer(url: string, method: string): unknown {
  const path = url.split('?')[0];
  const postId = path.match(/^\/api\/posts\/([^/]+)/)?.[1];
  if (path === '/api/auth/me') return { user: person('sam', 'Sam') };
  if (path === '/healthz') return { version: '1', firstAccount: false };
  if (path === '/api/circle') return { friends: [{ ...person('kim', 'Kim'), metViaNfcDate: 'May 1', mutualFriendIds: [] }] };
  if (path === '/api/feed') return { posts, nextCursor: null, hasMore: false };
  if (path === '/api/prompt/today') return { prompt: null };
  if (path === '/api/notifications/prefs' || path.endsWith('/prefs')) return { prefs: {} };
  if (path === '/api/live') return { bootId: 'b', version: '1', seq: events.length, reset: false, events: events.slice(seen(url)) };
  if (postId && path.endsWith('/comments') && method === 'GET') return { comments: comments[postId] ?? [] };
  const post = posts.find((p) => p.id === postId);
  return post ? { post } : undefined;
}
const seen = (url: string) => Number(new URL(url, 'http://x').searchParams.get('since')?.split(':')[1] ?? events.length);

const happens = (type: string, payload: Record<string, unknown>) =>
  events.push({ seq: events.length + 1, type, at: 0, payload });
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeAll(() => {
  vi.useFakeTimers();
  MotionGlobalConfig.skipAnimations = true; // sheets slide out by a share of their height, and there is none here
});
afterAll(() => {
  vi.useRealTimers();
  MotionGlobalConfig.skipAnimations = false;
});

beforeEach(async () => {
  window.localStorage.clear();
  posts = [talk('p3', 'Newest thought'), talk('p2', 'Second thought'), talk('p1', 'First thought')];
  comments = {};
  events = [];
  calls = [];
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollTo = vi.fn() as never;
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    calls.push(String(input));
    const body = answer(String(input), init?.method ?? 'GET');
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
  vi.unstubAllGlobals();
});

describe('the open app follows what friends do', () => {
  it('offers a new post instead of moving the feed', async () => {
    posts = [talk('p4', 'Just now'), ...posts];
    happens('feed.new_post', { postId: 'p4', authorId: 'kim' });
    await wait(6000);
    expect(screen.queryByText('Just now')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New bits' }));
    await wait(100);
    expect(screen.getByText('Just now')).toBeInTheDocument();
    await wait(2000);
    expect(screen.queryByRole('button', { name: 'New bits' })).toBeNull();
  });

  it('shows a change to one post in place', async () => {
    posts = posts.map((p) => (p.id === 'p2' ? { ...p, text: 'Second thought, with its caption' } : p));
    happens('post.updated', { postId: 'p2', authorId: 'kim' });
    const feedLoads = calls.filter((c) => c.startsWith('/api/feed')).length;
    await wait(6000);
    expect(screen.getByText('Second thought, with its caption')).toBeInTheDocument();
    expect(calls.filter((c) => c.startsWith('/api/feed'))).toHaveLength(feedLoads);
  });

  it('takes a deleted post away, also from under its open comments', async () => {
    fireEvent.click(screen.getAllByRole('button', { name: /comment/i })[0]);
    await wait(500);
    expect(screen.getByPlaceholderText(/Add a comment/i)).toBeInTheDocument();
    posts = posts.slice(1);
    happens('post.deleted', { postId: 'p3', authorId: 'kim' });
    await wait(5500);
    expect(screen.queryByText('Newest thought')).toBeNull();
    expect(screen.getByText('Second thought')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Add a comment/i)).toBeNull();
    expect(screen.getByText('This post was deleted')).toBeInTheDocument();
  });

  it('keeps comment counts right, and the list too while it is open', async () => {
    const hello = { id: 'c1', authorId: 'kim', type: 'text', text: 'Hello from Kim', timestamp: 'now' };
    fireEvent.click(screen.getAllByRole('button', { name: /comment/i })[0]);
    await wait(500);
    expect(screen.queryByText('Hello from Kim')).toBeNull();
    posts = posts.map((p) => (p.id === 'p3' ? { ...p, commentCount: 1 } : p));
    comments.p3 = [hello];
    happens('post.comments', { postId: 'p3', authorId: 'kim' });
    await wait(6000);
    expect(screen.getByText('Hello from Kim')).toBeInTheDocument();
  });

  it('never asks for testing tools as a member', async () => {
    await wait(20_000);
    expect(calls.length).toBeGreaterThan(5);
    expect(calls.filter((c) => /\/api\/(pqc|admin|updates)|push\/test|prompt\/trigger/.test(c))).toEqual([]);
  });
});
