// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/App.tsx';
import { installServer, person, server, wait } from './appServer.ts';

const FACE = '/media/kim-face.jpg';
const NOW = new Date('2026-05-04T12:00:00Z');

beforeAll(() => {
  vi.useFakeTimers();
  MotionGlobalConfig.skipAnimations = true;
});
afterAll(() => {
  vi.useRealTimers();
  MotionGlobalConfig.skipAnimations = false;
});
beforeEach(() => {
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
const sheet = (name: string | RegExp) => screen.getByRole('dialog', { name });
const comments = async () => {
  fireEvent.click(screen.getAllByRole('button', { name: /comment/i })[0]);
  await wait(400);
  return sheet('Comments');
};

/** Every place in the app that shows Kim, and how many times she is in it. */
const PLACES: Record<string, [times: number, go: () => Promise<HTMLElement>]> = {
  'a post in the feed': [1, async () => screen.getAllByTestId('card-header')[0]],
  Circle: [
    1,
    async () => {
      await tap('Profile');
      await tap('Circle');
      return screen.getByRole('button', { name: /Kim.*@kim/ });
    },
  ],
  'her profile': [
    1,
    async () => {
      await tap('View Kim');
      return within(screen.getByTestId('pushed-screen')).getAllByText('KI')[0].parentElement!.parentElement!;
    },
  ],
  'the friends you share with somebody': [
    1,
    async () => {
      await tap('Profile');
      await tap('Circle');
      await tap(/Lea.*mutual/);
      return within(screen.getByTestId('pushed-screen')).getByRole('button', { name: /Kim/ });
    },
  ],
  'the sheet for removing her': [
    1,
    async () => {
      await tap('View Kim');
      await tap(/options/i);
      await tap('Remove from circle');
      return sheet(/Remove Kim/);
    },
  ],
  'a comment and an answer below it': [
    2,
    async () => {
      const found = await comments();
      return within(found).getByTestId('comment-list');
    },
  ],
  'the names offered after an @': [
    1,
    async () => {
      const found = await comments();
      fireEvent.change(within(found).getByPlaceholderText(/Add a comment/i), { target: { value: 'Hi @ki' } });
      await wait(200);
      return within(found).getByRole('button', { name: /@kim/ });
    },
  ],
  'the activity list': [
    1,
    async () => {
      await tap(/^Activity/);
      return screen.getByTestId('activity-tab');
    },
  ],
  'an answer to the Daily Prompt': [
    1,
    async () => {
      await tap('Open Daily Prompt');
      return screen.getAllByRole('button', { name: 'View Kim' }).at(-1)!.parentElement!;
    },
  ],
  'a reply to an answer, opened': [
    1,
    async () => {
      await tap('Open Daily Prompt');
      await tap(/reply from|Kim's reply|View reply/i);
      return screen.getByText("Kim's reply").parentElement!.parentElement!;
    },
  ],
  'the friends whose new posts you turned off': [
    1,
    async () => {
      await tap(/^Profile/);
      await tap('Preferences');
      return screen.getByRole('button', { name: 'Turn on for Kim' }).parentElement!;
    },
  ],
};

/** Goes to a place in a fresh app and returns what it looks like there. */
async function look(place: string, avatarUrl?: string): Promise<HTMLElement> {
  vi.setSystemTime(NOW);
  window.localStorage.clear();
  installServer();
  const kim = { ...person('kim', 'Kim'), avatarUrl };
  server.circle = [kim, person('lea', 'Lea')];
  server.instead['/api/circle'] = {
    status: 200,
    body: {
      friends: server.circle.map((f) => ({ ...f, metContext: '', metViaNfcDate: 'May 1', mutualFriendIds: f.id === 'lea' ? ['kim'] : [] })),
    },
  };
  server.instead['/api/notifications/prefs'] = { status: 200, body: { prefs: server.prefs, postsOffFor: ['kim'] } };
  server.comments.p3 = [
    { id: 'c1', authorId: 'kim', type: 'text', text: 'Hello' },
    { id: 'c2', authorId: 'kim', type: 'text', text: 'And again', replyToCommentId: 'c1' },
  ];
  server.activity = [{ id: 'n1', kind: 'comment_reply', actorId: 'kim', body: 'Kim commented: "Hello"', url: '/post/p3', createdAt: Date.now() - 1000 }];
  const reply = { id: 'v1', authorId: 'kim', mediaType: 'photo', mediaUrl: '/media/v1.jpg' };
  server.prompt = {
    id: 'q1', question: 'What now?', windowMinutes: 10, secondsRemaining: 0,
    responses: [{ id: 'a1', authorId: 'kim', mediaType: 'photo', mediaUrl: '/media/a1.jpg', visualReplies: [reply] }],
  };
  const { unmount } = render(<App />);
  await wait(3000);
  const found = (await PLACES[place][1]()).cloneNode(true) as HTMLElement;
  unmount();
  vi.unstubAllGlobals();
  return found;
}
const faces = (place: HTMLElement) => [...place.querySelectorAll<HTMLImageElement>(`img[src="${FACE}"]`)];

describe('the profile picture of a friend', () => {
  it.each(Object.keys(PLACES))('is there, and changes the size and place of nothing: %s', async (place) => {
    const without = await look(place);
    const withFace = await look(place, FACE);
    expect(faces(without)).toEqual([]);
    expect(faces(withFace)).toHaveLength(PLACES[place][0]);
    for (const face of faces(withFace)) {
      expect(face).toHaveClass('absolute', 'inset-0', 'w-full', 'h-full', 'object-cover');
      expect(face.parentElement).toHaveClass('relative', 'shrink-0', 'overflow-hidden');
      expect(face.parentElement).toHaveTextContent('KI'); // what shows until it has loaded
      face.remove();
    }
    expect(withFace.outerHTML).toBe(without.outerHTML);
  });
});
