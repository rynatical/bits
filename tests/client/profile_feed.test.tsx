// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/App.tsx';
import { installServer, post as seed, server, wait as waitFor } from './appServer.ts';

let age = 60;
const post = (id: string, over: Parameters<typeof seed>[1]) =>
  seed(id, { createdAt: Date.now() - ++age * 60_000, ...over });

const KIM_PHOTO = post('k1', { authorId: 'kim', mediaUrl: '/media/k1.jpg', caption: 'Morning espresso' });
const KIM_VIDEO = post('k2', {
  authorId: 'kim',
  type: 'video',
  mediaUrl: '/media/k2.jpg',
  videoUrl: '/media/k2.mp4',
  caption: 'Rain on the porch',
});
const KIM_TALK = post('k3', { authorId: 'kim', type: 'discussion', text: 'Anyone up for ramen?' });
const SAM_POST = post('s1', { authorId: 'sam', mediaUrl: '/media/s1.jpg', caption: 'My walk' });

const wait = (ms = 400) => waitFor(ms);
const tap = async (el: HTMLElement) => {
  fireEvent.click(el);
  await wait();
};
const button = (name: string | RegExp, inside: HTMLElement = document.body) =>
  within(inside).getAllByRole('button', { name }).at(-1)!;
const pushed = () => screen.queryAllByTestId('pushed-screen');
const top = () => pushed().at(-1)!;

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
  installServer();
  server.posts = [SAM_POST];
  server.elsewhere = [KIM_PHOTO, KIM_VIDEO, KIM_TALK];
  playing.clear();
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
  render(<App />);
  await wait(3000);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (HTMLMediaElement.prototype as { paused?: boolean }).paused;
});

describe('Scrollable profile feed & clean feed edge (no side dots)', () => {
  it('omits the right-edge detent rail dots on the main feed', () => {
    expect(document.querySelector('[class*="w-[3.5px]"]')).toBeNull();
  });

  it('lets you scroll through someone else’s Bits starting from the tile you tapped', async () => {
    await tap(button('Profile'));
    await tap(button('Circle'));
    await tap(button(/Kim/));
    await tap(button(/Morning espresso/, top()));

    expect(pushed()).toHaveLength(2);
    expect(within(top()).getByTestId('profile-feed-counter')).toHaveTextContent("Kim's Bits · 1/2");
    expect(within(top()).getByText('Morning espresso')).toBeInTheDocument();

    // Scroll down to Kim's second Bit (video) -> counter updates and video plays!
    const scroller = within(top()).getByTestId('profile-feed-scroller');
    Object.defineProperty(scroller, 'clientHeight', { value: 800, configurable: true });
    scroller.scrollTop = 800;
    fireEvent.scroll(scroller);
    await wait();

    expect(within(top()).getByTestId('profile-feed-counter')).toHaveTextContent("Kim's Bits · 2/2");
    expect(within(top()).getByText('Rain on the porch')).toBeInTheDocument();
    expect([...playing].map((el) => el.getAttribute('src'))).toEqual(['/media/k2.mp4']);

    // Back returns directly to Kim's profile and stops the video
    await tap(button('Back', top()));
    expect(pushed()).toHaveLength(1);
    expect([...playing]).toHaveLength(0);
  });

  it('lets you tap Feed on a profile to scroll all of their Bits and Talks together', async () => {
    await tap(button('Profile'));
    await tap(button('Circle'));
    await tap(button(/Kim/));
    await tap(button(/Scroll Kim's feed/i, top()));

    expect(pushed()).toHaveLength(2);
    expect(within(top()).getByTestId('profile-feed-counter')).toHaveTextContent("Kim's Feed · 1/3");
    expect(within(top()).getByText('Morning espresso')).toBeInTheDocument();

    const scroller = within(top()).getByTestId('profile-feed-scroller');
    Object.defineProperty(scroller, 'clientHeight', { value: 800, configurable: true });

    // Slide 3 is Kim's Talk post
    scroller.scrollTop = 1600;
    fireEvent.scroll(scroller);
    await wait();

    expect(within(top()).getByTestId('profile-feed-counter')).toHaveTextContent("Kim's Feed · 3/3");
    expect(within(top()).getByText('Anyone up for ramen?')).toBeInTheDocument();
  });
});
