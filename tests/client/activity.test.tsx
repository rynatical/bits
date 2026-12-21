// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bitsApi } from '../../src/api/client.ts';
import { UnreadDot } from '../../src/components/ActivitySheet.tsx';
import { ActivityTab } from '../../src/components/ActivityTab.tsx';
import { ActivityItem, ActivityTimelineEntry, Friend } from '../../src/types.ts';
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
const you = { id: 'me', firstName: 'Ryan', name: 'Ryan', handle: 'ryan', initials: 'RY', avatarGradient: '#57704f', isYou: true } as Friend;

describe('unread red dot indicator', () => {
  it('shows a red dot on the Activity tab only while something is unread', () => {
    const { container, rerender } = render(<UnreadDot unread={0} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<UnreadDot unread={2} />);
    expect(container).not.toBeEmptyDOMElement();
    expect(container).toHaveTextContent(/^$/);
  });
});

describe('ActivityTab (chronological group-chat view)', () => {
  const open = (
    payload: { notifications?: ActivityItem[]; timeline?: ActivityTimelineEntry[]; unread?: number }
  ) => {
    const unread = payload.unread ?? 1;
    const notifications = payload.notifications ?? [];
    const get = vi.spyOn(bitsApi, 'getActivity').mockResolvedValue({
      unread,
      notifications,
      timeline: payload.timeline,
    });
    const markRead = vi.spyOn(bitsApi, 'markActivityRead').mockResolvedValue({ unread: 0 });
    const on = { onOpen: vi.fn(), onUnreadChange: vi.fn() };
    render(<ActivityTab friendsMap={{ ben, me: you }} {...on} />);
    return { get, markRead, ...on };
  };

  it('renders friend posts on the left, your posts on the right, and iMessage-style comment replies chronologically', async () => {
    const now = Date.now();
    const timeline: ActivityTimelineEntry[] = [
      {
        kind: 'post',
        id: 'tl_post_p1',
        postId: 'p1',
        authorId: 'ben',
        isYou: false,
        postType: 'video',
        mediaUrl: '/media/p1.jpg',
        videoUrl: '/media/p1.mp4',
        durationSec: 12,
        caption: 'Evening bike ride',
        commentCount: 1,
        url: '/post/p1',
        createdAt: now - 20 * 60_000,
        isUnread: false,
      },
      {
        kind: 'post',
        id: 'tl_post_p2',
        postId: 'p2',
        authorId: 'me',
        isYou: true,
        postType: 'discussion',
        text: 'Anyone grabbing coffee?',
        commentCount: 1,
        url: '/post/p2',
        createdAt: now - 10 * 60_000,
        isUnread: false,
      },
      {
        kind: 'comment',
        id: 'tl_cmt_c1',
        commentId: 'c1',
        postId: 'p2',
        authorId: 'ben',
        isYou: false,
        commentType: 'text',
        text: 'Be there in five!',
        target: {
          postId: 'p2',
          postAuthorId: 'me',
          postType: 'discussion',
          snippet: 'Anyone grabbing coffee?',
        },
        url: '/post/p2?comment=c1',
        createdAt: now - 2 * 60_000,
        isUnread: true,
      },
      {
        kind: 'system',
        id: 'tl_sys_prompt',
        eventKind: 'daily_prompt',
        body: 'The Daily Prompt was here',
        url: '/prompt',
        createdAt: now - 60_000,
        isUnread: false,
      },
    ];

    const { onOpen, markRead, onUnreadChange } = open({ timeline, unread: 1 });

    const benPost = await screen.findByTestId('activity-post-p1');
    const myPost = screen.getByTestId('activity-post-p2');
    const benReply = screen.getByTestId('activity-comment-c1');

    // Friends on left, you on right
    expect(benPost.getAttribute('data-side')).toBe('left');
    expect(myPost.getAttribute('data-side')).toBe('right');
    expect(benReply.getAttribute('data-side')).toBe('left');

    // Strictly chronological order in DOM (oldest top -> newest bottom)
    expect(benPost.compareDocumentPosition(myPost) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(myPost.compareDocumentPosition(benReply) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // iMessage-style quoted reply reference & unread divider
    expect(screen.getByText('Replied to your bit')).toBeInTheDocument();
    expect(screen.getByText('Be there in five!')).toBeInTheDocument();
    expect(screen.getByTestId('activity-unread-divider')).toHaveTextContent('New');

    // Marks read once shown
    await waitFor(() => expect(onUnreadChange).toHaveBeenCalledWith(0));
    expect(markRead).toHaveBeenCalledWith({ all: true });

    // Tapping a comment reply opens that post's comments at that comment; tapping a post opens the post
    fireEvent.click(screen.getByText('Be there in five!'));
    expect(onOpen).toHaveBeenCalledWith({ kind: 'post', postId: 'p2', commentId: 'c1' });

    fireEvent.click(screen.getByText('Evening bike ride'));
    expect(onOpen).toHaveBeenCalledWith({ kind: 'post', postId: 'p1' });

    fireEvent.click(screen.getByText('The Daily Prompt was here'));
    expect(onOpen).toHaveBeenCalledWith({ kind: 'prompt' });
  });

  it('falls back cleanly when only legacy notifications are returned', async () => {
    const { onOpen } = open({
      unread: 1,
      notifications: [
        item('n1', {}),
        item('n2', { kind: 'daily_prompt', actorId: null, url: '/prompt', body: 'Time to share', readAt: 5 }),
      ],
    });
    fireEvent.click(await screen.findByText('Ben Friend commented: "Hi"'));
    expect(onOpen).toHaveBeenCalledWith({ kind: 'post', postId: 'post_1', commentId: 'c1' });
    expect(screen.getByText('The Daily Prompt was here')).toBeInTheDocument();
    expect(screen.queryByText(/Time to share/)).toBeNull();
  });

  it('does not bother the server when nothing is new, and says when there is nothing at all', async () => {
    const { markRead } = open({ notifications: [], timeline: [], unread: 0 });
    expect(await screen.findByText('Nothing here yet')).toBeInTheDocument();
    expect(markRead).not.toHaveBeenCalled();
  });

  it('explains itself without a connection and recovers on Try again', async () => {
    const get = vi.spyOn(bitsApi, 'getActivity').mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<ActivityTab friendsMap={{}} onOpen={vi.fn()} onUnreadChange={vi.fn()} />);
    expect(await screen.findByText(/^No connection/)).toBeInTheDocument();
    expect(screen.queryByText('Nothing here yet')).toBeNull();
    get.mockResolvedValue({ unread: 0, notifications: [], timeline: [] });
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
