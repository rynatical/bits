// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/App.tsx';
import { installServer, server, talk, wait } from './appServer.ts';

const HEIGHT = 800;
const FAILURES: [string, () => void][] = [
  ['there is no connection', () => (server.offline = true)],
  ['the server has a fault', () => (server.failing = { status: 500 })],
  ['only the proxy in front of it answers', () => (server.restarting = true)],
  ['it is too busy', () => (server.failing = { status: 429, waitSec: 5 })],
  ['nothing ever comes back', () => (server.silent = true)],
];
const worksAgain = () => Object.assign(server, { offline: false, failing: null, restarting: false, silent: false });

const feed = () => document.querySelector<HTMLElement>('.detent-feed')!;
const swipeTo = async (n: number) => {
  feed().scrollTop = n * HEIGHT;
  fireEvent.scroll(feed());
  await wait(100);
};
const asked = (what: RegExp) => server.calls.filter((call) => what.test(call)).length;
/** How often the app asks in the first minute of trouble, and in the tenth. */
const perMinute = async (what: RegExp) => {
  const oneMinute = async () => {
    const before = asked(what);
    for (let i = 0; i < 300; i++) await wait(200); // in small steps: React only goes on between them
    return asked(what) - before;
  };
  const first = await oneMinute();
  await wait(8 * 60_000);
  return { first, tenth: await oneMinute() };
};
const tryAgain = () => screen.getByRole('button', { name: 'Try again' });
const start = async () => {
  render(<App />);
  await wait(3000);
};

