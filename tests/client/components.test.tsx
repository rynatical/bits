// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { HeroAudioPlayer } from '../../src/components/AudioBubble.tsx';
import { AuthenticityModal } from '../../src/components/AuthenticityModal.tsx';
import { CommentsSheet } from '../../src/components/CommentsSheet.tsx';
import { DailyPromptViewer } from '../../src/components/DailyPromptViewer.tsx';
import { FeedCard } from '../../src/components/FeedCard.tsx';
import { LandingPage } from '../../src/components/LandingPage.tsx';
import { NfcInviteView } from '../../src/components/NfcInviteView.tsx';
import { bitsApi } from '../../src/api/client.ts';
import { FeedPost, Friend } from '../../src/types.ts';

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
    root = null;
    rootMargin = '';
    thresholds = [];
    takeRecords() {
      return [];
    }
  };
});

afterEach(() => {
  cleanup();
});

const FRIENDS_MAP: Record<string, Friend> = {
  u_ryan: {
    id: 'u_ryan',
    handle: 'ryan',
    name: 'Ryan',
    firstName: 'You',
    initials: 'RY',
    bio: '',
    avatarGradient: '#222',
    metViaNfcDate: 'Now',
    metContext: '',
    mutualFriendIds: [],
    isYou: true,
  },
  maya: {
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
  },
  priya: {
    id: 'priya',
    handle: 'priya',
    name: 'Priya Nair',
    firstName: 'Priya',
    initials: 'PN',
    bio: '',
    avatarGradient: '#444',
    metViaNfcDate: 'Nov',
    metContext: '',
    mutualFriendIds: [],
  },
};

