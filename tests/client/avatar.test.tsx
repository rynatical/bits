// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitsApi } from '../../src/api/client.ts';
import { Avatar } from '../../src/components/Avatar.tsx';
import { FeedCard } from '../../src/components/FeedCard.tsx';
import { NfcInviteView } from '../../src/components/NfcInviteView.tsx';
import { ProfileView } from '../../src/components/ProfileView.tsx';
import { FeedPost, Friend } from '../../src/types.ts';

const MAYA: Friend = {
  id: 'maya',
  handle: 'maya',
  name: 'Maya Lin',
  firstName: 'Maya',
  initials: 'ML',
  bio: '',
  avatarGradient: '#333',
  metViaNfcDate: 'Oct',
  metContext: '',
  mutualFriendIds: [],
};
const WITH_PICTURE: Friend = { ...MAYA, avatarUrl: '/media/one.jpg' };

const picture = (root: ParentNode) => root.querySelector('img');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Avatar', () => {
  it('shows only initials when there is no picture', () => {
    const { container } = render(<Avatar friend={MAYA} />);

    expect(screen.getByText('ML')).toBeInTheDocument();
    expect(picture(container)).toBeNull();
  });

  it('puts the picture over the initials, so they show while it loads', () => {
    const { container } = render(<Avatar friend={WITH_PICTURE} />);

    expect(picture(container)).toHaveAttribute('src', '/media/one.jpg');
    expect(screen.getByText('ML')).toBeInTheDocument();
  });

  it('falls back to initials when the picture cannot load, and tries again when it changes', () => {
    const { container, rerender } = render(<Avatar friend={WITH_PICTURE} />);

    fireEvent.error(picture(container)!);
    expect(picture(container)).toBeNull();

    rerender(<Avatar friend={{ ...MAYA, avatarUrl: '/media/two.jpg' }} />);
    expect(picture(container)).toHaveAttribute('src', '/media/two.jpg');
  });

  describe('that could not load', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());
    const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

    it('tries again after a while, less and less often, and shows initials in between', async () => {
      const { container } = render(<Avatar friend={WITH_PICTURE} />);
      const tries: number[] = [];
      const begin = Date.now();
      for (let second = 0; second < 1800; second++) {
        if (picture(container)) {
          tries.push(Math.round((Date.now() - begin) / 1000));
          fireEvent.error(picture(container)!);
          expect(picture(container)).toBeNull();
          expect(screen.getByText('ML')).toBeInTheDocument();
        }
        await wait(1000);
      }
      const pauses = tries.slice(1).map((at, i) => at - tries[i]);
      expect(pauses[0]).toBeLessThanOrEqual(15);
      expect(pauses).toEqual([...pauses].sort((a, b) => a - b));
      expect(pauses.at(-1)).toBeLessThanOrEqual(300); // and never gives up
      expect(tries.length).toBeLessThan(12);

      await wait(300_000);
      expect(picture(container)).toHaveAttribute('src', '/media/one.jpg');
      await wait(3_600_000);
      expect(picture(container)).toHaveAttribute('src', '/media/one.jpg'); // it loaded this time, so it stays
    });

    it('tries again as soon as the connection is back', async () => {
      const { container } = render(<Avatar friend={WITH_PICTURE} />);
      fireEvent.error(picture(container)!);
      await wait(1000);
      expect(picture(container)).toBeNull();
      fireEvent(window, new Event('online'));
      expect(picture(container)).toHaveAttribute('src', '/media/one.jpg');
    });

    it('does not wait with another picture', async () => {
      const { container, rerender } = render(<Avatar friend={WITH_PICTURE} />);
      fireEvent.error(picture(container)!);
      rerender(<Avatar friend={{ ...MAYA, avatarUrl: '/media/two.jpg' }} />);
      const second = picture(container);
      await wait(600_000);
      expect(picture(container)).toBe(second); // left alone by the waiting for the first one
      rerender(<Avatar friend={MAYA} />);
      await wait(600_000);
      expect(picture(container)).toBeNull();
    });
  });
});

describe('Where the picture can be changed and seen', () => {
  it.each(['discussion', 'photo'] as const)('only adds a picture to the author on a post (%s), and moves nothing', (type) => {
    const post: FeedPost = { id: 'p', authorId: 'maya', type, text: 'Hi', mediaUrl: '/media/post.jpg', timestamp: 'now', replies: [] };
    const header = (author: Friend) => {
      const card = <FeedCard post={post} friendsMap={{ maya: author }} isActive dockVisible onSelectFriend={vi.fn()} onOpenComments={vi.fn()} onStartVideoReply={vi.fn()} onShowToast={vi.fn()} />;
      const { unmount } = render(card);
      const found = screen.getByTestId('card-header').cloneNode(true) as HTMLElement;
      unmount();
      return found;
    };
    const withPicture = header(WITH_PICTURE);
    expect(picture(withPicture)).toHaveAttribute('src', '/media/one.jpg');
    expect(picture(withPicture)).toHaveClass('absolute', 'inset-0'); // takes no room of its own
    picture(withPicture)!.remove();
    expect(withPicture.outerHTML).toBe(header(MAYA).outerHTML);
  });

  const profile = (isOwnProfile: boolean, onEditAvatar = vi.fn()) => {
    vi.spyOn(bitsApi, 'getPostsBy').mockReturnValue(new Promise(() => {})); // their posts are not the point here
    render(
      <ProfileView
        profile={WITH_PICTURE}
        friendsMap={{ maya: WITH_PICTURE }}
        isOwnProfile={isOwnProfile}
        onEditAvatar={onEditAvatar}
        onSelectFriend={vi.fn()}
        onShowToast={vi.fn()}
      />
    );
    return onEditAvatar;
  };

  it('opens the choices from your own profile only', () => {
    const onEditAvatar = profile(true);
    fireEvent.click(screen.getByRole('button', { name: 'Change your profile picture' }));
    expect(onEditAvatar).toHaveBeenCalledOnce();
    cleanup();

    profile(false);
    expect(screen.queryByRole('button', { name: /profile picture/ })).toBeNull();
  });

  it.each(['sam', null])('shows the inviter on the invite page (signed in: %s)', async (myId) => {
    const avatarUrl = '/api/nfc/invites/abc/avatar';
    vi.spyOn(bitsApi, 'previewNfcInvite').mockResolvedValue({
      code: 'abc',
      label: '',
      inviter: { id: 'maya', handle: 'maya', displayName: 'Maya', initials: 'ML', avatarGradient: '#333', avatarUrl },
    });
    const { container } = render(
      <NfcInviteView
        code="abc"
        accentColor="#fff"
        myId={myId}
        isFriend={() => false}
        onProceedToSignup={vi.fn()}
        onConnected={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    await screen.findByText('ML');
    expect(picture(container)).toHaveAttribute('src', avatarUrl);
    fireEvent.error(picture(container)!);
    expect(picture(container)).toBeNull();
    expect(screen.getByText('ML')).toBeInTheDocument();
  });
});
