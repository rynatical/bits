// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/App.tsx';
import { happens, installServer, post as seed, server, wait as waitFor } from './appServer.ts';

/** Each one defined here is a minute older than the one before it. */
let age = 60;
const post = (id: string, over: Parameters<typeof seed>[1]) => seed(id, { createdAt: Date.now() - ++age * 60_000, ...over });

const PHOTO = post('photo', { mediaUrl: '/media/photo.jpg', caption: 'Lighthouse at dusk' });
const CLIP = post('clip', { type: 'video', mediaUrl: '/media/clip.jpg', videoUrl: '/media/clip.mp4', caption: 'Waves' });
const THOUGHT = post('thought', { type: 'discussion', text: 'Who is in for Friday?' });
const MEMO = post('memo', {
  type: 'discussion',
  voiceMemo: { audioUrl: '/media/memo.m4a', durationSec: 5, bars: [20, 40, 60, 40] },
});
const REPLY = post('reply', {
  type: 'video-reply',
  mediaUrl: '/media/reply.jpg',
  videoUrl: '/media/reply.mp4',
  caption: 'Same here',
  replyingTo: { postId: 'mine' },
});
const MINE = post('mine', { authorId: 'sam', type: 'video', mediaUrl: '/media/mine.jpg', videoUrl: '/media/mine.mp4', caption: 'My street' });
/** So many that the app does not load the next page of the feed right away, where the older ones are. */
const MORE = ['One', 'Two', 'Three'].map((text) => post(text, { type: 'discussion', text, authorId: 'sam' }));

const wait = (ms = 400) => waitFor(ms);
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
  await tap(button('Profile'));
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
  installServer();
  server.posts = [REPLY, MINE, ...MORE];
  server.elsewhere = [PHOTO, CLIP, THOUGHT, MEMO];
  server.comments = { photo: [{ id: 'c1', authorId: 'kim', type: 'text', text: 'Taken from the pier' }] };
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

const playingFiles = () => [...playing].map((el) => el.getAttribute('src'));

