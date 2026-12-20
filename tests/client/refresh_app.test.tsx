// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/App.tsx';
import { clearDrafts } from '../../src/utils/drafts.ts';
import { happens, installServer, person, server, talk, wait } from './appServer.ts';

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
  clearDrafts();
  installServer();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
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
const tap = async (name: string | RegExp) => {
  fireEvent.click(screen.getAllByRole('button', { name }).at(-1)!);
  await wait(400);
};
/** Every post near the one in view is on the page: the first is the one you see. */
const openComments = async () => {
  fireEvent.click(screen.getAllByRole('button', { name: 'Comments' })[0]);
  await wait(400);
};
const pullDown = async (on: Element) => {
  const at = (clientY: number) => ({ touches: [{ clientX: 100, clientY }] });
  fireEvent.touchStart(on, at(100));
  for (const y of [110, 160, 220, 280]) fireEvent.touchMove(on, at(y));
  fireEvent.touchEnd(on, { touches: [] });
  await wait(700);
};
const answer = (id: string, authorId: string) => ({
  id, authorId, mediaType: 'photo', mediaUrl: `/media/${id}.jpg`, timestamp: 'now', visualReplies: [],
});

interface Page {
  page: string;
  open: () => Promise<void>;
  /** Something inside the list, where a finger would land */
  grab: () => Element;
  /** What happens on the server without a live event reaching this phone */
  change: () => void;
  shows: string | RegExp;
  without?: string;
  stays: string | RegExp;
}
const pages: Page[] = [
  {
    page: 'the feed', open: async () => {}, grab: () => screen.getByText('Newest thought'),
    change: () => (server.posts = [talk('p7', 'Brand new'), ...server.posts]), shows: 'Brand new', stays: 'Newest thought',
    without: 'bits, refresh',
  },
  {
    page: 'the circle', open: () => tap('Circle'), grab: () => screen.getByText('Add a Friend'),
    change: () => (server.circle = [...server.circle, person('lea', 'Lea Park')]), shows: 'Lea Park', stays: 'Kim',
    without: 'Circle, refresh',
  },
  {
    page: 'your own profile', open: async () => (await tap('Profile'), await tap(/^Talk/)), grab: () => screen.getByText('Activity'),
    change: () => (server.posts = [talk('p8', 'From my other phone', { authorId: 'sam', isOwnPost: true }), ...server.posts]),
    shows: 'From my other phone', stays: 'Activity', without: 'Sam, refresh',
  },
  {
    page: "a friend's profile", open: async () => (await tap('Circle'), await tap(/Kim/), await tap(/^Talk/)),
    grab: () => screen.getByText('Mutual Friends'),
    change: () => (server.posts = [talk('p8', 'Just now from Kim'), ...server.posts]),
    shows: 'Just now from Kim', stays: 'Second thought', without: 'Kim, refresh',
  },
  {
    page: 'comments', open: openComments, grab: () => screen.getByTestId('comment-list'),
    change: () => (server.comments.p3 = [{ id: 'c1', authorId: 'kim', type: 'text', text: 'One more thing', timestamp: 'now' }]),
    shows: 'One more thing', stays: /^Comments/, without: 'Comments, refresh',
  },
  {
    page: 'the answers to the Daily Prompt', open: () => tap('Open Daily Prompt'), grab: () => screen.getByAltText('Daily prompt moment'),
    change: () =>
      (server.prompt = { id: 'q1', question: 'What is in front of you?', windowMinutes: 10, secondsRemaining: 0, locked: false, answeredBy: ['kim'], responses: [answer('a1', 'kim'), answer('a2', 'sam')] }),
    shows: '1 / 2', stays: 'What is in front of you?', without: 'What is in front of you?, refresh',
  },
  {
    page: 'the activity list', open: async () => (await tap('Profile'), await tap('Activity')), grab: () => screen.getByText(/Nothing here yet|Kim commented/),
    change: () => (server.activity = [{ id: 'n1', kind: 'comment_reply', actorId: 'kim', body: 'Kim commented', url: '/post/p3', readAt: null, createdAt: 1 }]),
    shows: 'Kim commented', stays: 'Activity',
  },
];

