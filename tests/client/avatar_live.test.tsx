// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/App.tsx';

/** A small stand-in for the server: the whole app runs on it and talks to it through fetch. */
let pictures: Record<string, string | undefined>;
let events: { seq: number; type: string; at: number; payload: { userId: string } }[];
let checks: number;
let offlineFor: string | null;
let signedIn: boolean;

const person = (id: string, displayName: string) => ({
  id,
  handle: id,
  displayName,
  firstName: displayName,
  initials: displayName.slice(0, 2).toUpperCase(),
  bio: '',
  avatarGradient: '#333',
  avatarUrl: pictures[id],
  role: 'member',
});
const talk = (id: string, authorId: string, createdAt: number) => ({
  id,
  authorId,
  type: 'discussion',
  text: `Words from ${authorId}`,
  timestamp: 'now',
  createdAt,
  commentCount: 0,
  replies: [],
});

function answer(url: URL, method: string): unknown {
  const path = url.pathname;
  if (path === '/api/live') {
    checks++;
    const seen = Number(url.searchParams.get('since')?.split(':')[1] ?? events.length);
    return { bootId: 'b', version: '1', seq: events.length, reset: false, events: events.slice(seen) };
  }
  if (path === '/api/profile/avatar' && method === 'DELETE') {
    pictures.sam = undefined;
    pictureChanged('sam');
    return { user: person('sam', 'Sam') };
  }
  if (path === '/api/auth/login') signedIn = true;
  if (path === '/api/auth/login' || path === '/api/auth/me') return { user: person('sam', 'Sam') };
  if (path === '/healthz') return { version: '1', firstAccount: false };
  if (path === '/api/circle') return { friends: [{ ...person('kim', 'Kim'), metViaNfcDate: 'May 1', mutualFriendIds: [] }] };
  if (path === '/api/posts/p2') return { post: talk('p2', 'kim', 2) };
  if (path === '/api/feed') return { posts: [talk('p2', 'kim', 2), talk('p1', 'sam', 1)], nextCursor: null, hasMore: false, counts: { bits: 0, talk: 1 } };
  if (path === '/api/prompt/today') return { prompt: null };
  if (path.endsWith('/prefs')) return { prefs: {} };
  return undefined;
}

const pictureChanged = (userId: string) =>
  events.push({ seq: events.length + 1, type: 'profile.updated', at: 0, payload: { userId } });
/** In short steps, because React holds its updates back until each `act` ends. */
const wait = async (ms: number) => {
  for (let left = ms; left > 0; left -= 100) await act(async () => void (await vi.advanceTimersByTimeAsync(Math.min(left, 100))));
};
const shown = (name: string) =>
  screen.getAllByRole('button', { name: `View ${name}` })[0].querySelector('img')?.getAttribute('src');

