// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/App.tsx';
import { happens, installServer, server, talk } from './appServer.ts';

const pictureOf = (who: 'kim' | 'sam', avatarUrl: string | undefined) => {
  if (who === 'sam') server.me = { ...server.me, avatarUrl };
  else server.circle = server.circle.map((f) => ({ ...f, avatarUrl }));
};
/** They change it on their phone. */
const change = (who: 'kim' | 'sam', avatarUrl: string | undefined) => {
  pictureOf(who, avatarUrl);
  happens('profile.updated', { userId: who });
};
const checks = () => server.calls.filter((call) => call.startsWith('GET /api/live')).length;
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
  installServer();
  const { fetch } = globalThis;
  // Like a real network, so a loop shows up as too many checks
  vi.stubGlobal('fetch', async (...request: Parameters<typeof fetch>) => {
    await new Promise((done) => setTimeout(done, 20));
    return fetch(...request);
  });
  server.posts = [talk('p2', 'Words from kim'), talk('p1', 'Words from sam', { authorId: 'sam' })];
  pictureOf('sam', '/media/sam-1.jpg');
  pictureOf('kim', '/media/kim-1.jpg');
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

    change('kim', '/media/kim-2.jpg');
    await wait(6000);
    expect(shown('Kim')).toBe('/media/kim-2.jpg');

    change('kim', undefined);
    await wait(6000);
    expect(shown('Kim')).toBeUndefined();
    expect(screen.getAllByRole('button', { name: 'View Kim' })[0]).toHaveTextContent('KI');
  });

  it('follows your own picture when you change it on another phone', async () => {
    change('sam', '/media/sam-2.jpg');
    await wait(6000);
    expect(shown('Sam')).toBe('/media/sam-2.jpg');
  });

  it("replaces it on a friend's post that is open on its own", async () => {
    await tap('Profile');
    await tap('Circle');
    await tap(/Kim/);
    await tap(/^Talk/, pushed());
    await tap('Open: Words from kim', pushed());
    await wait(500);
    const author = () => within(pushed()).getByRole('button', { name: 'View Kim' }).querySelector('img');
    expect(author()).toHaveAttribute('src', '/media/kim-1.jpg');

    change('kim', '/media/kim-2.jpg');
    await wait(6000);
    expect(author()).toHaveAttribute('src', '/media/kim-2.jpg');
  });

  it('goes everywhere at once when the friendship ends', async () => {
    await tap('View Kim');
    expect(document.querySelectorAll('img[src="/media/kim-1.jpg"]').length).toBeGreaterThan(1);
    server.circle = [];
    happens('circle.disconnected', { userA: 'kim', userB: 'sam' });
    await wait(6000);
    expect(document.querySelector('img[src="/media/kim-1.jpg"]')).toBeNull();
    await tap('Profile');
    await tap('Circle');
    expect(screen.queryByText('Kim')).toBeNull();
  });

  it('can be changed from your own profile opened over the feed', async () => {
    await tap('View Sam');
    await tap('Change your profile picture', pushed());
    expect(screen.getByRole('dialog', { name: 'Profile picture' })).toBeInTheDocument();
  });

  it('tries again when the connection drops at that moment', async () => {
    change('kim', '/media/kim-2.jpg');
    server.instead['/api/circle'] = { status: 502, body: {} };
    const before = checks();
    await wait(11_000);
    expect(shown('Kim')).toBe('/media/kim-1.jpg');
    expect(checks() - before).toBeLessThanOrEqual(3); // at the normal pace, not in a hurry

    delete server.instead['/api/circle'];
    await wait(6000);
    expect(shown('Kim')).toBe('/media/kim-2.jpg');
  });

  it('keeps checking at its normal pace afterwards', async () => {
    change('kim', '/media/kim-2.jpg');
    await wait(6000);
    const before = checks();
    await wait(30_000);
    expect(checks() - before).toBeGreaterThanOrEqual(5);
    expect(checks() - before).toBeLessThanOrEqual(7);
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
    server.signedIn = false;
    await wait(6000);
    fireEvent.change(screen.getByPlaceholderText('yourname'), { target: { value: 'sam' } });
    fireEvent.change(screen.getByPlaceholderText('Your password'), { target: { value: 'a long password' } });
    fireEvent.submit(document.querySelector('form')!);
    await wait(3000);
    expect(shown('Sam')).toBe('/media/sam-1.jpg');
    expect(screen.queryByRole('dialog', { name: 'Profile picture' })).toBeNull();
  });
});
