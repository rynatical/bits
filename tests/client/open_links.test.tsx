// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/App.tsx';
import { clearDrafts } from '../../src/utils/drafts.ts';
import { installServer, person, server, talk, wait } from './appServer.ts';

beforeAll(() => {
  vi.useFakeTimers();
  MotionGlobalConfig.skipAnimations = true;
});
afterAll(() => {
  vi.useRealTimers();
  MotionGlobalConfig.skipAnimations = false;
});

const realTick = globalThis.setImmediate; // taken before the test's own clock replaces it
/** The browser moves through its history in real time, the app's own timers are moved by the test. */
const settled = async () => {
  for (let i = 0; i < 6; i++) {
    await wait(120);
    await act(() => new Promise<void>((done) => void realTick(() => realTick(() => done()))));
  }
};
const goBack = async () => {
  window.history.back();
  await settled();
};
const address = () => window.location.pathname + window.location.search;
const steps = () => window.history.state?.bits ?? 0;
const start = async (at = '/') => {
  window.history.replaceState(null, '', at);
  render(<App />);
  await wait(3000);
  await settled();
};
const tap = async (name: string | RegExp) => {
  fireEvent.click(screen.getAllByRole('button', { name }).at(-1)!);
  await settled();
};
const pushed = () => screen.queryAllByTestId('pushed-screen');
const row = (id: string) => document.querySelector<HTMLElement>(`[data-row="${id}"]`);
const onFeed = () => expect(screen.getByRole('button', { name: 'Share a new Bit' })).toBeInTheDocument();

/** A tap on a notification while the app is open: the service worker says what to show. */
const worker = Object.assign(new EventTarget(), {
  register: vi.fn().mockResolvedValue({ update: vi.fn() }),
  getRegistration: vi.fn().mockResolvedValue(undefined),
  startMessages: vi.fn(),
});
const heard = vi.fn();
const tapNotification = (path: string, account = 'sam') =>
  worker.dispatchEvent(
    Object.assign(new Event('message'), { data: { type: 'bits:open', path, account }, ports: [{ postMessage: heard }] })
  );
const notified = async (path: string) => {
  tapNotification(path);
  await settled();
};

const said = (id: string, over: Record<string, unknown> = {}) => ({
  id, authorId: 'kim', type: 'text', text: `Words of ${id}`, timestamp: 'now', threadId: id, ...over,
});