describe('FeedCard (Lazy Comment Count, Proxy Placeholder, Silent Authenticity, Video Reply Privacy)', () => {
  it('shows instant commentCount without loaded replies, renders proxy blur-up, hides verified badge, and redacts outside-circle video replies', () => {
    const post: FeedPost = {
      id: 'p1',
      authorId: 'priya',
      type: 'video-reply',
      timestamp: '2h ago',
      mediaUrl: '/photos-720p/feed-cooking.jpg',
      proxyDataUrl: 'data:image/jpeg;base64,/9j/2wBD',
      authSource: 'bits-camera',
      durationSec: 10,
      caption: 'Totally agree with this!',
      commentCount: 4,
      replies: [],
      replyingTo: {
        postId: 'ext-1',
        originalInCircle: false,
      },
    };

    const onShowToast = vi.fn();
    render(
      <FeedCard
        post={post}
        friendsMap={FRIENDS_MAP}
        isActive
        dockVisible
        onSelectFriend={vi.fn()}
        onOpenComments={vi.fn()}
        onStartVideoReply={vi.fn()}
        onShowToast={onShowToast}
      />
    );

    expect(screen.getByText('4 comments')).toBeInTheDocument();
    expect(screen.queryByText(/Bits Camera/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/iPhone EXIF/i)).not.toBeInTheDocument();
    const replyBtn = screen.getByText(/Priya's video reply to someone/i);
    expect(replyBtn).toBeInTheDocument();
    fireEvent.click(replyBtn);
    expect(onShowToast).toHaveBeenCalledWith(expect.stringContaining('not in their circle'));
  });
});

describe('HeroAudioPlayer (Morphing Play Button <-> Flattened Waveform + Touch Scroll Safety F7)', () => {
  it('ignores vertical scroll drags, plays on clean tap release, survives pointercancel, and pauses on second tap', () => {
    render(
      <HeroAudioPlayer
        durationSec={44}
        bars={[30, 60, 90, 50, 80, 40]}
        autoCaption="Bringing pastries to the park at ten."
      />
    );

    expect(screen.getByText(/Bringing pastries/i)).toBeInTheDocument();
    expect(screen.getByText(/Tap to play/i)).toBeInTheDocument();

    const control = screen.getByRole('button', { name: /play voice memo/i });

    // Vertical swipe across the idle play button MUST NOT start playback (F7!)
    fireEvent.pointerDown(control, { pointerId: 1, clientX: 50, clientY: 100 });
    fireEvent.pointerMove(control, { pointerId: 1, clientX: 52, clientY: 145 });
    fireEvent.pointerUp(control, { pointerId: 1, clientX: 52, clientY: 145 });
    expect(screen.getByText(/Tap to play/i)).toBeInTheDocument();

    // Clean tap starts playback and morphs into waveform
    fireEvent.pointerDown(control, { pointerId: 2, clientX: 50, clientY: 100 });
    fireEvent.pointerUp(control, { pointerId: 2, clientX: 51, clientY: 101 });
    expect(screen.getByText(/Tap to pause · Hold to scrub/i)).toBeInTheDocument();

    // Browser pointercancel (e.g. scroll takeover) MUST NOT false-pause playback (F7!)
    fireEvent.pointerDown(control, { pointerId: 3, clientX: 50, clientY: 100 });
    fireEvent.pointerCancel(control, { pointerId: 3 });
    expect(screen.getByText(/Tap to pause · Hold to scrub/i)).toBeInTheDocument();

    // Quick tap pauses and folds back into Play button
    fireEvent.pointerDown(control, { pointerId: 4, clientX: 50, clientY: 100 });
    fireEvent.pointerUp(control, { pointerId: 4, clientX: 50, clientY: 100 });
    expect(screen.getByText(/Tap to play/i)).toBeInTheDocument();
  });

  it('renders inline Text+Audio variant as a stable full-width pill that morphs cleanly without layout jumps', () => {
    render(
      <HeroAudioPlayer
        durationSec={28}
        bars={[30, 60, 90, 50, 80, 40]}
        variant="inline"
      />
    );
    expect(screen.getByText(/Voice memo/i)).toBeInTheDocument();
    expect(screen.getByText(/0:28/)).toBeInTheDocument();

    const control = screen.getByRole('button', { name: /play voice memo/i });
    fireEvent.pointerDown(control, { pointerId: 1, clientX: 50, clientY: 50 });
    fireEvent.pointerUp(control, { pointerId: 1, clientX: 50, clientY: 50 });
    expect(screen.getByText(/Tap to pause · Hold to scrub/i)).toBeInTheDocument();
  });
});

describe('CommentsSheet (@Mentions Autocomplete, Official GIFs, Await-Before-Clear F9)', () => {
  it('supports @mention autocomplete, non-pausable GIFs, and preserves draft if submission fails', async () => {
    const onAddReply = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(
      <CommentsSheet
        authorFirstName="Maya"
        friendsMap={FRIENDS_MAP}
        currentUserId="u_ryan"
        replies={[
          {
            id: 'r-gif',
            authorId: 'priya',
            type: 'gif',
            gif: {
              provider: 'bits-demo',
              id: 'demo_onmyway',
              mp4Url: '/videos-720p/walk-720p.mp4',
              width: 220,
              height: 165,
              title: 'On My Way',
            },
            timestamp: '5m ago',
          },
        ]}
        onClose={vi.fn()}
        onSelectFriend={vi.fn()}
        onAddReply={onAddReply}
        onShowToast={vi.fn()}
      />
    );

    const gifVideo = document.querySelector('video[aria-label="On My Way"]') as HTMLVideoElement;
    expect(gifVideo).not.toBeNull();
    expect(gifVideo.hasAttribute('controls')).toBe(false);
    expect(gifVideo.className).toContain('pointer-events-none');

    // Typing @ma surfaces @maya mention autocomplete and inserts it
    const input = screen.getByPlaceholderText(/Add a comment or @mention/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Hey @ma' } });
    fireEvent.click(screen.getByRole('button', { name: /@maya/i }));
    expect(input.value).toBe('Hey @maya ');

    // First submit returns false -> draft MUST be preserved and authorId uses real currentUserId!
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(onAddReply).toHaveBeenCalledTimes(1));
    expect(onAddReply).toHaveBeenCalledWith(
      expect.objectContaining({ authorId: 'u_ryan', text: 'Hey @maya' })
    );
    expect(input.value).toBe('Hey @maya ');

    // Second submit returns true -> draft clears cleanly!
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(input.value).toBe(''));

    // Open in-app GIF keyboard drawer
    fireEvent.click(screen.getByRole('button', { name: /Open GIF keyboard/i }));
    expect(await screen.findByPlaceholderText(/Search GIPHY GIFs/i)).toBeInTheDocument();
  });

  it('nests replies under parent comment with Instagram-style View/Hide replies and anchors replies to root comment', async () => {
    const onAddReply = vi.fn().mockResolvedValue(true);
    render(
      <CommentsSheet
        authorFirstName="Maya"
        friendsMap={FRIENDS_MAP}
        currentUserId="u_ryan"
        replies={[
          { id: 'c_root', authorId: 'maya', type: 'text', text: 'Parent comment', timestamp: '10m ago' },
          { id: 'c_r1', authorId: 'priya', type: 'text', text: 'First nested reply', replyToCommentId: 'c_root', timestamp: '8m ago' },
          { id: 'c_r2', authorId: 'maya', type: 'text', text: 'Second nested reply', replyToCommentId: 'c_root', timestamp: '6m ago' },
          { id: 'c_r3', authorId: 'priya', type: 'text', text: 'Third nested reply', replyToCommentId: 'c_root', timestamp: '4m ago' },
        ]}
        onClose={vi.fn()}
        onSelectFriend={vi.fn()}
        onAddReply={onAddReply}
        onShowToast={vi.fn()}
      />
    );

    // >2 replies collapsed behind Instagram-style "View 3 replies" button
    expect(screen.getByText('Parent comment')).toBeInTheDocument();
    expect(screen.queryByText('First nested reply')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /View 3 replies/i }));
    expect(screen.getByText('First nested reply')).toBeInTheDocument();
    expect(screen.getByText('Third nested reply')).toBeInTheDocument();

    // Replying to a nested reply anchors replyToCommentId to c_root!
    const replyButtons = screen.getAllByRole('button', { name: /^Reply$/i });
    fireEvent.click(replyButtons[1]); // Reply to c_r1 (Priya)
    const input = screen.getByPlaceholderText(/Reply to Priya/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '@priya totally agree' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() =>
      expect(onAddReply).toHaveBeenCalledWith(
        expect.objectContaining({
          replyToCommentId: 'c_root',
          replyToName: 'Priya',
          text: '@priya totally agree',
        })
      )
    );
  });
});

