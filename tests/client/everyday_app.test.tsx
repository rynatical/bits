// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitsApi } from '../../src/api/client.ts';
import { App } from '../../src/App.tsx';
import { clearDrafts } from '../../src/utils/drafts.ts';
import * as pushLink from '../../src/utils/pushLink.ts';
import { happens, installServer, lost, person, server, talk, wait } from './appServer.ts';

beforeAll(() => {
  vi.useFakeTimers();
  MotionGlobalConfig.skipAnimations = true;
});
afterAll(() => {
  vi.useRealTimers();
  MotionGlobalConfig.skipAnimations = false;
});

const mine = () => talk('p5', 'My own words', { authorId: 'sam' });
let link: ReturnType<typeof vi.spyOn>;
let remember: ReturnType<typeof vi.spyOn>;

const start = async () => {
  render(<App />);
  await wait(3000);
};
beforeEach(() => {
  window.localStorage.clear();
  clearDrafts();
  installServer();
  server.posts = [mine(), ...server.posts];
  link = vi.spyOn(pushLink, 'linkPushToSignIn').mockResolvedValue();
  remember = vi.spyOn(pushLink, 'rememberPushBeforeSignOut').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const tap = async (name: string | RegExp) => {
  fireEvent.click(screen.getAllByRole('button', { name }).at(-1)!);
  await wait(400);
};
const pushed = () => screen.queryAllByTestId('pushed-screen');
const calls = (start: string) => server.calls.filter((c) => c.startsWith(start));
const hold = async (name: RegExp) => {
  const button = screen.getByRole('button', { name });
  fireEvent.pointerDown(button, { pointerId: 1, isPrimary: true, button: 0, clientX: 150, clientY: 20 });
  await wait(2500);
};

describe('your own posts', () => {
  it('have a menu, and posts of friends have none', async () => {
    await start();
    expect(screen.getAllByRole('button', { name: 'Post options' })).toHaveLength(1);
  });

  it('go away everywhere once deleted, after a question', async () => {
    server.comments.p5 = ['c1', 'c2'].map((id) => ({ id, authorId: 'kim', type: 'text', text: 'Nice' }));
    await start();
    await tap('Post options');
    await tap('Delete Talk');
    expect(screen.getByText(/with its 2 comments/)).toBeInTheDocument();
    expect(calls('DELETE')).toEqual([]);
    await tap('Delete');
    expect(calls('DELETE')).toEqual(['DELETE /api/posts/p5']);
    expect(screen.queryByText('My own words')).toBeNull();
    expect(screen.getByText('Newest thought')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('close when they are deleted while open, and are gone from the profile and its count', async () => {
    await start();
    await tap('Profile');
    await tap('Talk (1)');
    await tap('Open: My own words');
    expect(pushed()).toHaveLength(1);
    await tap('Post options');
    await tap('Delete Talk');
    await tap('Delete');
    expect(pushed()).toHaveLength(0);
    expect(screen.queryByText('My own words')).toBeNull();
    expect(screen.getByRole('button', { name: 'Talk (0)' })).toBeInTheDocument();
  });

  it('show changed words at once, and that they were changed', async () => {
    await start();
    expect(screen.queryByText('Edited')).toBeNull();
    await tap('Post options');
    await tap('Edit text');
    fireEvent.change(screen.getByDisplayValue('My own words'), { target: { value: 'Better words' } });
    await tap('Save');
    expect(screen.getByText('Better words')).toBeInTheDocument();
    expect(screen.getByText('Edited')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('when your account is gone from this phone', () => {
  it('says that it was deleted', async () => {
    await start();
    await tap(/^Profile/);
    await tap('Preferences');
    await tap(/^Account/);
    await tap('Delete account');
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'my password' } });
    await hold(/^Hold to delete/);
    expect(screen.getByPlaceholderText('yourname')).toBeInTheDocument(); // the sign-in screen
    expect(screen.getByText('Your account was deleted')).toBeInTheDocument();
  });

  it('says so when you were signed out from another device', async () => {
    await start();
    server.signedIn = false;
    for (let i = 0; i < 100 && !screen.queryByPlaceholderText('yourname'); i++) await wait(200);
    expect(screen.getByPlaceholderText('yourname')).toBeInTheDocument();
    expect(screen.getByText('You were signed out')).toBeInTheDocument();
  });
});

describe('a video reply to a bit that was deleted', () => {
  it('says so, and is nothing to tap', async () => {
    server.posts = [
      talk('p6', '', {
        type: 'video-reply', videoUrl: '/media/v.mp4', mediaUrl: '/media/v.jpg',
        replyingTo: { authorId: 'kim', authorName: 'Kim', originalInCircle: true, originalDeleted: true },
      }),
    ];
    await start();
    expect(screen.getByText('Video reply to a deleted bit')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /reply to/i })).toBeNull();
  });
});

describe('a forgotten password', () => {
  it('says what else the code does, before it is used', async () => {
    server.signedIn = false;
    window.history.replaceState(null, '', '/signin');
    await start();
    await tap('Forgot password');
    expect(screen.getByText(/invite links you have shared stop working/i)).toBeInTheDocument();
  });
});

describe('public website and sign-up routing', () => {
  it('shows the welcome website at / when signed out and navigates cleanly to /signin and back', async () => {
    server.signedIn = false;
    window.history.replaceState(null, '', '/');
    await start();
    expect(screen.getByRole('heading', { name: /A calm supplement to daily life/i })).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('yourname')).toBeNull();

    // Tapping Sign In pushes /signin and shows AuthView
    fireEvent.click(screen.getAllByRole('button', { name: /^Sign In$/i })[0]);
    await wait(300);
    expect(window.location.pathname).toBe('/signin');
    expect(screen.getByPlaceholderText('yourname')).toBeInTheDocument();

    // Tapping About bits returns to / welcome website
    await tap('About bits');
    expect(window.location.pathname).toBe('/');
    expect(screen.getByRole('heading', { name: /A calm supplement to daily life/i })).toBeInTheDocument();
  });

  it('opens Sign Up directly at /signup when account creation is available', async () => {
    server.signedIn = false;
    server.instead['/healthz'] = { status: 200, body: { ok: true, firstAccount: true } };
    window.history.replaceState(null, '', '/signup');
    await start();
    expect(screen.getByLabelText('Display Name')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Create Account/i })).toBeInTheDocument();
  });

  it('lets a signed-in user preview the welcome site at /welcome and jump back into the app', async () => {
    window.history.replaceState(null, '', '/welcome');
    await start();
    expect(screen.getByRole('heading', { name: /A calm supplement to daily life/i })).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /Open bits/i })[0]);
    await wait(300);
    expect(window.location.pathname).toBe('/');
    expect(screen.getByRole('button', { name: 'Share a new Bit' })).toBeInTheDocument();
  });
});

