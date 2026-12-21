// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeedCard } from '../../src/components/FeedCard.tsx';
import { VideoSubtitles } from '../../src/components/VideoSubtitles.tsx';
import type { FeedPost, Friend, SubtitleCue } from '../../src/types.ts';
import { activeSubtitleAt } from '../../src/utils/subtitles.ts';
import { setSoundChoice } from '../../src/utils/videoStage.ts';
import { installFakePlayback } from './fakeMedia.ts';

const SAMPLE_CUES: SubtitleCue[] = [
  { start: 0.4, end: 3.2, text: 'Okay you have to hear the sizzle.' },
  { start: 4.0, end: 7.5, text: 'Just toasted garlic and chili flakes.' },
];

const MAYA: Friend = {
  id: 'u_maya',
  handle: 'maya',
  name: 'Maya Chen',
  firstName: 'Maya',
  initials: 'MC',
  bio: '',
  avatarGradient: 'linear-gradient(135deg, #9ab38e, #57704f)',
  metViaNfcDate: 'Today',
  mutualFriendIds: [],
};

describe('activeSubtitleAt', () => {
  it('matches cues on exact boundaries and returns null during silent gaps or invalid times', () => {
    expect(activeSubtitleAt(undefined, 1)).toBeNull();
    expect(activeSubtitleAt([], 1)).toBeNull();
    expect(activeSubtitleAt(SAMPLE_CUES, -1)).toBeNull();
    expect(activeSubtitleAt(SAMPLE_CUES, Number.NaN)).toBeNull();
    expect(activeSubtitleAt(SAMPLE_CUES, 0.2)).toBeNull();
    expect(activeSubtitleAt(SAMPLE_CUES, 0.4)?.text).toBe('Okay you have to hear the sizzle.');
    expect(activeSubtitleAt(SAMPLE_CUES, 3.2)?.text).toBe('Okay you have to hear the sizzle.');
    expect(activeSubtitleAt(SAMPLE_CUES, 3.5)).toBeNull();
    expect(activeSubtitleAt(SAMPLE_CUES, 5.1)?.text).toBe('Just toasted garlic and chili flakes.');
    expect(activeSubtitleAt(SAMPLE_CUES, 9.0)).toBeNull();
  });
});

describe('VideoSubtitles (Option C · Frosted Mist)', () => {
  afterEach(() => cleanup());

  it('renders nothing when there are no subtitles or when hidden', () => {
    const { rerender } = render(<VideoSubtitles cues={[]} currentTime={1} />);
    expect(screen.queryByTestId('video-subtitles')).toBeNull();

    rerender(<VideoSubtitles cues={SAMPLE_CUES} currentTime={1} hidden />);
    expect(screen.queryByTestId('video-subtitles')).toBeNull();
  });

  it('shows centered frosted-mist faint cue text synced to playback and fades cleanly in silent gaps', () => {
    const { rerender } = render(<VideoSubtitles cues={SAMPLE_CUES} currentTime={1.0} />);
    const container = screen.getByTestId('video-subtitles');
    expect(container.className).toContain('pointer-events-none');
    expect(container.className).toContain('justify-center');

    const cue = screen.getByTestId('video-subtitle-cue');
    expect(cue.textContent).toBe('Okay you have to hear the sizzle.');
    expect(cue.getAttribute('aria-hidden')).toBe('false');
    expect(cue.className).toContain('backdrop-blur-md');

    // Silent gap between 3.2s and 4.0s softly fades cue out without jumping layout
    rerender(<VideoSubtitles cues={SAMPLE_CUES} currentTime={3.6} />);
    expect(screen.getByTestId('video-subtitle-cue').getAttribute('aria-hidden')).toBe('true');

    // Next cue appears
    rerender(<VideoSubtitles cues={SAMPLE_CUES} currentTime={4.8} />);
    const nextCue = screen.getByTestId('video-subtitle-cue');
    expect(nextCue.textContent).toBe('Just toasted garlic and chili flakes.');
    expect(nextCue.getAttribute('aria-hidden')).toBe('false');
  });
});

describe('FeedCard always-on video subtitles', () => {
  let playback: ReturnType<typeof installFakePlayback>;

  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    playback = installFakePlayback();
    setSoundChoice(true); // unmuted by default to prove subtitles still show while sound is on
  });

  afterEach(() => {
    cleanup();
    playback.restore();
    setSoundChoice(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shows faint subtitles even when unmuted, tracks video timeupdate and scrubbing, and persists across mute toggles', async () => {
    const post: FeedPost = {
      id: 'post_sub_1',
      authorId: MAYA.id,
      type: 'video',
      timestamp: '2m ago',
      mediaUrl: '/media/poster.jpg',
      videoUrl: '/media/clip.mp4',
      durationSec: 10,
      caption: 'Garlic chili oil test',
      subtitles: SAMPLE_CUES,
      replies: [],
    };

    const { container } = render(
      <FeedCard
        post={post}
        friendsMap={{ [MAYA.id]: MAYA }}
        isActive
        dockVisible={false}
        onSelectFriend={vi.fn()}
        onOpenComments={vi.fn()}
        onShowToast={vi.fn()}
      />
    );
    await act(async () => {});

    const videoEl = container.querySelector('video')!;
    expect(videoEl).toBeTruthy();

    Object.defineProperty(videoEl, 'duration', { configurable: true, value: 10 });
    Object.defineProperty(videoEl, 'currentTime', { configurable: true, writable: true, value: 1.5 });

    act(() => {
      fireEvent(videoEl, new Event('loadedmetadata'));
      fireEvent(videoEl, new Event('timeupdate'));
    });

    // Visible while unmuted
    expect(videoEl.muted).toBe(false);
    expect(screen.getByTestId('video-subtitle-cue').textContent).toBe('Okay you have to hear the sizzle.');

    // Advances to second cue on playback
    act(() => {
      videoEl.currentTime = 5.2;
      fireEvent(videoEl, new Event('timeupdate'));
    });
    expect(screen.getByTestId('video-subtitle-cue').textContent).toBe('Just toasted garlic and chili flakes.');

    // Tap video surface to mute: subtitles remain visible
    const surface = screen.getByTestId('video-gesture-surface');
    fireEvent.pointerDown(surface, { pointerId: 1, button: 0, clientX: 180, clientY: 240 });
    fireEvent.pointerUp(surface, { pointerId: 1, clientX: 180, clientY: 240 });
    await act(async () => {});
    expect(videoEl.muted).toBe(true);
    expect(screen.getByTestId('video-subtitle-cue').textContent).toBe('Just toasted garlic and chili flakes.');

    // Keyboard seek back to first cue (0.05 * 10s = 0.5s) updates subtitles immediately
    const slider = screen.getByRole('slider', { name: 'Seek video' });
    fireEvent.keyDown(slider, { key: 'Home' });
    fireEvent.keyDown(slider, { key: 'ArrowRight' }); // 0.5s
    expect(screen.getByTestId('video-subtitle-cue').textContent).toBe('Okay you have to hear the sizzle.');
  });
});