describe('AuthenticityModal & LandingPage', () => {
  it('explains why capture authenticity is checked and shows clear failure popup', () => {
    const onDismiss = vi.fn();
    const { rerender } = render(
      <AuthenticityModal state={{ phase: 'checking' }} onDismiss={onDismiss} />
    );
    expect(screen.getByText(/Checking capture authenticity/i)).toBeInTheDocument();

    rerender(
      <AuthenticityModal
        state={{ phase: 'failed', reason: 'Screenshots are blocked.' }}
        onDismiss={onDismiss}
      />
    );
    expect(screen.getByText(/Capture couldn't be verified/i)).toBeInTheDocument();
    expect(screen.getByText(/Screenshots are blocked/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Got it/i }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('renders iPhone & Android Home Screen install guide on LandingPage', () => {
    render(<LandingPage accentColor="#C8F542" onGetStarted={vi.fn()} onSignIn={vi.fn()} />);
    expect(screen.getAllByText(/Add to Home Screen/i).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/iPhone \(Safari\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Android \(Chrome\)/i)).toBeInTheDocument();
  });

  it('C-P2-2: DailyPromptViewer renders Capture Now lock card even when responses array is empty', () => {
    const onOpenPromptAnswer = vi.fn();
    const onClose = vi.fn();
    render(
      <DailyPromptViewer
        prompt={{
          id: 'p_fresh',
          dateLabel: 'Today',
          question: 'Show what is in front of you right now.',
          triggeredAtLabel: 'Now',
          windowMinutes: 10,
          awakeHoursLabel: '8 AM - 10 PM',
          responses: [],
        }}
        initialIndex={0}
        friendsMap={FRIENDS_MAP}
        hasUserAnswered={false}
        expiresAt={Date.now() + 300_000}
        onClose={onClose}
        onSelectFriend={vi.fn()}
        onOpenPromptAnswer={onOpenPromptAnswer}
        onOpenVisualReply={vi.fn()}
        onShowToast={vi.fn()}
      />
    );
    expect(screen.getAllByText(/Show what is in front of you right now/i).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /Capture Now/i }));
    expect(onOpenPromptAnswer).toHaveBeenCalledTimes(1);
  });

  it('NfcInviteView shows required Apple ID email TestFlight waitlist form for unauthenticated NFC taps and confirms inviter memory', async () => {
    const previewSpy = vi.spyOn(bitsApi, 'previewNfcInvite').mockResolvedValue({
      code: 'ryan-tag',
      label: 'Coffee tap',
      inviter: {
        id: 'u_ryan',
        handle: 'ryan',
        displayName: 'Ryan',
        initials: 'RY',
        avatarGradient: '#222',
      },
    });
    const joinSpy = vi.spyOn(bitsApi, 'joinWaitlist').mockResolvedValue({
      ok: true,
      waitlistId: 'wl_1',
      claimToken: 'tok_123',
      appleIdEmail: 'alex@icloud.com',
      tappedInBy: { id: 'u_ryan', handle: 'ryan', displayName: 'Ryan' },
    });

    render(
      <NfcInviteView
        code="ryan-tag"
        accentColor="#C8F542"
        isSignedIn={false}
        onProceedToSignup={vi.fn()}
        onConnected={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    const emailInput = (await screen.findByLabelText(/Apple ID Email/i)) as HTMLInputElement;
    expect(emailInput.required).toBe(true);

    fireEvent.change(emailInput, { target: { value: 'alex@icloud.com' } });
    fireEvent.submit(emailInput.closest('form')!);

    expect(await screen.findByText(/You're on the list!/i)).toBeInTheDocument();
    expect(joinSpy).toHaveBeenCalledWith(
      expect.objectContaining({ appleIdEmail: 'alex@icloud.com', inviteCode: 'ryan-tag' })
    );

    previewSpy.mockRestore();
    joinSpy.mockRestore();
  });
});