/** Taps the last button of that name: the one on the screen that was opened last. */
const tap = async (name: string | RegExp, inside: HTMLElement = document.body) => {
  fireEvent.click(within(inside).getAllByRole('button', { name }).at(-1)!);
  await wait(100);
};
const pushed = () => screen.getAllByTestId('pushed-screen').at(-1)!;
const openSheet = async () => {
  await tap('Profile');
  await tap('Change your profile picture');
};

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
  window.history.replaceState(null, '', '/'); // the app opens what the address says, and the last test left one
  pictures = { sam: '/media/sam-1.jpg', kim: '/media/kim-1.jpg' };
  events = [];
  checks = 0;
  offlineFor = null;
  signedIn = true;
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollTo = vi.fn() as never;
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(String(input), 'http://x');
    await new Promise((done) => setTimeout(done, 20)); // like a real network, so a loop shows up as too many checks
    if (url.pathname === offlineFor) throw new TypeError('Failed to fetch');
    const refused = !signedIn && url.pathname.startsWith('/api/') && url.pathname !== '/api/auth/login';
    const body = refused ? { error: 'Authentication required' } : answer(url, init?.method ?? 'GET');
    return new Response(JSON.stringify(body ?? { error: 'Not found' }), {
      status: refused ? 401 : body ? 200 : 404,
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

describe('a new profile picture in an app that is already open', () => {
  it("replaces a friend's picture, and goes back to initials when they remove it", async () => {
    expect(shown('Kim')).toBe('/media/kim-1.jpg');

    pictures.kim = '/media/kim-2.jpg';
    pictureChanged('kim');
    await wait(6000);
    expect(shown('Kim')).toBe('/media/kim-2.jpg');

    pictures.kim = undefined;
    pictureChanged('kim');
    await wait(6000);
    expect(shown('Kim')).toBeUndefined();
    expect(screen.getAllByRole('button', { name: 'View Kim' })[0]).toHaveTextContent('KI');
  });

  it('follows your own picture when you change it on another phone', async () => {
    pictures.sam = '/media/sam-2.jpg';
    pictureChanged('sam');
    await wait(6000);
    expect(shown('Sam')).toBe('/media/sam-2.jpg');
  });

  it("replaces it on a friend's post that is open on its own", async () => {
    await tap('Circle');
    await tap(/Kim/);
    await tap(/^Talk/, pushed());
    await tap('Open: Words from kim', pushed());
    await wait(500);
    const author = () => within(pushed()).getByRole('button', { name: 'View Kim' }).querySelector('img');
    expect(author()).toHaveAttribute('src', '/media/kim-1.jpg');

    pictures.kim = '/media/kim-2.jpg';
    pictureChanged('kim');
    await wait(6000);
    expect(author()).toHaveAttribute('src', '/media/kim-2.jpg');
  });

  it('can be changed from your own profile opened over the feed', async () => {
    await tap('View Sam');
    await tap('Change your profile picture', pushed());
    expect(screen.getByRole('dialog', { name: 'Profile picture' })).toBeInTheDocument();
  });

  it('tries again when the connection drops at that moment', async () => {
    pictures.kim = '/media/kim-2.jpg';
    offlineFor = '/api/circle';
    pictureChanged('kim');
    checks = 0;
    await wait(11_000);
    expect(shown('Kim')).toBe('/media/kim-1.jpg');
    expect(checks).toBeLessThanOrEqual(3); // at the normal pace, not in a hurry

    offlineFor = null;
    await wait(6000);
    expect(shown('Kim')).toBe('/media/kim-2.jpg');
  });

  it('keeps checking at its normal pace afterwards', async () => {
    pictureChanged('kim');
    await wait(6000);
    checks = 0;
    await wait(30_000);
    expect(checks).toBeGreaterThanOrEqual(5);
    expect(checks).toBeLessThanOrEqual(7);
  });

  it('shows your initials everywhere at once when you remove your own', async () => {
    expect(shown('Sam')).toBe('/media/sam-1.jpg');
    await openSheet();
    fireEvent.click(screen.getByRole('button', { name: 'Remove picture' }));
    await wait(100);
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await wait(100);
    expect(screen.queryByRole('dialog', { name: 'Profile picture' })).toBeNull();
    expect(screen.getByText('Profile picture removed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change your profile picture' }).querySelector('img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Feed' }));
    await wait(100);
    expect(shown('Sam')).toBeUndefined();
  });

  it('does not come back to the picture sheet when the sign-in ended while it was open', async () => {
    await openSheet();
    signedIn = false;
    await wait(6000);
    fireEvent.change(screen.getByPlaceholderText('yourname'), { target: { value: 'sam' } });
    fireEvent.change(screen.getByPlaceholderText('Your password'), { target: { value: 'a long password' } });
    fireEvent.submit(document.querySelector('form')!);
    await wait(3000);
    expect(shown('Sam')).toBe('/media/sam-1.jpg');
    expect(screen.queryByRole('dialog', { name: 'Profile picture' })).toBeNull();
  });
});