beforeEach(() => {
  window.localStorage.clear();
  clearDrafts();
  installServer();
  heard.mockClear();
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  server.elsewhere = [talk('p9', 'An older thought'), talk('p8', 'Another one')];
  server.comments = {
    p9: [said('c1'), ...['r1', 'r2', 'r3'].map((id) => said(id, { threadId: 'c1', replyToCommentId: 'c1' }))],
    p8: [said('c8')],
  };
});
afterEach(async () => {
  cleanup();
  await settled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

describe('starting the app from a notification', () => {
  it('opens the post with its comments, at the very comment, and goes back to the feed', async () => {
    await start('/post/p9?comment=r2&for=sam');
    expect(pushed()).toHaveLength(1);
    expect(within(pushed()[0]).getByText('An older thought')).toBeInTheDocument();
    expect(row('r2')).not.toBeNull(); // the conversation is unfolded
    expect(address()).toBe('/post/p9');

    await goBack();
    expect(row('r2')).toBeNull();
    expect(pushed()).toHaveLength(1);
    await goBack();
    expect(pushed()).toHaveLength(0);
    expect(address()).toBe('/');
    expect(steps()).toBe(0);
    onFeed();
  });

  it('opens the same post again after a reload', async () => {
    await start('/post/p9');
    cleanup();
    await settled();
    await start('/post/p9');
    expect(pushed()).toHaveLength(1);
    await tap('Back');
    expect(address()).toBe('/');
  });

  it.each([403, 404])('says one plain sentence about a post that is gone or not for you (%i)', async (status) => {
    server.instead['/api/posts/p9'] = { status, body: { error: 'Something about Maya' } };
    await start('/post/p9?comment=r2');
    expect(screen.getByText("This post isn't available any more.")).toBeInTheDocument();
    expect(screen.queryByText(/Maya/)).toBeNull();
    expect(pushed()).toHaveLength(0);
    expect(address()).toBe('/');
    onFeed();
  });

  it('asks to sign in first, and then goes on to the post', async () => {
    server.signedIn = false;
    await start('/post/p9?comment=r2');
    expect(pushed()).toHaveLength(0);
    server.signedIn = true;
    const [handle, password] = document.querySelectorAll('input');
    fireEvent.change(handle, { target: { value: 'sam' } });
    fireEvent.change(password, { target: { value: 'a long password' } });
    fireEvent.submit(handle.closest('form')!);
    await wait(1000);
    await settled();
    expect(pushed()).toHaveLength(1);
    expect(row('r2')).not.toBeNull();
  });

  it('does not open what was meant for somebody else who used this phone', async () => {
    await start('/post/p9?for=other1');
    expect(pushed()).toHaveLength(0);
    expect(server.calls).not.toContain('GET /api/posts/p9');
    expect(screen.getByText('That was for another account on this phone.')).toBeInTheDocument();
    expect(address()).toBe('/');
  });
});

describe('tapping a notification while the app is open', () => {
  it('shows it without loading the app again, and Back returns to where you were', async () => {
    await start();
    await tap('Profile');
    await tap('Circle');
    await tap(/Kim/);
    const loads = server.calls.filter((c) => c === 'GET /api/auth/me').length;
    await notified('/post/p9?comment=c1');
    expect(heard).toHaveBeenCalledTimes(1); // or the service worker would open a second window
    expect(pushed()).toHaveLength(2);
    expect(row('c1')).not.toBeNull();
    expect(server.calls.filter((c) => c === 'GET /api/auth/me')).toHaveLength(loads);
    await goBack();
    await goBack();
    expect(pushed()).toHaveLength(1);
    expect(address()).toBe('/friend/kim');
    await goBack();
    expect(screen.getByRole('button', { name: 'Circle' })).toBeInTheDocument();
    await goBack();
    onFeed();
  });

  it('opens each of two notifications, one after the other', async () => {
    await start();
    await notified('/post/p9?comment=c1');
    await notified('/post/p8?comment=c8');
    expect(within(pushed().at(-1)!).getByText('Another one')).toBeInTheDocument();
    expect(row('c8')).not.toBeNull();
    expect(row('c1')).toBeNull();
    // and quickly after each other, the last one wins
    tapNotification('/post/p9');
    await notified('/post/p8?comment=c8');
    expect(address()).toBe('/post/p8');
  });

  it('leads to another comment when those comments are open already', async () => {
    await start();
    await notified('/post/p9?comment=c1');
    server.comments.p9 = [...server.comments.p9, said('c5')];
    await notified('/post/p9?comment=c5');
    expect(pushed()).toHaveLength(1);
    expect(row('c5')?.dataset.lit).toBe('true');
  });

  it.each([
    ['Keep editing', 0],
    ['Discard', 1],
  ])('asks before something unsaved is left: %s', async (answer, opened) => {
    await start();
    await tap('Share a new Bit');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Half a thought' } });
    await notified('/post/p9');
    expect(pushed()).toHaveLength(0);
    expect(screen.getByText('Discard this?')).toBeInTheDocument();
    await tap(answer);
    expect(pushed()).toHaveLength(opened);
    expect(screen.queryAllByDisplayValue('Half a thought')).toHaveLength(1 - opened);
  });

  it('goes to the feed for one that does not say what it is about', async () => {
    await start();
    await tap('Profile');
    await notified('/');
    onFeed();
  });

  it('is answered once it can be, when the app was just starting', async () => {
    window.history.replaceState(null, '', '/');
    render(<App />);
    await notified('/post/p9');
    await wait(3000);
    await settled();
    expect(pushed()).toHaveLength(1);
  });

  it('says so when there is no connection', async () => {
    await start();
    server.offline = true;
    await notified('/post/p9');
    expect(screen.getByText(/^No connection/)).toBeInTheDocument();
    expect(pushed()).toHaveLength(0);
  });
});

describe('what each kind opens', () => {
  it('a video reply: itself, with the way to the original', async () => {
    server.posts = [talk('p1', 'My own', { authorId: 'sam' })];
    server.elsewhere = [
      talk('p7', '', {
        type: 'video-reply', text: undefined, mediaUrl: '/media/v.jpg', videoUrl: '/media/v.mp4', caption: 'Here too',
        replyingTo: { postId: 'p1', authorId: 'sam', authorName: 'Your', originalInCircle: true },
      }),
    ];
    await start();
    await notified('/post/p7');
    expect(within(pushed()[0]).getByText('Here too')).toBeInTheDocument();
    await tap(/View original/);
    expect(within(pushed()[1]).getByText('My own')).toBeInTheDocument();
  });

  it('a new friend: the profile, also of one this phone has not heard of yet', async () => {
    await start();
    server.circle = [...server.circle, person('lea', 'Lea')];
    await notified('/friend/lea');
    expect(address()).toBe('/friend/lea');
    expect(within(pushed()[0]).getByRole('heading', { name: 'Lea, refresh' })).toBeInTheDocument();
    await notified('/friend/nobody');
    expect(screen.getByText("This profile isn't available any more.")).toBeInTheDocument();
    expect(pushed()).toHaveLength(0);
  });

  const reply = { id: 'v1', authorId: 'kim', mediaType: 'photo', mediaUrl: '/media/v1.jpg', timestamp: 'now' };
  const answer = (id: string, authorId: string, visualReplies: unknown[] = []) => ({
    id, authorId, mediaType: 'photo', mediaUrl: `/media/${id}.jpg`, timestamp: 'now', visualReplies,
  });
  const prompt = (secondsRemaining: number, ...responses: unknown[]) => ({
    id: 'q1', question: 'What is in front of you?', windowMinutes: 10, secondsRemaining, responses,
    locked: secondsRemaining > 0, answeredBy: [],
  });

  it('the Daily Prompt: the camera while the 10 minutes run, the answers afterwards', async () => {
    server.prompt = prompt(400);
    await start('/prompt');
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(screen.getByText(/left$/)).toBeInTheDocument();
    await tap('Close');
    server.prompt = prompt(0, answer('a1', 'kim'));
    await notified('/prompt');
    expect(screen.getByText('1 / 1')).toBeInTheDocument();
    expect(address()).toBe('/prompt');
    await goBack();
    expect(screen.queryByText('1 / 1')).toBeNull();
    onFeed();
  });

  it('a reply to an answer: that answer, and the reply on top of it', async () => {
    server.prompt = prompt(0, answer('a1', 'kim'), answer('a2', 'sam', [reply]));
    await start();
    await notified('/prompt?answer=a2&reply=v1');
    expect(screen.getByText('2 / 2')).toBeInTheDocument();
    expect(screen.getByText("Kim's reply")).toBeInTheDocument();
    await goBack();
    expect(screen.queryByText("Kim's reply")).toBeNull();
    expect(screen.getByText('2 / 2')).toBeInTheDocument();
  });

  it('an answer that went away with its prompt: one sentence and the feed', async () => {
    server.prompt = prompt(0, answer('a1', 'kim'));
    await start();
    await notified('/prompt?answer=old1&reply=v1');
    expect(screen.getByText("This answer isn't available any more.")).toBeInTheDocument();
    onFeed();
  });
});

describe('going back, as with the back button of Android or a swipe from the edge', () => {
  it('closes whatever is open first, and leaves the app only from the feed', async () => {
    await start();
    await tap('Profile');
    await tap('Preferences');
    expect(steps()).toBe(2);
    await goBack();
    expect(screen.queryByText('Preferences', { selector: 'h3' })).toBeNull();
    await goBack();
    onFeed();
    expect(steps()).toBe(0);

    await tap('Share a new Bit');
    await goBack();
    expect(screen.queryByRole('textbox')).toBeNull();
    await tap(/comment/i);
    await goBack();
    expect(screen.queryByPlaceholderText(/Add a comment/)).toBeNull();
    expect(steps()).toBe(0);
  });

  it('stays in step when you switch between tabs', async () => {
    await start();
    for (const tab of ['Activity', 'Profile', 'Activity', 'Profile']) await tap(tab);
    expect(steps()).toBe(1);
    await tap('Feed');
    expect(steps()).toBe(0);
  });
});
