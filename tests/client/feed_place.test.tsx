// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitsApi } from '../../src/api/client.ts';
import { App } from '../../src/App.tsx';
import { happens, installServer, person, server, talk, wait } from './appServer.ts';

const HEIGHT = 800;
const feed = () => document.querySelector<HTMLElement>('.detent-feed')!;
/** Which slide is in view, counted from 0. */
const slide = () => feed().scrollTop / HEIGHT;
const scrollToSlide = async (n: number) => {
  feed().scrollTop = n * HEIGHT;
  fireEvent.scroll(feed());
  await wait(100);
};
const newBits = () => screen.queryByRole('button', { name: 'New bits' });
const arrives = async (post: ReturnType<typeof talk>) => {
  server.posts = [post, ...server.posts];
  happens('feed.new_post', { postId: post.id, authorId: post.authorId });
  await wait(6000);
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
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(HEIGHT);
  Element.prototype.scrollTo = function (this: Element, to?: ScrollToOptions | number) {
    this.scrollTop = (to as ScrollToOptions).top ?? 0;
    fireEvent.scroll(this);
  } as never;
  // As Chrome does: when something is added above or below, the slide in view stays in view
  const inView = () => feed()?.children[Math.round(slide())];
  let seen: Element | undefined;
  const follow = new MutationObserver(() => {
    const at = seen && feed() ? [...feed().children].indexOf(seen) : -1;
    if (at >= 0 && at !== slide()) feed().scrollTop = at * HEIGHT;
    seen = inView();
  });
  document.addEventListener('scroll', () => (seen = inView()), true);
  follow.observe(document.body, { childList: true, subtree: true });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const start = async () => {
  render(<App />);
  await wait(3000);
};

describe('the first post of the day', () => {
  it('is shown at once to somebody who looks at an empty feed', async () => {
    server.posts = [];
    await start();
    expect(screen.getByText(/Your circle is quiet today/)).toBeInTheDocument();

    await arrives(talk('p9', 'First of the day'));

    expect(screen.getByText('First of the day')).toBeInTheDocument();
    expect(slide()).toBe(0);
    expect(screen.getByRole('button', { name: 'bits, refresh' })).toHaveTextContent('1/1');
    expect(newBits()).toBeNull();
  });

  it('waits behind "New bits" while somebody reads older posts, and takes them there when tapped', async () => {
    server.posts = [talk('p2', 'From yesterday', { isOlder: true }), talk('p1', 'Even older', { isOlder: true })];
    await start();
    await scrollToSlide(2);
    expect(screen.getByRole('button', { name: /^bits/ })).toHaveTextContent('Earlier');

    await arrives(talk('p9', 'First of the day'));

    expect(newBits()).toBeInTheDocument();
    expect(slide()).toBe(2);
    expect(screen.queryByText('First of the day')).toBeNull();

    fireEvent.click(newBits()!);
    await wait(3000);
    expect(slide()).toBe(0);
    expect(screen.getByText('First of the day')).toBeInTheDocument();
    expect(newBits()).toBeNull();
  });

  it('places yesterday evening posts below "You\'re all caught up" even when fewer than 18 hours old', async () => {
    const now = new Date();
    const lastNight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - 60_000;
    server.posts = [talk('p1', 'Late last night', { createdAt: lastNight, isOlder: false })];
    await start();

    // Slide 0 is the "You're all caught up" checkpoint, NOT yesterday's post!
    expect(slide()).toBe(0);
    expect(screen.getByText("You're all caught up")).toBeInTheDocument();
    expect(screen.getByText(/Your circle is quiet today/)).toBeInTheDocument();

    // Scrolling down past "You're all caught up" shows yesterday's post under Earlier
    await scrollToSlide(1);
    expect(screen.getByText('Late last night')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^bits/ })).toHaveTextContent('Earlier');
  });
});