describe('swiping horizontally between Feed, Circle, and Profile', () => {
  const swipe = async (fromX: number, toX: number, fromY = 300, toY = 304) => {
    const surface = screen.getByTestId('tab-swipe-surface');
    fireEvent.pointerDown(surface, { pointerId: 21, button: 0, clientX: fromX, clientY: fromY });
    fireEvent.pointerMove(surface, { pointerId: 21, clientX: (fromX + toX) / 2, clientY: (fromY + toY) / 2 });
    fireEvent.pointerMove(surface, { pointerId: 21, clientX: toX, clientY: toY });
    fireEvent.pointerUp(surface, { pointerId: 21, clientX: toX, clientY: toY });
    await wait(300);
  };

  it('swipes Feed -> Circle -> Profile and back, ignores vertical scrolls and open sheets', async () => {
    await start();
    // Feed has Comments on the right and no Video Reply button on the card itself
    expect(screen.queryByRole('button', { name: 'Video Reply' })).toBeNull();
    expect(screen.getAllByTestId('card-actions')[0]).toHaveClass('justify-end');

    // Vertical drag must NOT switch tabs
    await swipe(200, 210, 420, 180);
    expect(screen.getByRole('button', { name: 'Share a new Bit' })).toBeInTheDocument();

    // Swipe left: Feed -> Circle
    await swipe(300, 120);
    expect(screen.getByRole('heading', { name: /^Circle/ })).toBeInTheDocument();

    // Swipe left: Circle -> Profile (You)
    await swipe(300, 120);
    expect(screen.getByRole('button', { name: 'Preferences' })).toBeInTheDocument();

    // Swipe right: Profile -> Circle -> Feed
    await swipe(100, 290);
    expect(screen.getByRole('heading', { name: /^Circle/ })).toBeInTheDocument();
    await swipe(100, 290);
    expect(screen.getByRole('button', { name: 'Share a new Bit' })).toBeInTheDocument();

    // While Comments sheet is open, horizontal swipe must NOT switch underlying tabs
    fireEvent.click(screen.getAllByRole('button', { name: /comment/i })[0]);
    await wait(400);
    expect(screen.getByRole('dialog', { name: 'Comments' })).toBeInTheDocument();
    await swipe(300, 100);
    expect(screen.getByRole('dialog', { name: 'Comments' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /^Circle/ })).toBeNull();
  });
});

