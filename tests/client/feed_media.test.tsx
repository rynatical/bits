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
import { installFakePlayback } from './fakeMedia.ts';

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

let playback: ReturnType<typeof installFakePlayback>;
let hidden = false;

beforeEach(() => {
  setSoundChoice(null);
  hidden = false;
  playback = installFakePlayback();
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (hidden ? 'hidden' : 'visible'));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  playback.restore();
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
  /** What decides where the header ends up: the card's own spacing, and everything before it that takes up room. */
  const placeOf = (c: HTMLElement) => {
    const article = c.querySelector('article')!;
    const before = [...article.children].slice(0, [...article.children].indexOf(header()));
    return {
      card: [...article.classList].filter((name) => !LOOK.test(name) && name !== 'protected-media').sort(),
      before: before.filter((el) => !el.classList.contains('absolute')).length,
    };
  };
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

  it('opens the author from the picture, the name and the time, on at least 44 px', () => {
    const onSelectFriend = vi.fn();
    render(card(photoPost(), { onSelectFriend }));
    const name = screen.getByRole('button', { name: 'Robin Test' });
    // A finger's width over picture, name and time together, without moving any of them
    expect(name).toHaveClass('after:absolute', 'after:inset-x-0', 'after:-inset-y-0.5');
    expect(name).not.toHaveClass('relative');
    expect(name.parentElement!.parentElement).toHaveClass('relative', 'h-10');
    fireEvent.click(name);
    fireEvent.click(screen.getByRole('button', { name: 'View Robin Test' }));
    expect(onSelectFriend.mock.calls).toEqual([['robin'], ['robin']]);
  });

  it('says what a video reply answers', () => {
    render(card(kinds[5][1]));
    expect(screen.getByRole('button', { name: /Video reply to Kim/ })).toBeInTheDocument();
  });

  it.each(kinds)('draws the same header and buttons on every kind, also for an earlier post: %s', (_kind, post) => {
    const plain = { ...post, durationSec: undefined, isOlder: true };
    const talk = render(card(talkPost({ isOlder: true }), { showSwipeHint: true }));
    const [sameHeader, sameActions, samePlace] = [bones(header()), bones(actions()), placeOf(talk.container)];
    talk.unmount();
    const { container } = render(card(plain, { showSwipeHint: true }));
    expect(header()).toHaveTextContent('Earlier');
    expect(actions()).toHaveTextContent('Flick up for next bit');
    expect(samePlace.card).toContain('pt-[calc(env(safe-area-inset-top,0px)+72px)]');
    expect(placeOf(container)).toEqual({ ...samePlace, before: 0 });
    expect(bones(header())).toBe(sameHeader);
    expect(bones(actions())).toBe(sameActions);
  });
});

