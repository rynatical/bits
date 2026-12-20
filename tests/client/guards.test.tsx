// @vitest-environment jsdom
import React, { act } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/App.tsx';
import { clearDrafts } from '../../src/utils/drafts.ts';
import { happens, installServer, server, talk, wait } from './appServer.ts';

/** Things no server of ours sends: whatever breaks in one place must not take the rest along. */
const brokenTalk = (id: string) => talk(id, { not: 'words' } as never);

const tap = async (name: string | RegExp, inside: HTMLElement = document.body) => {
  fireEvent.click(within(inside).getAllByRole('button', { name }).at(-1)!);
  await wait(400);
};
const openComments = async () => {
  fireEvent.click(screen.getAllByRole('button', { name: /comment/i })[0]);
  await wait(400);
};
const pushed = () => screen.queryAllByTestId('pushed-screen');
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
  clearDrafts();
  installServer();
  vi.spyOn(console, 'error').mockImplementation(() => {}); // React reports what it caught
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('when one thing cannot be drawn', () => {
  it('leaves the other cards of the feed alone', async () => {
    server.posts = [brokenTalk('p4'), ...server.posts];
    await start();
    expect(screen.getByText("This post can't be shown right now.")).toBeInTheDocument();
    expect(screen.getByText('Newest thought')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Share a new Bit' })).toBeInTheDocument();

    server.posts[0] = talk('p4', 'In order again');
    happens('post.updated', { postId: 'p4', authorId: 'kim' });
    await wait(6000);
    expect(screen.getByText('In order again')).toBeInTheDocument();
    expect(screen.queryByText("This post can't be shown right now.")).toBeNull();
  });

  it('leaves the way back from an opened post', async () => {
    server.elsewhere = [talk('p9', 'An older thought')];
    await start();
    await tap('Circle');
    await tap(/Kim/);
    await tap(/^Talk/, pushed()[0]);
    server.elsewhere = [brokenTalk('p9')];
    await tap('Open: An older thought', pushed()[0]);
    expect(within(pushed()[1]).getByText("This post can't be shown right now.")).toBeInTheDocument();
    await tap('Back', pushed()[1]);
    expect(pushed()).toHaveLength(1);
    expect(within(pushed()[0]).getByText("This post can't be shown right now.")).toBeInTheDocument();
    expect(within(pushed()[0]).getByRole('button', { name: 'Open: Newest thought' })).toBeInTheDocument();
  });

  it('leaves the other pictures of a profile', async () => {
    server.elsewhere = [
      talk('p9', '', { type: 'photo', text: undefined, mediaUrl: '/media/p9.jpg', caption: { not: 'words' } as never }),
      talk('p8', '', { type: 'photo', text: undefined, mediaUrl: '/media/p8.jpg', caption: 'Low tide' }),
    ];
    await start();
    await tap('Circle');
    await tap(/Kim/);
    expect(within(pushed()[0]).getByRole('button', { name: /Low tide/ })).toBeInTheDocument();
    expect(within(pushed()[0]).getByText("This post can't be shown right now.")).toBeInTheDocument();
  });

  it('leaves the way back from a profile', async () => {
    server.circle = server.circle.map((f) => ({ ...f, bio: {} as never }));
    await start();
    await tap('Circle');
    await tap(/Kim/);
    expect(within(pushed()[0]).getByText("This page can't be shown right now.")).toBeInTheDocument();
    await tap('Back', pushed()[0]);
    expect(pushed()).toHaveLength(0);
    expect(screen.getByRole('heading', { name: 'Circle, refresh' })).toBeInTheDocument();
  });

  it('leaves the feed under a sheet, and opens the sheet again with what was typed in it', async () => {
    await start();
    await openComments();
    fireEvent.change(screen.getByPlaceholderText(/Add a comment/i), { target: { value: 'Half a thought' } });
    server.comments.p3 = [{ id: 'c1', authorId: 'kim', type: 'text', text: { not: 'words' }, timestamp: 'now' }];
    server.posts[0] = { ...server.posts[0], commentCount: 1 };
    happens('post.comments', { postId: 'p3', authorId: 'kim' });
    await wait(6000);
    expect(screen.getByText("This can't be shown right now. Everything else still works.")).toBeInTheDocument();
    expect(screen.getByText('Newest thought')).toBeInTheDocument();

    server.comments.p3 = [];
    await tap('Close');
    expect(screen.queryByText(/can't be shown/)).toBeNull();
    await openComments();
    expect(screen.getByPlaceholderText(/Add a comment/i)).toHaveValue('Half a thought');
  });
});

describe('when the app itself fails', () => {
  const boom = vi.fn();
  const reload = vi.fn();
  beforeEach(async () => {
    vi.resetModules();
    vi.doMock('../../src/App', () => ({
      App: () => {
        boom();
        return <p>All is well</p>;
      },
    }));
    document.body.innerHTML = '<div id="root"></div>';
    vi.stubGlobal('location', { ...window.location, reload });
  });
  afterEach(() => {
    vi.doUnmock('../../src/App');
    boom.mockReset();
    reload.mockReset();
    document.body.innerHTML = '';
  });

  it('says so in plain words and starts again, first without losing what was typed', async () => {
    boom.mockImplementation(() => {
      throw new TypeError("Cannot read properties of undefined (reading 'map')");
    });
    await act(async () => void (await import('../../src/main.tsx')));
    expect(screen.getByText('Something went wrong')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/undefined|TypeError|map/);
    await tap('Reload');
    expect(reload).not.toHaveBeenCalled(); // drafts live as long as the page does
    await tap('Reload');
    expect(reload).toHaveBeenCalledTimes(1);

    boom.mockImplementation(() => {});
  });

  it('is back after one tap when the fault has passed', async () => {
    boom.mockImplementation(() => {
      throw new Error('once');
    });
    await act(async () => void (await import('../../src/main.tsx')));
    boom.mockImplementation(() => {});
    await tap('Reload');
    expect(screen.getByText('All is well')).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });
});