describe('the activity list', () => {
  beforeEach(() => {
    server.unread = 3;
    server.elsewhere = [talk('p9', 'An older thought')];
    server.activity = [
      { id: 'n1', kind: 'comment_reply', actorId: 'kim', body: 'Kim commented', url: '/post/p9', readAt: null, createdAt: 1 },
    ];
  });

  it('is announced by a dot on the Profile tab and a number in the profile, not in the feed', async () => {
    await start();
    const header = document.querySelector('header')!;
    expect(within(header).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
      'bits, refresh', 'Share a new Bit',
    ]);
    await tap('Profile, 3 new');
    const row = screen.getByRole('button', { name: 'Activity, 3 new' });
    // Above everything else in the profile
    expect(row.compareDocumentPosition(screen.getByRole('heading', { name: 'Sam, refresh' })) & 4).toBeTruthy();
    await tap('Activity, 3 new');
    expect(screen.getByText('Kim commented')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Profile' })).toBeInTheDocument(); // read now
  });

  it('opens what it is about, and Back leads to the list again, and from there to the profile', async () => {
    await start();
    await tap('Profile, 3 new');
    await tap('Activity, 3 new');
    await tap(/Kim commented/);
    expect(within(pushed()[0]).getByText('An older thought')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Activity' })).toBeNull();
    await tap('Back');
    expect(pushed()).toHaveLength(0);
    const list = screen.getByRole('dialog', { name: 'Activity' });
    expect(within(list).getByText(/Kim commented/)).toBeInTheDocument();
    await tap('Close');
    expect(screen.queryByRole('dialog', { name: 'Activity' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Activity' })).toBeInTheDocument();
  });

  it.each([
    ['a friend', '/friend/kim', () => tap('Back')],
    ['an answer to the Daily Prompt', '/prompt', () => tap('Close prompt viewer')],
  ])('also after %s', async (_what, url, goBack) => {
    server.prompt = {
      id: 'q1', question: 'What is in front of you?', windowMinutes: 10, secondsRemaining: 0, locked: false, answeredBy: ['kim'],
      responses: [{ id: 'a1', authorId: 'kim', mediaType: 'photo', mediaUrl: '/media/a1.jpg', timestamp: 'now', visualReplies: [] }],
    };
    server.activity = [{ ...server.activity[0], body: 'Look at this', url }];
    await start();
    await tap('Profile, 3 new');
    await tap('Activity, 3 new');
    await tap(/Look at this/);
    expect(screen.queryByRole('dialog', { name: 'Activity' })).toBeNull();
    await goBack();
    expect(screen.getByRole('dialog', { name: 'Activity' })).toBeInTheDocument();
  });

  it('keeps its number up to date while the app is open', async () => {
    await start();
    server.unread = 4;
    await wait(6000);
    expect(screen.getByRole('button', { name: 'Profile, 4 new' })).toBeInTheDocument();
  });
});

describe('friends', () => {
  it('can be removed from their profile, only by holding, and everything of theirs is gone at once', async () => {
    server.circle = [...server.circle, person('lea', 'Lea')];
    server.posts = [...server.posts, talk('p0', 'From Lea', { authorId: 'lea' })];
    await start();
    await tap('Circle');
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
    await tap(/Kim/);
    await tap('Options for Kim');
    await tap('Remove from circle');
    await hold(/Hold to remove Kim/);
    await wait(500);
    expect(calls('DELETE')).toEqual(['DELETE /api/circle/kim']);
    expect(pushed()).toHaveLength(0);
    expect(screen.getByRole('heading', { name: 'Circle, refresh' })).toBeInTheDocument();
    expect(screen.getByText('Kim is no longer in your circle')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Kim/ })).toBeNull();
    await tap('Feed');
    expect(screen.queryByText('Newest thought')).toBeNull();
    expect(screen.getByText('From Lea')).toBeInTheDocument();
  });

  it('take everything along the moment they are removed, also when nothing can be loaded just then', async () => {
    server.circle = [...server.circle, person('lea', 'Lea')];
    server.posts = [talk('p9', 'From Lea', { authorId: 'lea' }), ...server.posts];
    await start();
    await tap('Circle');
    await tap(/Kim/);
    await tap('Options for Kim');
    await tap('Remove from circle');
    server.onTheWay = (call) => (call.startsWith('GET') ? { there: lost() } : undefined);
    await hold(/Hold to remove Kim/);
    await wait(500);
    await tap('Feed');
    expect(screen.queryByText('Newest thought')).toBeNull();
    expect(screen.getByText('From Lea')).toBeInTheDocument();
    expect(screen.getByText('1/2')).toBeInTheDocument(); // no empty pages where Kim's were
  });

  it('who remove you are gone quietly, also while you look at their profile', async () => {
    await start();
    await tap('Circle');
    await tap(/Kim/);
    server.circle = [];
    happens('circle.disconnected', { userA: 'kim', userB: 'sam' });
    await wait(6000);
    expect(pushed()).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /Kim/ })).toBeNull();
    expect(screen.queryByText(/no longer|removed/)).toBeNull();
  });

  it('show a new name as soon as they change it', async () => {
    await start();
    await tap('Circle');
    server.circle = [{ ...person('kim', 'Kimberly') }];
    happens('profile.updated', { userId: 'kim' });
    await wait(6000);
    expect(screen.getByText('Kimberly')).toBeInTheDocument();
  });

  it('are invited with one link that is used again, and open links can be seen', async () => {
    await start();
    await tap('Circle');
    await tap(/Add a Friend/);
    expect(server.sent['/api/nfc/invites']).toMatchObject({ reuse: true });
    const lastDay = new Date(server.invites[0].expiresAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
    expect(screen.getByText(new RegExp(`It works until ${lastDay}`))).toBeInTheDocument();
    await tap('Close');
    await tap('Open invites');
    expect(screen.getAllByText(/Not used yet/)).toHaveLength(1);
  });
});

