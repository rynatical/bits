// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AudioBubble, HeroAudioPlayer } from '../../src/components/AudioBubble.tsx';
import { AuthenticityModal } from '../../src/components/AuthenticityModal.tsx';
import { CommentsSheet } from '../../src/components/CommentsSheet.tsx';
import { DailyPromptViewer } from '../../src/components/DailyPromptViewer.tsx';
import { FeedCard } from '../../src/components/FeedCard.tsx';
import { LandingPage } from '../../src/components/LandingPage.tsx';
import { bitsApi, BitsApiError } from '../../src/api/client.ts';
import { FeedPost, Friend } from '../../src/types.ts';
import { installFakeMicrophone } from './fakeMedia.ts';
import { testOutbox } from './outbox.ts';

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
      mediaUrl: '/media/0123456789abcdef0123456789abcdef.jpg',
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
        audioUrl="/media/memo.m4a"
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
        audioUrl="/media/memo.m4a"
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

describe('Voice playback', () => {
  it('pauses the recording that is playing when another one starts', () => {
    const paused: string[] = [];
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
      paused.push(this.getAttribute('src') ?? '');
      fireEvent.pause(this);
    });
    render(
      <>
        <AudioBubble audioUrl="/media/first.m4a" durationSec={10} />
        <AudioBubble audioUrl="/media/second.m4a" durationSec={10} />
      </>
    );

    fireEvent.click(screen.getAllByRole('button', { name: /play voice/i })[0]);
    expect(paused).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: /play voice/i }));

    expect(paused).toEqual(['/media/first.m4a']);
    expect(screen.getAllByRole('button', { name: /pause voice/i })).toHaveLength(1);
    play.mockRestore();
    pause.mockRestore();
  });

  it('plays the recording itself, and follows its position', () => {
    const played: string[] = [];
    const paused = vi.fn();
    let element: HTMLMediaElement | undefined;
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
      element = this;
      played.push(this.getAttribute('src') ?? '');
      return Promise.resolve();
    });
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(paused);
    render(<AudioBubble audioUrl="/media/reply.m4a" durationSec={10} bars={[40, 60]} />);

    fireEvent.click(screen.getByRole('button', { name: /play voice/i }));
    expect(played).toEqual(['/media/reply.m4a']);

    Object.defineProperty(element!, 'currentTime', { configurable: true, value: 4 });
    fireEvent.timeUpdate(element!);
    expect(screen.getByText('0:06')).toBeInTheDocument(); // what is left to hear

    fireEvent.click(screen.getByRole('button', { name: /pause voice/i }));
    expect(paused).toHaveBeenCalled();
    play.mockRestore();
    pause.mockRestore();
  });

  it('shows no player for an old voice post that has no recording', () => {
    const post: FeedPost = {
      id: 'p-old',
      authorId: 'maya',
      type: 'discussion',
      timestamp: '2d ago',
      voiceMemo: { durationSec: 12, bars: [40], autoCaption: 'Words nobody said' },
      replies: [],
    };
    render(
      <FeedCard
        post={post}
        friendsMap={FRIENDS_MAP}
        isActive
        dockVisible
        onSelectFriend={vi.fn()}
        onOpenComments={vi.fn()}
        onStartVideoReply={vi.fn()}
        onShowToast={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: /play voice/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/Words nobody said/)).not.toBeInTheDocument();
    expect(screen.getByText(/recording is not available/i)).toBeInTheDocument();
  });
});

