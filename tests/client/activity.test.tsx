// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bitsApi } from '../../src/api/client.ts';
import { ActivityRow, ActivitySheet, UnreadDot } from '../../src/components/ActivitySheet.tsx';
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

describe('finding the activity list', () => {
  it('is a row on your profile that shows how many are new', () => {
    const onClick = vi.fn();
    const { rerender } = render(<ActivityRow unread={0} onClick={onClick} />);
    expect(screen.getByRole('button', { name: 'Activity' })).toHaveTextContent(/^Activity$/);
    rerender(<ActivityRow unread={3} onClick={onClick} />);
    expect(screen.getByRole('button', { name: 'Activity, 3 new' })).toHaveTextContent(/3/);
    rerender(<ActivityRow unread={120} onClick={onClick} />);
    const row = screen.getByRole('button', { name: 'Activity, 120 new' });
    expect(row).toHaveTextContent(/99\+/);
    fireEvent.click(row);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('puts a dot on the Profile tab only while something is unread', () => {
    const { container, rerender } = render(<UnreadDot unread={0} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<UnreadDot unread={2} />);
    expect(container).not.toBeEmptyDOMElement();
    expect(container).toHaveTextContent(/^$/);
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
    ['/prompt?answer=pr_1&reply=pvr_2', { kind: 'prompt', answerId: 'pr_1', replyId: 'pvr_2' }],
    ['/prompt?answer=../x', { kind: 'prompt' }],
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