describe('tapping a picture in a profile', () => {
  it('opens the real post, with its author, caption and comments', async () => {
    await openKim();
    await tap(button(/Lighthouse at dusk/, top()));

    expect(pushed()).toHaveLength(2);
    expect(within(top()).getByText('Lighthouse at dusk')).toBeInTheDocument();
    expect(button('Kim', top())).toBeInTheDocument();
    expect(within(top()).queryByRole('button', { name: 'Video Reply' })).toBeNull();
    expect(within(top()).queryByText('Original Bit')).toBeNull();

    await tap(button('1 comment', top()));
    expect(screen.getByRole('button', { name: 'Video Reply' })).toBeInTheDocument();
    expect(screen.getByText('Taken from the pier')).toBeInTheDocument();
  });

  it.each([
    ['photo', /Lighthouse at dusk/, 'bits'],
    ['video', /Waves/, 'bits'],
    ['Talk', /Open: Who is in for Friday/, 'talk'],
    ['voice message', /Open: Voice memo/, 'talk'],
  ])('stays open, with its comments, for longer than the labels need to change (%s)', async (_kind, name, tab) => {
    await openKim();
    if (tab === 'talk') await tap(button(/^Talk/, top()));
    await tap(button(name, top()));
    await wait(35_000);
    expect(pushed()).toHaveLength(2);
    await tap(button(/comment/i, top()));
    expect(screen.getByPlaceholderText(/Add a comment/i)).toBeInTheDocument();
    await wait(35_000);
    expect(screen.getByPlaceholderText(/Add a comment/i)).toBeInTheDocument();
  });

  it('opens the comments of a post that could only be shown from the phone', async () => {
    await openKim();
    server.offline = true;
    await tap(button(/Lighthouse at dusk/, top()));
    await tap(button('1 comment', top()));
    expect(screen.getByText(/No connection/)).toBeInTheDocument();
    expect(pushed()).toHaveLength(2);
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

  it('stops the video under a screen that has none itself', async () => {
    expect(playingFiles()).toEqual(['/media/reply.mp4']);
    await tap(button('View Kim')); // a profile over the feed
    expect(pushed()).toHaveLength(1);
    expect(playingFiles()).toEqual([]);

    await tap(button(/Same here/, top()));
    await tap(button(/View original/, top()));
    expect(playingFiles()).toEqual(['/media/mine.mp4']);
    await tap(button('View Sam', top())); // a profile over an opened video
    expect(pushed()).toHaveLength(4);
    expect(playingFiles()).toEqual([]);
    await back();
    expect(playingFiles()).toEqual(['/media/mine.mp4']);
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
    server.elsewhere = [CLIP];
    await tap(button(/Lighthouse at dusk/, top()));
    expect(screen.getByText('That bit is gone, or not shared with you')).toBeInTheDocument();
    expect(pushed()).toHaveLength(1);
    expect(within(top()).queryByText('Lighthouse at dusk')).toBeNull();

    // It is gone from the way back as well
    await tap(button(/Waves/, top()));
    await tap(button('View Kim', top()));
    expect(pushed()).toHaveLength(1);
  });

  it('follows what friends do while the post is open', async () => {
    await openKim();
    await tap(button(/Lighthouse at dusk/, top()));
    server.comments.photo.push({ id: 'c2', authorId: 'kim', type: 'text', text: 'At six' });
    happens('post.comments', { postId: 'photo', authorId: 'kim' });
    await wait(6000);
    expect(button('2 comments', top())).toBeInTheDocument();

    server.elsewhere = [];
    happens('post.deleted', { postId: 'photo', authorId: 'kim' });
    for (let i = 0; i < 12 && pushed().length > 1; i++) await wait(500); // the notice is gone again after a moment
    expect(pushed()).toHaveLength(1);
    expect(screen.getByText('This post was deleted')).toBeInTheDocument();
  });

  it('still shows what is already on the phone without a connection', async () => {
    await openKim();
    server.offline = true;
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
    cleanup();
    [server.posts, server.elsewhere] = [[REPLY, ...MORE], [MINE]];
    render(<App />);
    await wait(3000);
    server.offline = true;
    await tap(button(/View original/));
    expect(screen.getByText(/No connection/)).toBeInTheDocument();
    expect(screen.queryByText(/not shared/)).toBeNull();
  });

  it('does not jump in when you have gone elsewhere while it loaded', async () => {
    cleanup();
    [server.posts, server.elsewhere] = [[REPLY, ...MORE], [MINE]];
    render(<App />);
    await wait(3000);
    fireEvent.click(button(/View original/));
    fireEvent.click(button('View Kim'));
    await wait();
    expect(pushed()).toHaveLength(1);
    expect(within(top()).queryByText('Original Bit')).toBeNull();
  });

  it('shows video replies inside the original post comments and opens the video reply when tapped', async () => {
    // Open Kim's video reply -> jump to Sam's original post -> open Comments on Sam's post
    await openKim();
    await tap(button(/Same here/, top()));
    await tap(button(/View original/, top()));
    const original = top();
    expect(within(original).getByText('My street')).toBeInTheDocument();

    // Comments button immediately reflects the video reply in commentCount
    await tap(button(/1 comment/i, original));
    const videoReplyCard = screen.getByTestId('comment-video-reply-reply');
    expect(videoReplyCard).toBeInTheDocument();
    expect(within(screen.getByRole('dialog', { name: 'Comments' })).getByText('Same here')).toBeInTheDocument();

    // Tapping the video reply card closes Comments and opens Kim's video reply post
    await tap(videoReplyCard);
    expect(screen.queryByRole('dialog', { name: 'Comments' })).toBeNull();
    expect(within(top()).getByText('Same here')).toBeInTheDocument();
  });
});