describe('FeedCard picture', () => {
  /** Everything sharp enough to have edges: the picture's own box, without the blurred background. */
  const visibleInBox = (c: HTMLElement) =>
    [...c.querySelectorAll('img, [class*="inset-0"]:has(> video)')].filter(
      (el) => !el.classList.contains('blur-2xl') && !el.classList.contains('opacity-0')
    );

  it.each([
    ['a panorama', 1280, 320, 'full-width'],
    ['a wide photo', 1280, 720, 'full-width'],
    ['an upright photo', 720, 1280, 'full-height'],
  ])('shows only a blurred background until the photo itself says what shape it has: %s', (_what, width, height, fit) => {
    const { container } = render(card(photoPost({ proxyDataUrl: PROXY })));
    const [background, ...more] = imgs(container, PROXY);
    expect(more).toEqual([]);
    expect(background).toHaveClass('inset-0', 'w-full', 'h-full', 'blur-2xl');

    // Older versions never made it lower than 24 px, so its shape says nothing
    arrive(background, 32, 24);
    expect(fitOf(container)).toBeNull();
    expect(visibleInBox(container)).toEqual([]);

    const photo = screen.getByAltText('A photo') as HTMLImageElement;
    arrive(photo, width, height);
    expect(fitOf(container)).toBe(fit);
    expect(visibleInBox(container)).toEqual([photo]);
    // The box is exactly the picture's shape: nothing cut off, no gap at the edge
    expect(photo.parentElement!.style.aspectRatio).toBe(`${width} / ${height}`);
    expect(imgs(container, PROXY)).toEqual([background]);
  });

  it('does not build up a blurred copy strip by strip when there is no placeholder', () => {
    const { container } = render(card(photoPost()));
    const [background, photo] = imgs(container, '/media/photo.jpg');
    expect(background).toHaveClass('blur-2xl', 'opacity-0');
    arrive(photo, 1280, 720);
    expect(background).not.toHaveClass('opacity-0');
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

  it('darkens the picture behind everything at its foot, however long the caption is', () => {
    const { container } = render(card(photoPost({ caption: 'A long one. '.repeat(30) })));
    const fade = container.querySelector('.foot-fade')!;
    expect(fade).toHaveClass('absolute', '-top-24', '-z-10', 'pointer-events-none');
    // In the same block as the words, so it grows with them
    expect(fade.parentElement).toContainElement(screen.getByText(/A long one/));
    expect(fade.parentElement).toContainElement(screen.getByTestId('card-actions'));
    cleanup();
    expect(render(card(photoPost({ type: 'discussion', mediaUrl: undefined, text: 'Hi' }))).container.querySelector('.foot-fade')).toBeNull();
  });

  it('darkens the picture behind the name and the time, also where a notch pushes them down', () => {
    const { container } = render(card(photoPost()));
    // The header ends 72 + 40 px below the notch; the fade goes 6rem further
    expect(container.querySelector('.head-fade')).toHaveClass('top-0', 'h-[calc(env(safe-area-inset-top,0px)+112px+6rem)]');
    expect(container.querySelector('article')).toHaveClass('pt-[calc(env(safe-area-inset-top,0px)+72px)]');
    expect(screen.getByTestId('card-header')).toHaveClass('h-10');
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
    expect(playback.playing.has(videoOf(container, first.videoUrl!))).toBe(true);
    expect(playback.audible()).toEqual([]);

    fireEvent.click(screen.getAllByRole('button', { name: 'Turn sound on' })[0]);
    await settle();
    expect(playback.audible()).toEqual([videoOf(container, first.videoUrl!)]);

    rerender(feed('second'));
    await settle();
    expect(playback.audible()).toEqual([videoOf(container, second.videoUrl!)]);
    expect([...playback.playing]).toHaveLength(1);

    fireEvent.click(screen.getAllByRole('button', { name: 'Turn sound off' })[1]);
    rerender(feed('first'));
    await settle();
    expect(playback.playing.has(videoOf(container, first.videoUrl!))).toBe(true);
    expect(playback.audible()).toEqual([]);
  });

  it('lets only one video play, whichever started last', async () => {
    setSoundChoice(true);
    const [under, over] = [videoPost('under'), videoPost('over')];
    const { container, rerender } = render(<>{card(under)}</>);
    await settle();
    expect([...playback.playing]).toEqual([videoOf(container, under.videoUrl!)]);
    rerender(<>{[card(under), card(over)]}</>);
    await settle();
    expect([...playback.playing]).toEqual([videoOf(container, over.videoUrl!)]);
  });

  it('plays on silently and shows the button as off when the browser refuses sound', async () => {
    setSoundChoice(true);
    playback.refuse = (el) => !el.muted;
    const post = videoPost('clip');
    const { container } = render(card(post));
    await settle();
    const el = videoOf(container, post.videoUrl!);
    expect(playback.playing.has(el)).toBe(true);
    expect(el.muted).toBe(true);
    expect(screen.queryByRole('button', { name: 'Play video' })).toBeNull();

    playback.refuse = () => false; // a tap is what the browser was waiting for
    fireEvent.click(screen.getByRole('button', { name: 'Turn sound on' }));
    await settle();
    expect(el.muted).toBe(false);
    expect(screen.getByRole('button', { name: 'Turn sound off' })).toBeInTheDocument();
  });

  it('offers a play button when the browser will not start the video at all', async () => {
    playback.refuse = () => true;
    const post = videoPost('clip');
    const { container } = render(card(post));
    await settle();
    playback.refuse = () => false;
    fireEvent.click(screen.getByRole('button', { name: 'Play video' }));
    await settle();
    expect(playback.playing.has(videoOf(container, post.videoUrl!))).toBe(true);
    expect(screen.queryByRole('button', { name: 'Play video' })).toBeNull();
  });

  it('stops under a sheet and while the phone is locked, then carries on', async () => {
    setSoundChoice(true);
    const post = videoPost('clip');
    const { rerender } = render(card(post));
    await settle();
    expect(playback.audible()).toHaveLength(1);

    rerender(card(post, { covered: true }));
    await settle();
    expect([...playback.playing]).toEqual([]);
    rerender(card(post));
    await settle();
    expect(playback.audible()).toHaveLength(1);

    hidden = true;
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect([...playback.playing]).toEqual([]);
    hidden = false;
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await settle();
    expect(playback.audible()).toHaveLength(1);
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
    expect([...playback.playing]).toEqual([]);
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
    expect(playback.playing.has(clip)).toBe(true);
    expect(screen.getByRole('button', { name: 'Post it' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Turn sound on' }));
    expect(playback.audible()).toEqual([clip]);
    rerender(preview(true));
    expect(playback.audible()).toEqual([]);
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
    playback.refuse = (el) => !el.muted;
    const { container, rerender } = render(viewer());
    await settle();
    const el = videoOf(container, '/media/answer.mp4');
    expect(playback.playing.has(el)).toBe(true);
    expect(el.muted).toBe(true);
    expect(screen.getByRole('button', { name: 'Turn sound on' })).toBeInTheDocument();

    rerender(viewer({ covered: true }));
    await settle();
    expect([...playback.playing]).toEqual([]);
  });

  it('never lets an answer and the visual reply on top of it sound together', async () => {
    const { container } = render(viewer());
    await settle();
    expect(playback.audible()).toEqual([videoOf(container, '/media/answer.mp4')]);
    fireEvent.click(screen.getByAltText('Reply from Robin'));
    await settle();
    expect([...playback.playing]).toEqual([videoOf(container, '/media/reply.mp4')]);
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