beforeAll(() => {
  vi.useFakeTimers();
  MotionGlobalConfig.skipAnimations = true;
});
afterAll(() => {
  vi.useRealTimers();
  MotionGlobalConfig.skipAnimations = false;
});
beforeEach(() => {
  window.localStorage.clear();
  installServer();
  server.takes = 40;
  server.posts = Array.from({ length: 8 }, (_, i) => talk(`p${20 - i}`, `Thought ${20 - i}`));
  server.elsewhere = Array.from({ length: 12 }, (_, i) => talk(`p${12 - i}`, `Thought ${12 - i}`));
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(HEIGHT);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const OLDER = /^GET \/api\/feed\?.*cursor=/;

describe.each(FAILURES)('while %s', (what, goesWrong) => {
  // A question that hangs is waited for before the next one is asked
  const soon = what === 'nothing ever comes back' ? 21_000 : 700;

  it('asks for older posts less and less often, and says so at the end of the feed', async () => {
    await start();
    goesWrong();
    await swipeTo(7);
    const { first, tenth } = await perMinute(OLDER);
    expect(first).toBeLessThanOrEqual(7);
    expect(tenth).toBeLessThanOrEqual(2);
    await swipeTo(8);
    expect(screen.getByText("Couldn't load older posts")).toBeInTheDocument();
    expect(screen.queryByText(/internet/)).toBeNull();

    worksAgain();
    fireEvent.click(tryAgain());
    await wait(soon);
    expect(screen.getByText('Thought 12')).toBeInTheDocument();
    expect(screen.queryByText("Couldn't load older posts")).toBeNull();
  });

  it('asks for news less and less often', async () => {
    await start();
    goesWrong();
    const { first, tenth } = await perMinute(/^GET \/api\/live/);
    expect(first).toBeLessThanOrEqual(12);
    expect(tenth).toBeLessThanOrEqual(2);
  });

  it('asks less and less often at the start', async () => {
    goesWrong();
    render(<App />);
    const { first, tenth } = await perMinute(/auth\/me/);
    expect(first).toBeLessThanOrEqual(7);
    expect(tenth).toBeLessThanOrEqual(2);

    worksAgain();
    fireEvent.click(tryAgain());
    await wait(soon);
    expect(screen.getByText('Thought 20')).toBeInTheDocument();
  });

  it('asks for the posts of a profile less and less often, and they come by themselves', async () => {
    await start();
    goesWrong();
    fireEvent.click(screen.getAllByRole('button', { name: 'Kim' })[0]);
    const { first, tenth } = await perMinute(/^GET \/api\/feed\?.*author=/);
    expect(first).toBeLessThanOrEqual(7);
    expect(tenth).toBeLessThanOrEqual(2);
    expect(screen.getByText("Couldn't load these posts")).toBeInTheDocument();

    worksAgain();
    await wait(82_000);
    expect(screen.queryByText("Couldn't load these posts")).toBeNull();
    expect(screen.getByRole('button', { name: 'Talk (20)' })).toBeInTheDocument();
  });

  it('asks less and less often whether the answers to the prompt are open', async () => {
    server.prompt = { id: 'q1', question: 'What now?', windowMinutes: 10, secondsRemaining: 5, locked: true, answeredBy: [], responses: [] };
    await start();
    goesWrong();
    const { first, tenth } = await perMinute(/^GET \/api\/prompt/);
    expect(first).toBeLessThanOrEqual(7);
    expect(tenth).toBeLessThanOrEqual(2);
  });
});

describe('when the connection returns', () => {
  it('loads older posts at once, without a swipe or a tap', async () => {
    await start();
    server.offline = true;
    await swipeTo(7);
    await wait(5 * 60_000);
    expect(screen.queryByText('Thought 12')).toBeNull();
    const before = asked(OLDER);
    server.offline = false;
    await act(async () => void window.dispatchEvent(new Event('online')));
    await wait(200);
    expect(asked(OLDER)).toBe(before + 1);
    expect(screen.getByText('Thought 12')).toBeInTheDocument();
  });

  it('shows the first of the older posts to somebody who waits for them at the end', async () => {
    await start();
    server.offline = true;
    await swipeTo(8);
    expect(feed().children[8]).toHaveTextContent("Couldn't load older posts");
    server.offline = false;
    await act(async () => void window.dispatchEvent(new Event('online')));
    await wait(200);
    expect(feed().children[feed().scrollTop / HEIGHT]).toHaveTextContent('Thought 12');
  });

  it('only says "caught up" once everything from today is there', async () => {
    await start();
    server.offline = true;
    await swipeTo(8);
    expect(screen.queryByText("You're all caught up")).toBeNull();
    server.offline = false;
    await act(async () => void window.dispatchEvent(new Event('online')));
    await wait(200);
    expect(screen.getByText("You're all caught up")).toBeInTheDocument();
    expect(screen.getByText(/all 20 bits from today/)).toBeInTheDocument();
  });

  it('brings whoever waits behind the last older post to the next one', async () => {
    server.posts = server.posts.map((p, i) => talk(p.id, p.text!, { isOlder: i > 1 }));
    server.elsewhere = server.elsewhere.map((p) => talk(p.id, p.text!, { isOlder: true }));
    await start();
    server.offline = true;
    await swipeTo(9);
    expect(feed().children[9]).toHaveTextContent("Couldn't load older posts");
    server.offline = false;
    await act(async () => void window.dispatchEvent(new Event('online')));
    await wait(200);
    expect(feed().scrollTop / HEIGHT).toBe(9);
    expect(feed().children[9]).toHaveTextContent('Thought 12');
  });

  it('never asks for the same older posts twice, however often the person turns around', async () => {
    await start();
    server.takes = 5000;
    for (let i = 0; i < 6; i++) await swipeTo(i % 2 ? 2 : 7);
    expect(asked(OLDER)).toBe(1);
  });

  it('ignores older posts that arrive after signing out', async () => {
    await start();
    server.takes = 2000;
    await swipeTo(7);
    server.signedIn = false;
    await wait(10_000);
    expect(screen.queryByText(/^Thought/)).toBeNull();
  });
});

describe('the sentence at the start', () => {
  const says = async () => {
    render(<App />);
    await wait(3000);
    return screen.getByRole('button', { name: 'Try again' }).parentElement!.textContent;
  };
  it.each([
    ['nothing gets through', () => (server.offline = true)],
    ['a wifi wants a sign-in first', () => (server.captured = true)],
  ])('points at the internet when %s', async (_, goesWrong) => {
    goesWrong();
    expect(await says()).toMatch(/can't connect.*Check your internet/);
  });
  it.each([
    ['a fault', () => (server.failing = { status: 500 })],
    ['a page from the proxy', () => (server.restarting = true)],
    ['a busy server', () => (server.failing = { status: 429 })],
    ['a fault in the feed alone', () => (server.instead['/api/feed'] = { status: 500, body: {} })],
  ])('says that bits has a problem after %s', async (_, goesWrong) => {
    goesWrong();
    const said = await says();
    expect(said).toMatch(/bits has a problem/);
    expect(said).toMatch(/not your internet/i);
  });
});