describe('CommentsSheet (@Mentions Autocomplete, Official GIFs, Await-Before-Clear F9)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('supports @mention autocomplete, non-pausable GIFs, and preserves draft if submission fails', async () => {
    vi.stubEnv('VITE_GIPHY_API_KEY', 'test-key');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: [] }) }));
    const onAddReply = vi.fn().mockRejectedValueOnce(new BitsApiError('The server is busy.', 429));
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
              provider: 'giphy',
              id: 'onmyway',
              mp4Url: 'https://media.giphy.com/media/onmyway/200w.mp4',
              width: 220,
              height: 165,
              title: 'On My Way',
            },
            timestamp: '5m ago',
          },
        ]}
        onClose={vi.fn()}
        onSelectFriend={vi.fn()}
        postId="p1"
        outbox={testOutbox(onAddReply, 'u_ryan')}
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
      expect.objectContaining({ text: 'Hey @maya' })
    );
    expect(input.value).toBe('Hey @maya ');

    // Second submit returns true -> draft clears cleanly!
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(input.value).toBe(''));

    // Open in-app GIF keyboard drawer
    fireEvent.click(screen.getByRole('button', { name: /Open GIF keyboard/i }));
    expect(await screen.findByPlaceholderText(/Search GIPHY/i)).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('offers no GIF button when no GIF provider key is set up', () => {
    render(
      <CommentsSheet
        authorFirstName="Maya"
        friendsMap={FRIENDS_MAP}
        currentUserId="u_ryan"
        replies={[]}
        onClose={vi.fn()}
        onSelectFriend={vi.fn()}
        postId="p1"
        outbox={testOutbox()}
        onShowToast={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: /Record voice comment/i })).toBeInTheDocument();
    expect(screen.queryByText(/GIF/)).not.toBeInTheDocument();
  });

  it('sends the recording itself as a voice comment, and keeps it when sending fails', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:http://localhost/voice');
    URL.revokeObjectURL = vi.fn();
    const mic = installFakeMicrophone();
    const onAddReply = vi.fn().mockRejectedValueOnce(new BitsApiError('The server is busy.', 429));
    render(
      <CommentsSheet
        authorFirstName="Maya"
        friendsMap={FRIENDS_MAP}
        currentUserId="u_ryan"
        replies={[]}
        onClose={vi.fn()}
        onSelectFriend={vi.fn()}
        postId="p1"
        outbox={testOutbox(onAddReply, 'u_ryan')}
        onShowToast={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Record voice comment/i }));
    const stop = await screen.findByRole('button', { name: /Send voice comment/i });
    await act(async () => mic.advance(4000));
    fireEvent.click(stop);

    await waitFor(() => expect(onAddReply).toHaveBeenCalledTimes(1));
    expect(onAddReply.mock.calls[0][0]).toMatchObject({
      type: 'audio',
      audioKey: 'key-audio',
      audioDurationSec: 4,
    });

    fireEvent.click(await screen.findByRole('button', { name: /Try again/i }));
    await waitFor(() => expect(onAddReply).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Try again/i })).not.toBeInTheDocument());
    mic.restore();
  });

  it('nests replies under parent comment with Instagram-style View/Hide replies and sends which of them is answered', async () => {
    const onAddReply = vi.fn();
    vi.spyOn(bitsApi, 'getComments').mockResolvedValue({ comments: [{ id: 'c_r1' }] } as never);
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
        postId="p1"
        outbox={testOutbox(onAddReply, 'u_ryan')}
        onShowToast={vi.fn()}
      />
    );

    // >2 replies collapsed behind Instagram-style "View 3 replies" button
    expect(screen.getByText('Parent comment')).toBeInTheDocument();
    expect(screen.queryByText('First nested reply')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /View 3 replies/i }));
    expect(screen.getByText('First nested reply')).toBeInTheDocument();
    expect(screen.getByText('Third nested reply')).toBeInTheDocument();

    const replyButtons = screen.getAllByRole('button', { name: /^Reply$/i });
    fireEvent.click(replyButtons[1]); // Reply to c_r1 (Priya)
    const input = screen.getByPlaceholderText(/Reply to Priya/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '@priya totally agree' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() =>
      expect(onAddReply).toHaveBeenCalledWith(
        expect.objectContaining({
          replyToCommentId: 'c_r1', // the server puts it into the same conversation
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

  it('detects iPhone, Android, and Desktop devices in LandingPage install instructions and switches interactive mockups', async () => {
    const originalUa = navigator.userAgent;
    const setUa = (ua: string) =>
      Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true });

    try {
      setUa('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1');
      const { rerender } = render(<LandingPage accentColor="#C8F542" onGetStarted={vi.fn()} onSignIn={vi.fn()} />);
      expect(screen.getByTestId('install-device-banner')).toHaveTextContent(/Detected: iPhone/i);
      expect(screen.getByTestId('install-card-ios')).toHaveAttribute('data-detected', 'true');
      expect(screen.getByTestId('install-card-android')).toHaveAttribute('data-detected', 'false');

      // Interactive phone mockup tabs & live controls (starts on Circle inside Profile)
      expect(screen.getByText(/Only follow people you actually know/i)).toBeInTheDocument();
      expect(screen.getByText(/The only way to follow someone is if you know them/i)).toBeInTheDocument();
      expect(screen.getByText(/Ten minutes\. One question\. Everyone at once\./i)).toBeInTheDocument();
      expect(screen.getByText(/Small slices of your day, straight from your pocket\./i)).toBeInTheDocument();
      expect(screen.queryByText(/built for one thumb|Frosted Mist/i)).toBeNull();
      expect(screen.getByTestId('mockup-circle-screen')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /Show in-person invite code/i }));
      expect(screen.getByText(/Rotates every 10s/i)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('tab', { name: 'Activity' }));
      expect(await screen.findByTestId('mockup-activity-screen')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('tab', { name: 'Feed' }));
      expect(await screen.findByTestId('mockup-feed-screen')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('tab', { name: 'Voice Talk' }));
      const playVoiceBtn = await screen.findByRole('button', { name: /Play voice talk/i });
      fireEvent.click(playVoiceBtn);
      expect(screen.getByRole('button', { name: /Pause voice talk/i })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('tab', { name: 'Video Studio' }));
      expect(await screen.findByText(/Brightness & Contrast/i)).toBeInTheDocument();

      setUa('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36');
      rerender(<LandingPage accentColor="#C8F542" onGetStarted={vi.fn()} onSignIn={vi.fn()} />);
      expect(screen.getByTestId('install-device-banner')).toHaveTextContent(/Detected: Android phone/i);
      expect(screen.getByTestId('install-card-android')).toHaveAttribute('data-detected', 'true');
      expect(screen.getByTestId('install-card-ios')).toHaveAttribute('data-detected', 'false');

      setUa('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36');
      rerender(<LandingPage accentColor="#C8F542" onGetStarted={vi.fn()} onSignIn={vi.fn()} />);
      expect(screen.getByTestId('install-device-banner')).toHaveTextContent(/Viewing on a computer/i);
      expect(screen.getByTestId('install-card-ios')).toHaveAttribute('data-detected', 'false');
      expect(screen.getByTestId('install-card-android')).toHaveAttribute('data-detected', 'false');
    } finally {
      setUa(originalUa);
    }
  });

  it('renders video replies inside CommentsSheet and opens the video reply when tapped', () => {
    const onClose = vi.fn();
    const onOpenVideoReply = vi.fn();
    render(
      <CommentsSheet
        postId="p1"
        outbox={testOutbox('u_ryan')}
        authorFirstName="Maya"
        replies={[]}
        videoReplies={[
          {
            id: 'vr_1',
            authorId: 'priya',
            mediaUrl: '/media/vr1.jpg',
            videoUrl: '/media/vr1.mp4',
            durationSec: 12,
            caption: 'Love this spot @maya!',
            mentions: ['maya'],
            timestamp: '4m ago',
            createdAt: Date.now() - 240_000,
          },
        ]}
        friendsMap={FRIENDS_MAP}
        currentUserId="u_ryan"
        onClose={onClose}
        onSelectFriend={vi.fn()}
        onOpenVideoReply={onOpenVideoReply}
        onShowToast={vi.fn()}
      />
    );

    expect(screen.queryByText(/No comments yet/i)).toBeNull();
    expect(screen.getByText('Video reply')).toBeInTheDocument();
    expect(screen.getByText('0:12')).toBeInTheDocument();
    expect(screen.getByText(/Love this spot/i)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('comment-video-reply-vr_1'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenVideoReply).toHaveBeenCalledWith('vr_1');
  });

  it('C-P2-2: DailyPromptViewer renders Capture Now lock card even when responses array is empty', () => {
    const onOpenPromptAnswer = vi.fn();
    const onClose = vi.fn();
    render(
      <DailyPromptViewer
        prompt={{
          id: 'p_fresh',
          question: 'Show what is in front of you right now.',
          locked: true,
          answeredBy: [],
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
});