describe('refreshing the feed', () => {
  const slowly = () => {
    const load = bitsApi.getFeed;
    vi.spyOn(bitsApi, 'getFeed').mockImplementation(async (...asked) => {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      return load(...asked);
    });
  };

  /** In small steps, because React only draws at the end of each */
  const untilLoaded = async () => {
    for (let i = 0; i < 40; i++) await wait(100);
  };

  it('shows what is new at the top', async () => {
    await start();
    server.posts = [talk('p9', 'Brand new'), ...server.posts];
    slowly();
    fireEvent.click(screen.getByRole('button', { name: 'bits, refresh' }));
    await untilLoaded();
    expect(slide()).toBe(0);
    expect(screen.getByRole('button', { name: 'bits, refresh' })).toHaveTextContent('1/4');
  });

  it('leaves you at the post you went on to while it was loading', async () => {
    await start();
    server.posts = [talk('p9', 'Brand new'), ...server.posts];
    slowly();
    fireEvent.click(screen.getByRole('button', { name: 'bits, refresh' }));
    await wait(300);
    await scrollToSlide(1); // "Second thought"
    await untilLoaded();
    expect(slide()).toBe(2);
    expect(screen.getByRole('button', { name: /^bits/ })).toHaveTextContent('3/4');
  });
});

describe('moving around', () => {
  it.each([
    [true, 'auto'],
    [false, 'smooth'],
  ])('with "Reduce motion" %s the way back to the top is %s', async (reduced, behavior) => {
    await start();
    await scrollToSlide(2);
    const scrolled = vi.spyOn(Element.prototype, 'scrollTo');
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: reduced && query.includes('reduced-motion'), addEventListener: () => {}, removeEventListener: () => {},
    }));
    fireEvent.click(screen.getByRole('button', { name: /^bits/ }));
    expect(scrolled).toHaveBeenCalledWith({ top: 0, behavior });
  });

  it('gives every button of the dock a touch area of 44 px', async () => {
    await start();
    for (const name of ['Activity', 'Feed', 'Profile']) expect(screen.getByRole('button', { name })).toHaveClass('tap-area');
  });
});

describe('the post somebody is looking at', () => {
  it('stays in view when one above it is deleted', async () => {
    await start();
    await scrollToSlide(1);
    expect(screen.getByRole('button', { name: /^bits/ })).toHaveTextContent('2/3');

    server.posts = server.posts.slice(1);
    happens('post.deleted', { postId: 'p3', authorId: 'kim' });
    await wait(6000);

    expect(slide()).toBe(0);
    expect(screen.getByRole('button', { name: /^bits/ })).toHaveTextContent('1/2');
    expect(feed().children[0]).toHaveTextContent('Second thought');
  });

  it('stays in view when something new comes in, and nothing jumps', async () => {
    await start();
    await scrollToSlide(1);

    await arrives(talk('p9', 'Just now'));

    expect(slide()).toBe(1);
    expect(feed().children[1]).toHaveTextContent('Second thought');
    expect(newBits()).toBeInTheDocument();
  });
});

describe('somebody who waits at the end of the feed', () => {
  it.each([
    ['the first that comes', false, 'Thought 50'],
    ['that this was all from today', true, "You're all caught up"],
  ])('sees %s, also when there are many more after it', async (_, isOlder, sees) => {
    server.elsewhere = Array.from({ length: 50 }, (__, i) => talk(`q${50 - i}`, `Thought ${50 - i}`, { isOlder }));
    await start();
    server.offline = true;
    await scrollToSlide(3);
    await wait(1500);
    expect(feed().children[3]).toHaveTextContent("Couldn't load older posts");
    expect(screen.getByRole('button', { name: /^bits/ })).toHaveTextContent('3+');

    server.offline = false;
    await act(async () => void window.dispatchEvent(new Event('online')));
    await wait(1000);
    expect(feed().children[slide()]).toHaveTextContent(sees);
    expect(feed().children.length).toBeLessThan(25); // the rest only once it is wanted
  });
});

describe('a new friend', () => {
  it('appears live, with what they shared, while the app is open', async () => {
    server.posts = [];
    server.circle = [];
    await start();
    expect(screen.getByText(/No one is in your circle yet/)).toBeInTheDocument();

    server.circle = [person('lea', 'Lea')];
    server.posts = [talk('p7', 'Hello from Lea', { authorId: 'lea' })];
    happens('circle.connected', { userA: 'lea', userB: 'sam' });
    await wait(6000);

    expect(screen.getByText('Hello from Lea')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    await wait(500);
    fireEvent.click(screen.getByRole('button', { name: 'Circle' }));
    await wait(500);
    expect(screen.getByText(/Your Circle · 1/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Lea/ })).toBeInTheDocument();
  });
});
