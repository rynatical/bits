// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitsApi } from '../../src/api/client.ts';
import { CapturePreview } from '../../src/components/CapturePreview.tsx';
import { DailyPromptViewer } from '../../src/components/DailyPromptViewer.tsx';
import { FeedCard } from '../../src/components/FeedCard.tsx';
import { DailyPrompt, FeedPost, Friend } from '../../src/types.ts';
import { pictureFit } from '../../src/utils/pictureShape.ts';
import { setSoundChoice } from '../../src/utils/videoStage.ts';

const PROXY = 'data:image/jpeg;base64,/9j/proxy';

const ROBIN: Friend = {
  id: 'robin',
  handle: 'robin',
  name: 'Robin Test',
  firstName: 'Robin',
  initials: 'RT',
  bio: '',
  avatarGradient: '#333',
  metViaNfcDate: '',
  metContext: '',
  mutualFriendIds: [],
};
const FRIENDS = { robin: ROBIN };

const photoPost = (over: Partial<FeedPost> = {}): FeedPost => ({
  id: 'photo',
  authorId: 'robin',
  type: 'photo',
  timestamp: 'Just now',
  mediaUrl: '/media/photo.jpg',
  caption: 'A photo',
  replies: [],
  ...over,
});
const videoPost = (id: string, over: Partial<FeedPost> = {}): FeedPost =>
  photoPost({ id, type: 'video', mediaUrl: `/media/${id}.jpg`, videoUrl: `/media/${id}.mp4`, durationSec: 8, ...over });

const card = (post: FeedPost, over: Partial<React.ComponentProps<typeof FeedCard>> = {}) => (
  <FeedCard
    key={post.id}
    post={post}
    friendsMap={FRIENDS}
    isActive
    dockVisible
    onSelectFriend={vi.fn()}
    onOpenComments={vi.fn()}
    onStartVideoReply={vi.fn()}
    onShowToast={vi.fn()}
    {...over}
  />
);

/** jsdom never decodes pictures, so say how big one is and tell React it arrived. */
function arrive(img: HTMLImageElement, width: number, height: number) {
  Object.defineProperty(img, 'naturalWidth', { value: width, configurable: true });
  Object.defineProperty(img, 'naturalHeight', { value: height, configurable: true });
  fireEvent.load(img);
}
const imgs = (c: HTMLElement, src: string) =>
  [...c.querySelectorAll('img')].filter((i) => i.getAttribute('src') === src);
const videoOf = (c: HTMLElement, src: string) =>
  [...c.querySelectorAll('video')].find((v) => v.getAttribute('src') === src)!;
const fitOf = (c: HTMLElement) => c.querySelector('[data-fit]')?.getAttribute('data-fit') ?? null;

// --- A small stand-in for real playback: play/pause change `paused` and fire their events. ---
let refuse: (el: HTMLVideoElement) => boolean = () => false;
const playing = new Set<HTMLMediaElement>();
const audible = () => [...playing].filter((el) => !el.muted);
let hidden = false;

beforeEach(() => {
  setSoundChoice(null);
  refuse = () => false;
  hidden = false;
  playing.clear();
  Object.defineProperty(HTMLMediaElement.prototype, 'paused', {
    configurable: true,
    get(this: HTMLMediaElement) {
      return !playing.has(this);
    },
  });
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    if (refuse(this as HTMLVideoElement)) throw new DOMException('not allowed', 'NotAllowedError');
    playing.add(this);
    this.dispatchEvent(new Event('play'));
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    if (playing.delete(this)) this.dispatchEvent(new Event('pause'));
  });
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (hidden ? 'hidden' : 'visible'));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (HTMLMediaElement.prototype as { paused?: boolean }).paused;
});

const settle = () => act(async () => {});

describe('picture shape rule', () => {
  it('runs landscape and square edge to edge and lets portrait fill the height', () => {
    expect(pictureFit({ width: 1280, height: 960 })).toBe('full-width');
    expect(pictureFit({ width: 900, height: 900 })).toBe('full-width');
    expect(pictureFit({ width: 720, height: 960 })).toBe('full-height');
  });
});

