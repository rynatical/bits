// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bitsApi } from '../../src/api/client.ts';
import { ActivityBell, ActivitySheet } from '../../src/components/ActivitySheet.tsx';
import { ActivityItem, Friend } from '../../src/types.ts';
import { parseAppLink } from '../../src/utils/appLink.ts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const item = (id: string, more: Partial<ActivityItem>): ActivityItem => ({
  id,
  kind: 'comment_reply',
  actorId: 'ben',
  targetPostId: null,
  targetCommentId: null,
  targetResponseId: null,
  targetReplyId: null,
  title: 'bits',
  body: 'Ben Friend commented: "Hi"',
  url: '/post/post_1?comment=c1',
  readAt: null,
  createdAt: Date.now() - 5 * 60_000,
  ...more,
});
const ben = { id: 'ben', firstName: 'Ben', name: 'Ben Friend', handle: 'ben', initials: 'BF', avatarGradient: '#333' } as Friend;

describe('ActivityBell', () => {
  it('shows how many are new, and says it aloud', () => {
    const onClick = vi.fn();
    const { rerender } = render(<ActivityBell unread={0} onClick={onClick} />);
    const bell = screen.getByRole('button', { name: 'Activity' });
    expect(bell).toHaveTextContent(/^$/);
    rerender(<ActivityBell unread={3} onClick={onClick} />);
    expect(screen.getByRole('button', { name: 'Activity, 3 new' })).toHaveTextContent('3');
    rerender(<ActivityBell unread={12} onClick={onClick} />);
    expect(screen.getByRole('button', { name: 'Activity, 12 new' })).toHaveTextContent('9+');
    fireEvent.click(bell);
    expect(onClick).toHaveBeenCalled();
  });
});

describe('ActivitySheet', () => {
  const open = (notifications: ActivityItem[], unread = 1) => {
    const get = vi.spyOn(bitsApi, 'getActivity').mockResolvedValue({ unread, notifications });
    const markRead = vi.spyOn(bitsApi, 'markActivityRead').mockResolvedValue({ unread: 0 });
    const on = { onClose: vi.fn(), onOpen: vi.fn(), onUnreadChange: vi.fn() };
    render(<ActivitySheet friendsMap={{ ben }} {...on} />);
    return { get, markRead, ...on };
  };

  it('lists what happened, and a tap opens the right comment', async () => {
    const { onOpen, onClose } = open([
      item('n1', {}),
      item('n2', { kind: 'daily_prompt', actorId: null, url: '/prompt', body: 'Time to share', readAt: 5 }),
    ]);
    fireEvent.click(await screen.findByRole('button', { name: /Ben Friend commented: "Hi".*5m ago/ }));
    expect(onOpen).toHaveBeenCalledWith({ kind: 'post', postId: 'post_1', commentId: 'c1' });
    expect(onClose).toHaveBeenCalled();
    // Yesterday's "10 minutes left" would be wrong by now
    expect(screen.getByRole('button', { name: /The Daily Prompt was here/ })).toBeInTheDocument();
    expect(screen.queryByText(/Time to share/)).toBeNull();
  });

  it('marks everything as read once it is on screen, but still shows what was new', async () => {
    const { markRead, onUnreadChange } = open([item('n1', {}), item('n2', { readAt: 5 })]);
    await waitFor(() => expect(onUnreadChange).toHaveBeenCalledWith(0));
    expect(markRead).toHaveBeenCalledTimes(1);
    expect(markRead).toHaveBeenCalledWith({ all: true });
    expect(screen.getAllByText('New')).toHaveLength(1);
  });

  it('does not bother the server when nothing is new, and says when there is nothing at all', async () => {
    const { markRead } = open([], 0);
    expect(await screen.findByText('Nothing here yet')).toBeInTheDocument();
    expect(markRead).not.toHaveBeenCalled();
  });

  it('explains itself without a connection', async () => {
    const get = vi.spyOn(bitsApi, 'getActivity').mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<ActivitySheet friendsMap={{}} onClose={vi.fn()} onOpen={vi.fn()} onUnreadChange={vi.fn()} />);
    expect(await screen.findByText(/^No connection/)).toBeInTheDocument();
    expect(screen.queryByText('Nothing here yet')).toBeNull();
    get.mockResolvedValue({ unread: 0, notifications: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Nothing here yet')).toBeInTheDocument();
  });
});

describe('parseAppLink', () => {
  it.each([
    ['/post/post_12ab', { kind: 'post', postId: 'post_12ab' }],
    ['/post/post_12ab?comment=cmt_9', { kind: 'post', postId: 'post_12ab', commentId: 'cmt_9' }],
    ['/prompt', { kind: 'prompt' }],
    ['/friend/u_1', { kind: 'friend', friendId: 'u_1' }],
    ['https://bits.example/post/post_1', { kind: 'post', postId: 'post_1' }],
    ['/', null],
    ['/connect/abc', null],
    ['/post/', null],
    ['/post/../../etc', null],
    ['not a url %', null],
  ])('%s', (url, link) => {
    expect(parseAppLink(url)).toEqual(link);
  });
});