describe('pulling down', () => {
  beforeEach(() => {
    server.prompt = { id: 'q1', question: 'What is in front of you?', windowMinutes: 10, secondsRemaining: 0, locked: false, answeredBy: ['kim'], responses: [answer('a1', 'kim')] };
  });

  it.each(pages)('loads $page again', async ({ open, grab, change, shows, stays }) => {
    await start();
    await open();
    expect(screen.queryByText(shows)).toBeNull();
    change();
    await pullDown(grab());
    expect(screen.getByText(shows)).toBeInTheDocument();
    expect(screen.getAllByText(stays).length).toBeGreaterThan(0);
    expect(screen.getByText('Up to date')).toBeInTheDocument();
  });

  it.each(pages)('leaves $page as it is without a connection, and says so', async ({ open, grab, stays }) => {
    await start();
    await open();
    server.offline = true;
    await pullDown(grab());
    expect(screen.getByText('No connection. Check your internet and try again.')).toBeInTheDocument();
    expect(screen.getAllByText(stays).length).toBeGreaterThan(0);
  });

  it.each(pages.filter((p) => p.without))('is not the only way on $page', async ({ open, change, shows, without }) => {
    await start();
    await open();
    change();
    await tap(without!);
    await wait(400);
    expect(screen.getByText(shows)).toBeInTheDocument();
  });

  it('keeps what is being typed below the comments', async () => {
    await start();
    await openComments();
    fireEvent.change(screen.getByPlaceholderText(/Add a comment/i), { target: { value: 'half a tho' } });
    await pullDown(screen.getByTestId('comment-list'));
    expect(screen.getByPlaceholderText(/Add a comment/i)).toHaveValue('half a tho');
  });
});

describe('comments that could not be loaded', () => {
  it('say so instead of "No comments yet", and can be tried again', async () => {
    await start();
    server.instead['/api/posts/p3/comments'] = { status: 500, body: { error: 'x' } };
    server.comments.p3 = [{ id: 'c1', authorId: 'kim', type: 'text', text: 'One more thing', timestamp: 'now' }];
    await openComments();
    expect(screen.getByText('Something went wrong. Please try again.')).toBeInTheDocument();
    expect(screen.queryByText(/No comments yet/i)).toBeNull();
    server.instead = {};
    await tap('Try again');
    expect(screen.getByText('One more thing')).toBeInTheDocument();
  });
});

describe('what is new', () => {
  it('is no longer new once it was opened from a notification, or the comments were', async () => {
    server.unread = 2;
    await start();
    expect(screen.getByRole('button', { name: 'Profile, 2 new' })).toBeInTheDocument();
    await openComments();
    expect(server.sent['/api/notifications/read']).toEqual({ postId: 'p3' });
    await tap('Close comments');
    expect(screen.getByRole('button', { name: 'Profile' })).toBeInTheDocument();
  });
});

describe('a friend who is gone', () => {
  beforeEach(() => {
    server.circle = [...server.circle, person('lea', 'Lea')];
    server.posts = [
      talk('p9', 'From Lea', { authorId: 'lea' }),
      talk('p8', 'Lea again', { authorId: 'lea', commentCount: 2 }),
      ...server.posts,
    ];
    server.comments.p8 = [
      { id: 'c1', authorId: 'kim', type: 'text', text: 'Kim was here', timestamp: 'now' },
      { id: 'c2', authorId: 'lea', type: 'text', text: 'Thanks', timestamp: 'now' },
    ];
  });
  const kimLeaves = async () => {
    server.circle = server.circle.filter((f) => f.id !== 'kim');
    server.posts = server.posts.filter((p) => p.authorId !== 'kim');
    server.comments.p8 = server.comments.p8.filter((c) => (c as { authorId: string }).authorId !== 'kim');
    happens('circle.disconnected', { userA: 'kim', userB: 'sam' });
    await wait(6000);
    await wait(400); // their row folds away
  };

  it('also leaves the comments that are open', async () => {
    await start();
    await tap('Share a new Bit'); // any sheet, to see that only theirs goes
    await tap('Cancel');
    await tap('2 comments');
    expect(screen.getByText('Kim was here')).toBeInTheDocument();
    await kimLeaves();
    expect(screen.queryByText('Kim was here')).toBeNull();
    expect(screen.getByText('Thanks')).toBeInTheDocument();
  });

  it('closes the comments of their own post', async () => {
    server.posts = server.posts.filter((p) => p.authorId === 'kim');
    await start();
    await openComments();
    expect(screen.getByTestId('comment-list')).toBeInTheDocument();
    await kimLeaves();
    expect(screen.queryByTestId('comment-list')).toBeNull();
    expect(within(document.body).getByText("You're all caught up")).toBeInTheDocument();
  });
});