describe('FeedCard layout', () => {
  beforeEach(() => {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });
  const talkPost = (over: Partial<FeedPost> = {}) =>
    photoPost({ id: 'talk', type: 'discussion', mediaUrl: undefined, caption: undefined, text: 'Who is in?', ...over });
  const voice = { audioUrl: '/media/memo.m4a', durationSec: 5, bars: [20, 40] };
  const kinds: [string, FeedPost][] = [
    ['text', talkPost()],
    ['voice', talkPost({ text: undefined, voiceMemo: voice })],
    ['text and voice', talkPost({ voiceMemo: voice })],
    ['photo', photoPost()],
    ['video', videoPost('clip')],
    ['video reply', videoPost('answer', { type: 'video-reply', replyingTo: { postId: 'p', authorName: 'Kim', originalInCircle: true } as never })],
  ];
  // What may differ between a card on paper and one over a picture
  const LOOK = /^(text-white.*|text-\[var.*|bg-.*|border-transparent|border-white.*|media-glass-btn|\[text-shadow.*|backdrop-.*)$/;
  const bones = (el: Element): string =>
    `${el.tagName}.${[...el.classList].filter((c) => !LOOK.test(c)).sort().join('.')}(${[...el.children].map(bones).join()})`;
  const header = () => screen.getByTestId('card-header');
  const actions = () => screen.getByTestId('card-actions');

  it.each(kinds)('never says what kind of post it is: %s', (_kind, post) => {
    render(card(post));
    expect(header()).not.toHaveTextContent(/photo|video|talk|voice/i);
    expect(header()).toHaveTextContent('Just now');
  });

  it('keeps the length of a video next to its time, and only there', () => {
    const { rerender } = render(card(videoPost('clip', { timestamp: '2h ago', durationSec: 12 })));
    expect(header()).toHaveTextContent('2h ago·0:12');
    rerender(card(photoPost({ durationSec: 12 })));
    expect(header()).not.toHaveTextContent('0:12');
  });

  it('says what a video reply answers', () => {
    render(card(kinds[5][1]));
    expect(screen.getByRole('button', { name: /Video reply to Kim/ })).toBeInTheDocument();
  });

  it.each(kinds)('draws the same header and buttons on every kind, also for an earlier post: %s', (_kind, post) => {
    const plain = { ...post, durationSec: undefined, isOlder: true };
    const { unmount } = render(card(talkPost({ isOlder: true }), { showSwipeHint: true }));
    const [sameHeader, sameActions] = [bones(header()), bones(actions())];
    unmount();
    render(card(plain, { showSwipeHint: true }));
    expect(header()).toHaveTextContent('Earlier');
    expect(actions()).toHaveTextContent('Flick up for next bit');
    expect(bones(header())).toBe(sameHeader);
    expect(bones(actions())).toBe(sameActions);
  });
});

describe('FeedCard picture', () => {
  it('decides from the tiny placeholder before the photo arrives, and keeps its blurred backdrop', () => {
    const { container } = render(card(photoPost({ proxyDataUrl: PROXY })));
    expect(fitOf(container)).toBeNull();

    arrive(imgs(container, PROXY)[0], 32, 24);
    expect(fitOf(container)).toBe('full-width');
    expect(screen.getByAltText('A photo')).toHaveClass('opacity-0');

    arrive(screen.getByAltText('A photo') as HTMLImageElement, 1280, 960);
    expect(fitOf(container)).toBe('full-width');
    expect(screen.getByAltText('A photo')).toHaveClass('opacity-100');
    // The box is exactly the picture's shape: nothing cut off, no gap at the edge
    expect(screen.getByAltText('A photo').parentElement!.style.aspectRatio).toBe('1280 / 960');
    expect(imgs(container, PROXY).length).toBeGreaterThan(0);
  });

  it('works for older posts that have no placeholder', () => {
    const { container } = render(card(photoPost()));
    arrive(screen.getByAltText('A photo') as HTMLImageElement, 720, 960);
    expect(fitOf(container)).toBe('full-height');
  });

  it('keeps a video out of sight until its shape is known, so it never shows cropped and then shrinks', async () => {
    const { container } = render(card(videoPost('sea')));
    await settle();
    const host = videoOf(container, '/media/sea.mp4').parentElement!;
    expect(fitOf(container)).toBeNull();
    expect(host).toHaveClass('opacity-0');

    arrive(screen.getByAltText('A photo') as HTMLImageElement, 1280, 960);
    expect(fitOf(container)).toBe('full-width');
    expect(host).not.toHaveClass('opacity-0');
  });

  it('lets the real photo correct a placeholder whose shape was rounded', () => {
    const { container } = render(card(photoPost({ proxyDataUrl: PROXY })));
    arrive(imgs(container, PROXY)[0], 32, 33);
    expect(fitOf(container)).toBe('full-height');
    arrive(screen.getByAltText('A photo') as HTMLImageElement, 1000, 1000);
    expect(fitOf(container)).toBe('full-width');
  });

  it('places the text layer by percentage of the picture, not of the card', () => {
    const post = photoPost({ videoEdit: { brightness: 0, contrast: 0, overlayText: 'Hello', overlayTextY: 70 } });
    render(card(post));
    arrive(screen.getByAltText('A photo') as HTMLImageElement, 1280, 960);
    const layer = screen.getByText('Hello').parentElement!;
    expect(layer.style.top).toBe('70%');
    expect(layer.parentElement!.style.aspectRatio).toBe('1280 / 960');
  });

  it('shows a video post without a file as a still picture, with nothing to play', () => {
    const { container } = render(card(videoPost('still', { videoUrl: undefined })));
    expect(container.querySelector('video')).toBeNull();
    expect(screen.queryByRole('button', { name: /play|sound/i })).toBeNull();
    expect(screen.queryByTestId('video-progress')).toBeNull();
  });
});

describe('video sound', () => {
  it('starts silent, and once sound is on the next videos have it until it is turned off', async () => {
    const first = videoPost('first');
    const second = videoPost('second');
    const feed = (active: string) => (
      <>
        {card(first, { isActive: active === 'first' })}
        {card(second, { isActive: active === 'second' })}
      </>
    );
    const { container, rerender } = render(feed('first'));
    await settle();
    expect(playing.has(videoOf(container, first.videoUrl!))).toBe(true);
    expect(audible()).toEqual([]);

    fireEvent.click(screen.getAllByRole('button', { name: 'Turn sound on' })[0]);
    await settle();
    expect(audible()).toEqual([videoOf(container, first.videoUrl!)]);

    rerender(feed('second'));
    await settle();
    expect(audible()).toEqual([videoOf(container, second.videoUrl!)]);
    expect([...playing]).toHaveLength(1);

    fireEvent.click(screen.getAllByRole('button', { name: 'Turn sound off' })[1]);
    rerender(feed('first'));
    await settle();
    expect(playing.has(videoOf(container, first.videoUrl!))).toBe(true);
    expect(audible()).toEqual([]);
  });

  it('plays on silently and shows the button as off when the browser refuses sound', async () => {
    setSoundChoice(true);
    refuse = (el) => !el.muted;
    const post = videoPost('clip');
    const { container } = render(card(post));
    await settle();
    const el = videoOf(container, post.videoUrl!);
    expect(playing.has(el)).toBe(true);
    expect(el.muted).toBe(true);
    expect(screen.queryByRole('button', { name: 'Play video' })).toBeNull();

    refuse = () => false; // a tap is what the browser was waiting for
    fireEvent.click(screen.getByRole('button', { name: 'Turn sound on' }));
    await settle();
    expect(el.muted).toBe(false);
    expect(screen.getByRole('button', { name: 'Turn sound off' })).toBeInTheDocument();
  });

  it('offers a play button when the browser will not start the video at all', async () => {
    refuse = () => true;
    const post = videoPost('clip');
    const { container } = render(card(post));
    await settle();
    refuse = () => false;
    fireEvent.click(screen.getByRole('button', { name: 'Play video' }));
    await settle();
    expect(playing.has(videoOf(container, post.videoUrl!))).toBe(true);
    expect(screen.queryByRole('button', { name: 'Play video' })).toBeNull();
  });

  it('stops under a sheet and while the phone is locked, then carries on', async () => {
    setSoundChoice(true);
    const post = videoPost('clip');
    const { rerender } = render(card(post));
    await settle();
    expect(audible()).toHaveLength(1);

    rerender(card(post, { covered: true }));
    await settle();
    expect([...playing]).toEqual([]);
    rerender(card(post));
    await settle();
    expect(audible()).toHaveLength(1);

    hidden = true;
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect([...playing]).toEqual([]);
    hidden = false;
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await settle();
    expect(audible()).toHaveLength(1);
  });

  it('stays paused after a sheet closes if the person had paused it', async () => {
    const post = videoPost('clip');
    const { rerender } = render(card(post));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    rerender(card(post, { covered: true }));
    await settle();
    rerender(card(post));
    await settle();
    expect([...playing]).toEqual([]);
    expect(screen.getByRole('button', { name: 'Play video' })).toBeInTheDocument();
  });

  it('shows the true position, also for recordings that do not know their own length', async () => {
    const post = videoPost('clip', { durationSec: 8 });
    const { container } = render(card(post));
    await settle();
    const el = videoOf(container, post.videoUrl!);
    Object.defineProperty(el, 'duration', { value: Infinity, configurable: true });
    el.currentTime = 2;
    fireEvent(el, new Event('timeupdate'));
    expect(screen.getByTestId('video-progress').style.width).toBe('25%');
  });
});

describe('other full-screen places', () => {
  it('shows a fresh capture exactly as the feed will, an uploaded sideways one included', () => {
    const { container, rerender } = render(<CapturePreview key="a" photoUrl="data:image/jpeg;base64,up" />);
    arrive(screen.getByAltText('Your photo') as HTMLImageElement, 1080, 1920);
    expect(fitOf(container)).toBe('full-height');

    rerender(<CapturePreview key="b" photoUrl="data:image/jpeg;base64,wide" />);
    arrive(screen.getByAltText('Your photo') as HTMLImageElement, 1280, 720);
    expect(fitOf(container)).toBe('full-width');
    expect(screen.queryByRole('button', { name: /sound/i })).toBeNull();
  });

  it('plays a fresh recording with a sound button, and goes quiet while it is being posted', async () => {
    const preview = (covered: boolean) => (
      <CapturePreview photoUrl="data:image/jpeg;base64,poster" videoUrl="blob:clip" durationSec={4} covered={covered}>
        <button type="button">Post it</button>
      </CapturePreview>
    );
    const { container, rerender } = render(preview(false));
    await settle();
    const clip = videoOf(container, 'blob:clip');
    expect(playing.has(clip)).toBe(true);
    expect(screen.getByRole('button', { name: 'Post it' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Turn sound on' }));
    expect(audible()).toEqual([clip]);
    rerender(preview(true));
    expect(audible()).toEqual([]);
  });

  const prompt: DailyPrompt = {
    id: 'p',
    question: 'What is in front of you?',
    locked: false,
    answeredBy: ['robin'],
    responses: [
      {
        id: 'r1',
        authorId: 'robin',
        mediaType: 'video',
        mediaUrl: '/media/answer.jpg',
        videoUrl: '/media/answer.mp4',
        timestamp: 'now',
        visualReplies: [
          { id: 'v1', authorId: 'robin', mediaType: 'video', mediaUrl: '/media/reply.jpg', videoUrl: '/media/reply.mp4', timestamp: 'now' },
        ],
      },
    ],
  };
  const viewer = (over = {}) => (
    <DailyPromptViewer
      prompt={prompt}
      initialIndex={0}
      friendsMap={FRIENDS}
      hasUserAnswered
      expiresAt={Date.now() + 60_000}
      onClose={vi.fn()}
      onSelectFriend={vi.fn()}
      onOpenPromptAnswer={vi.fn()}
      onOpenVisualReply={vi.fn()}
      onShowToast={vi.fn()}
      {...over}
    />
  );

  it('keeps a prompt answer moving when the browser refuses its sound, and silent under the camera', async () => {
    refuse = (el) => !el.muted;
    const { container, rerender } = render(viewer());
    await settle();
    const el = videoOf(container, '/media/answer.mp4');
    expect(playing.has(el)).toBe(true);
    expect(el.muted).toBe(true);
    expect(screen.getByRole('button', { name: 'Turn sound on' })).toBeInTheDocument();

    rerender(viewer({ covered: true }));
    await settle();
    expect([...playing]).toEqual([]);
  });

  it('never lets an answer and the visual reply on top of it sound together', async () => {
    const { container } = render(viewer());
    await settle();
    expect(audible()).toEqual([videoOf(container, '/media/answer.mp4')]);
    fireEvent.click(screen.getByAltText('Reply from Robin'));
    await settle();
    expect([...playing]).toEqual([videoOf(container, '/media/reply.mp4')]);
  });

  it('gives a visual reply the same shape rule and sound button', async () => {
    const { container } = render(viewer());
    await settle();
    fireEvent.click(screen.getByAltText('Reply from Robin'));
    await settle();
    const el = videoOf(container, '/media/reply.mp4');
    Object.defineProperty(el, 'videoWidth', { value: 1280, configurable: true });
    Object.defineProperty(el, 'videoHeight', { value: 960, configurable: true });
    fireEvent(el, new Event('loadedmetadata'));
    expect(el.closest('[data-fit]')?.getAttribute('data-fit')).toBe('full-width');

    expect(el.muted).toBe(false);
    fireEvent.click(screen.getAllByRole('button', { name: 'Turn sound off' }).at(-1)!);
    expect(el.muted).toBe(true);
  });
});