describe('your account', () => {
  const openAccount = async () => {
    await tap('Profile');
    await tap('Preferences');
    await tap(/^Account/);
  };

  it('is found in Preferences, and a new name shows everywhere at once', async () => {
    await start();
    await openAccount();
    await tap(/^Name/);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Samantha Lee' } });
    await tap('Save');
    expect(screen.getByText('Name changed')).toBeInTheDocument();
    await tap('Close');
    await tap('Close');
    expect(screen.getByRole('heading', { name: 'Samantha Lee, refresh' })).toBeInTheDocument();
  });

  it('says before a new password which invites stop working, and who waits with them', async () => {
    const invite = { label: 'Invite link', createdAt: Date.now(), expiresAt: Date.now() + 86_400_000 };
    server.invites = [{ ...invite, code: 'c1', waiting: 1 }, { ...invite, code: 'c2' }];
    await start();
    await openAccount();
    await tap('Password');
    expect(screen.getByText(/your 2 open invites stop working\. 1 person is waiting to join with them/)).toBeInTheDocument();
  });

  it('ends on the sign-in screen once it is deleted', async () => {
    await start();
    await openAccount();
    await tap('Delete account');
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'a long password' } });
    const next = screen.queryByRole('button', { name: 'Continue' });
    if (next) await tap('Continue');
    await hold(/Hold to delete/);
    await wait(500);
    expect(calls('POST /api/account/delete')).toHaveLength(1);
    expect(screen.queryByText('My own words')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getAllByRole('button', { name: /Sign in/i }).length).toBeGreaterThan(0);
  });

  it('keeps notifications with the person who is signed in', async () => {
    await start();
    expect(link).toHaveBeenCalledWith('sam');
    expect(link).toHaveBeenCalledTimes(1);
    await tap('Profile');
    await tap('Preferences');
    const before = remember.mock.invocationCallOrder.length;
    await tap('Sign Out');
    expect(before).toBe(0);
    expect(remember).toHaveBeenCalledWith('sam');
  });

  it('asks for its notifications again after a new password, which can have ended them, without being opened anew', async () => {
    await start();
    link.mockClear();
    await bitsApi.changePassword('not it', 'A new one 1').catch(() => {});
    expect(link).not.toHaveBeenCalled();
    await bitsApi.changePassword(server.password, 'A new one 1');
    expect(link.mock.calls).toEqual([['sam']]);
  });

  it('turns new-post notifications off for everybody', async () => {
    await start();
    await tap('Profile');
    await tap('Preferences');
    fireEvent.click(screen.getByRole('switch', { name: /New posts from friends/ }));
    await wait(400);
    expect(server.sent['/api/notifications/prefs']).toEqual({ newPosts: false });
  });
});

describe('the Daily Prompt', () => {
  const answer = (id: string, authorId: string, visualReplies: unknown[] = []) => ({
    id, authorId, mediaType: 'photo', mediaUrl: `/media/${id}.jpg`, timestamp: 'now', visualReplies,
  });
  const prompt = (secondsRemaining: number, ...responses: unknown[]) => ({
    id: 'q1', question: 'What is in front of you?', windowMinutes: 10, secondsRemaining, responses,
    locked: false, answeredBy: ['kim'],
  });

  it('lets you delete your answer and answer again while the time runs', async () => {
    server.prompt = prompt(400, answer('a2', 'sam'), answer('a1', 'kim'));
    await start();
    await tap('Open Daily Prompt');
    await tap('Answer options');
    await tap('Delete answer');
    server.prompt = { ...prompt(400), locked: true };
    await tap('Delete');
    expect(calls('DELETE')).toEqual(['DELETE /api/prompt/responses/a2']);
    expect(screen.getByRole('button', { name: /Capture Now/ })).toBeInTheDocument();
    expect(screen.queryByAltText('Daily prompt moment')).toBeNull(); // friends' answers are locked again
  });

  it('lets you delete your reply, and only yours', async () => {
    const reply = (id: string, authorId: string) => ({
      id, authorId, mediaType: 'photo', mediaUrl: `/media/${id}.jpg`, timestamp: 'now',
    });
    server.prompt = prompt(0, answer('a1', 'kim', [reply('v1', 'sam'), reply('v2', 'kim')]));
    await start();
    await tap('Open Daily Prompt');
    expect(screen.queryByRole('button', { name: 'Answer options' })).toBeNull();
    await tap(/Reply from Kim/);
    expect(screen.queryByRole('button', { name: 'Reply options' })).toBeNull();
    await tap('Close reply');
    await tap(/Your reply/);
    await tap('Reply options');
    await tap('Delete reply');
    server.prompt = prompt(0, answer('a1', 'kim', [reply('v2', 'kim')]));
    await tap('Delete');
    expect(calls('DELETE')).toEqual(['DELETE /api/prompt/replies/v1']);
    expect(screen.queryByRole('button', { name: /Your reply/ })).toBeNull();
    expect(screen.queryByText('Your reply')).toBeNull();
    expect(screen.getByRole('button', { name: /Reply from Kim/ })).toBeInTheDocument();
  });
});
