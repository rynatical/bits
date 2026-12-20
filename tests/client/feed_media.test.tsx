// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitsApi } from '../../src/api/client.ts';
import { AudioBubble } from '../../src/components/AudioBubble.tsx';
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
    const [photo, ...others] = imgs(container, '/media/photo.jpg');
    expect(others).toEqual([]);
    arrive(photo, 1280, 720);
    expect(imgs(container, '/media/photo.jpg')[0]).toHaveClass('blur-2xl');
  });

  it('gives a video its own shape, whatever shape its first picture has', async () => {
    const { container } = render(card(videoPost('a')));
    arrive(screen.getByAltText('A photo') as HTMLImageElement, 720, 960);
    expect(fitOf(container)).toBe('full-height');
    const video = videoOf(container, '/media/a.mp4');
    Object.defineProperty(video, 'videoWidth', { value: 1280, configurable: true });
    Object.defineProperty(video, 'videoHeight', { value: 720, configurable: true });
    fireEvent(video, new Event('loadedmetadata'));
    expect(fitOf(container)).toBe('full-width');
    expect(video.parentElement!.parentElement!.style.aspectRatio).toBe('1280 / 720');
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

  describe('a long caption', () => {
    const long = 'What a day that was. '.repeat(19);
    /** jsdom lays nothing out: says how high the words are and how much of them has room. */
    const measured = (words: number, room: number) => {
      vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(words);
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(room);
    };

    it('is shortened, and opens and closes with a tap', () => {
      measured(300, 64);
      render(card(photoPost({ caption: long })));
      const caption = screen.getByText(long.trim());
      expect(caption).toHaveClass('line-clamp-3');
      fireEvent.click(screen.getByRole('button', { name: 'more' }));
      expect(caption).not.toHaveClass('line-clamp-3');
      expect(caption).toHaveClass('overflow-y-auto');
      fireEvent.click(screen.getByRole('button', { name: 'less' }));
      expect(caption).toHaveClass('line-clamp-3');
    });

    it('is short again when the person comes back to it', () => {
      measured(300, 64);
      const post = photoPost({ caption: long });
      const { rerender } = render(card(post));
      fireEvent.click(screen.getByRole('button', { name: 'more' }));
      rerender(card(post, { isActive: false }));
      rerender(card(post));
      expect(screen.getByRole('button', { name: 'more' })).toBeInTheDocument();
    });

    it('needs no button when all of it has room', () => {
      measured(64, 64);
      render(card(photoPost({ caption: 'Low tide' })));
      expect(screen.queryByRole('button', { name: 'more' })).toBeNull();
    });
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

  it('has it on every later video on an iPhone too, which only lets an element sound that a tap has touched', async () => {
    const own = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'muted')!;
    const [silenced, touched] = [new WeakSet<object>(), new WeakSet<object>()];
    let inTap = false;
    Object.defineProperty(HTMLMediaElement.prototype, 'muted', {
      configurable: true,
      get(this: HTMLMediaElement) {
        return silenced.has(this);
      },
      set(this: HTMLMediaElement, on: boolean) {
        if (on) silenced.add(this);
        else silenced.delete(this);
        if (!on && inTap) touched.add(this);
      },
    });
    playback.refuse = (el) => !el.muted && !touched.has(el);
    try {
      const posts = ['a', 'b', 'c', 'd'].map((id) => videoPost(id));
      const feed = (at: number) => <>{posts.map((post, i) => Math.abs(i - at) <= 1 && card(post, { isActive: i === at }))}</>;
      const { container, rerender } = render(feed(0));
      await settle();
      inTap = true;
      fireEvent.click(screen.getAllByRole('button', { name: 'Turn sound on' })[0]);
      inTap = false;
      for (const at of [1, 2, 3]) {
        rerender(feed(at));
        await settle();
        expect(playback.audible()).toEqual([videoOf(container, posts[at].videoUrl!)]);
      }
    } finally {
      Object.defineProperty(HTMLMediaElement.prototype, 'muted', own);
    }
  });

  it('stops a recording that is being listened to when a video starts', async () => {
    render(<AudioBubble audioUrl="/media/memo.m4a" durationSec={5} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play voice recording' }));
    await settle();
    expect(playback.audible()).toHaveLength(1);

    const post = videoPost('clip');
    const { container } = render(card(post));
    await settle();
    expect([...playback.playing]).toEqual([videoOf(container, post.videoUrl!)]);
    expect(screen.getByRole('button', { name: 'Play voice recording' })).toBeInTheDocument();
  });

  it.each([
    ['it has no sound track', { audioTracks: { length: 0 } }, true],
    ['it has one', { audioTracks: { length: 1 } }, false],
    ['Firefox says it has none', { mozHasAudio: false }, true],
    ['the browser does not say', {}, false],
  ])('only offers sound where there can be some: %s', async (_, knows, silent) => {
    const { container } = render(card(videoPost('clip')));
    await settle();
    const el = videoOf(container, '/media/clip.mp4');
    // Safari lists the tracks a moment after it knows the size, so only a video that moves is asked
    Object.defineProperty(el, 'audioTracks', { configurable: true, value: { length: 0 } });
    el.currentTime = 0; // elements are shared, and jsdom leaves it where the last test stopped
    fireEvent(el, new Event('loadedmetadata'));
    fireEvent(el, new Event('timeupdate'));
    expect(screen.getByRole('button', { name: 'Turn sound on' })).toBeInTheDocument();
    Reflect.deleteProperty(el, 'audioTracks');
    for (const [name, value] of Object.entries(knows)) Object.defineProperty(el, name, { configurable: true, value });
    el.currentTime = 1;
    fireEvent(el, new Event('timeupdate'));
    try {
      expect(screen.queryByText('No sound') !== null).toBe(silent);
      expect(screen.queryByRole('button', { name: 'Turn sound on' }) === null).toBe(silent);
    } finally {
      for (const name of Object.keys(knows)) Reflect.deleteProperty(el, name);
    }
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

  it('scrubs the video smoothly on drag without showing Play, displays scrub time, and resumes on release', async () => {
    const post = videoPost('clip', { durationSec: 12 });
    const { container } = render(card(post));
    await settle();
    const el = videoOf(container, post.videoUrl!);
    Object.defineProperty(el, 'duration', { value: 12, configurable: true });
    expect(playback.playing.has(el)).toBe(true);

    const slider = screen.getByRole('slider', { name: 'Seek video' });
    slider.getBoundingClientRect = () =>
      ({ left: 100, right: 300, width: 200, top: 0, bottom: 44, height: 44, x: 100, y: 0, toJSON: () => {} }) as DOMRect;

    fireEvent.pointerDown(slider, { pointerId: 1, button: 0, clientX: 150 }); // 25% -> 3s
    expect(el.currentTime).toBeCloseTo(3, 2);
    expect(screen.getByTestId('video-progress').style.width).toBe('25%');
    expect(screen.getByTestId('video-scrub-time')).toHaveTextContent('0:03 / 0:12');
    expect(playback.playing.has(el)).toBe(false);
    expect(screen.queryByRole('button', { name: 'Play video' })).toBeNull();

    fireEvent.pointerMove(slider, { pointerId: 1, clientX: 200 }); // 50% -> 6s
    expect(el.currentTime).toBeCloseTo(6, 2);
    expect(screen.getByTestId('video-progress').style.width).toBe('50%');
    expect(screen.getByTestId('video-scrub-time')).toHaveTextContent('0:06 / 0:12');

    fireEvent.pointerUp(slider, { pointerId: 1, clientX: 200 });
    await settle();
    expect(screen.queryByTestId('video-scrub-time')).toBeNull();
    expect(playback.playing.has(el)).toBe(true);
  });

  it('stays paused after scrubbing when explicitly paused and supports keyboard seeking', async () => {
    const post = videoPost('clip', { durationSec: 20 });
    const { container } = render(card(post));
    await settle();
    const el = videoOf(container, post.videoUrl!);
    Object.defineProperty(el, 'duration', { value: 20, configurable: true });

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(playback.playing.has(el)).toBe(false);

    const slider = screen.getByRole('slider', { name: 'Seek video' });
    slider.getBoundingClientRect = () =>
      ({ left: 0, right: 200, width: 200, top: 0, bottom: 44, height: 44, x: 0, y: 0, toJSON: () => {} }) as DOMRect;

    fireEvent.pointerDown(slider, { pointerId: 2, button: 0, clientX: 100 }); // 50% -> 10s
    fireEvent.pointerUp(slider, { pointerId: 2, clientX: 100 });
    await settle();
    expect(el.currentTime).toBeCloseTo(10, 2);
    expect(playback.playing.has(el)).toBe(false);

    fireEvent.keyDown(slider, { key: 'ArrowRight' }); // +5% -> 11s
    expect(el.currentTime).toBeCloseTo(11, 2);
    fireEvent.keyDown(slider, { key: 'ArrowLeft' }); // -5% -> 10s
    expect(el.currentTime).toBeCloseTo(10, 2);
  });

  it('tapping the video screen toggles mute/unmute, while vertical scroll gestures do not', async () => {
    const post = videoPost('clip');
    const { container } = render(card(post));
    await settle();
    const el = videoOf(container, post.videoUrl!);
    const surface = screen.getByTestId('video-gesture-surface');
    expect(el.muted).toBe(true);

    // Short tap -> unmutes & shows HUD
    fireEvent.pointerDown(surface, { pointerId: 3, button: 0, clientX: 180, clientY: 300 });
    fireEvent.pointerUp(surface, { pointerId: 3, clientX: 181, clientY: 301 });
    fireEvent.click(surface); // trailing synthetic click must NOT double-toggle!
    await settle();
    expect(el.muted).toBe(false);
    expect(screen.getByTestId('video-sound-hud')).toBeInTheDocument();

    // Vertical scroll gesture (> 10px) -> must NOT mute!
    fireEvent.pointerDown(surface, { pointerId: 4, button: 0, clientX: 180, clientY: 300 });
    fireEvent.pointerMove(surface, { pointerId: 4, clientX: 180, clientY: 260 });
    fireEvent.pointerUp(surface, { pointerId: 4, clientX: 180, clientY: 260 });
    await settle();
    expect(el.muted).toBe(false);

    // Second short tap -> mutes again
    fireEvent.pointerDown(surface, { pointerId: 5, button: 0, clientX: 180, clientY: 300 });
    fireEvent.pointerUp(surface, { pointerId: 5, clientX: 180, clientY: 300 });
    await settle();
    expect(el.muted).toBe(true);
  });

  it('tap-and-hold pauses smoothly without showing Play or toggling mute, suppresses contextmenu toast, and resumes on release', async () => {
    vi.useFakeTimers();
    try {
      const onShowToast = vi.fn();
      const post = videoPost('clip');
      const { container } = render(card(post, { onShowToast }));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      const el = videoOf(container, post.videoUrl!);
      const surface = screen.getByTestId('video-gesture-surface');
      expect(playback.playing.has(el)).toBe(true);
      expect(el.muted).toBe(true);

      // Hold finger down >= 220ms -> pauses cleanly without center Play button
      fireEvent.pointerDown(surface, { pointerId: 6, button: 0, clientX: 150, clientY: 300 });
      act(() => void vi.advanceTimersByTime(250));
      expect(playback.playing.has(el)).toBe(false);
      expect(screen.getByTestId('video-hold-paused')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Play video' })).toBeNull();

      // Browser long-press contextmenu must be prevented quietly without toast spam
      const ctx = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      surface.dispatchEvent(ctx);
      expect(ctx.defaultPrevented).toBe(true);
      expect(onShowToast).not.toHaveBeenCalled();

      // Lift finger -> resumes playback without changing mute state
      fireEvent.pointerUp(surface, { pointerId: 6, clientX: 150, clientY: 300 });
      fireEvent.click(surface); // trailing synthetic click suppressed
      await act(async () => {
        vi.advanceTimersByTime(150);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(playback.playing.has(el)).toBe(true);
      expect(el.muted).toBe(true);
      expect(screen.queryByTestId('video-hold-paused')).toBeNull();

      // Moving > 10px before 220ms cancels hold (scrolling stays smooth!)
      fireEvent.pointerDown(surface, { pointerId: 7, button: 0, clientX: 150, clientY: 300 });
      fireEvent.pointerMove(surface, { pointerId: 7, clientX: 150, clientY: 250 });
      act(() => void vi.advanceTimersByTime(300));
      expect(playback.playing.has(el)).toBe(true);
      expect(screen.queryByTestId('video-hold-paused')).toBeNull();
      fireEvent.pointerUp(surface, { pointerId: 7, clientX: 150, clientY: 250 });

      // Lifting off-card (window pointerup) also safely resumes playback
      fireEvent.pointerDown(surface, { pointerId: 8, button: 0, clientX: 150, clientY: 300 });
      act(() => void vi.advanceTimersByTime(250));
      expect(playback.playing.has(el)).toBe(false);
      fireEvent.pointerUp(window);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(playback.playing.has(el)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not double-toggle mute on delayed mobile synthetic clicks, and hold-to-pause never mutes an unmuted track on release', async () => {
    vi.useFakeTimers();
    try {
      const post = videoPost('clip');
      const { container } = render(card(post));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      const el = videoOf(container, post.videoUrl!);
      const surface = screen.getByTestId('video-gesture-surface');
      expect(el.muted).toBe(true);

      // 1. Short tap followed by a delayed mobile Safari click (120ms later) must unmute ONCE, not toggle back!
      fireEvent.pointerDown(surface, { pointerId: 10, button: 0, clientX: 160, clientY: 300 });
      fireEvent.pointerUp(surface, { pointerId: 10, clientX: 160, clientY: 300 });
      expect(el.muted).toBe(false);
      act(() => void vi.advanceTimersByTime(120));
      fireEvent.click(surface);
      expect(el.muted).toBe(false);

      // 2. While unmuted and playing, hold to pause for 1s, release, and receive a delayed synthetic click (150ms later):
      // video must resume playing AND remain unmuted!
      fireEvent.pointerDown(surface, { pointerId: 11, button: 0, clientX: 160, clientY: 300 });
      act(() => void vi.advanceTimersByTime(1000));
      expect(playback.playing.has(el)).toBe(false);
      fireEvent.pointerUp(surface, { pointerId: 11, clientX: 160, clientY: 300 });
      act(() => void vi.advanceTimersByTime(150));
      fireEvent.click(surface);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(playback.playing.has(el)).toBe(true);
      expect(el.muted).toBe(false);

      // 3. Same when released via window pointerup (e.g. finger drifted while holding)
      fireEvent.pointerDown(surface, { pointerId: 12, button: 0, clientX: 160, clientY: 300 });
      act(() => void vi.advanceTimersByTime(500));
      expect(playback.playing.has(el)).toBe(false);
      fireEvent.pointerUp(window);
      act(() => void vi.advanceTimersByTime(150));
      fireEvent.click(surface);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(playback.playing.has(el)).toBe(true);
      expect(el.muted).toBe(false);

      // 4. An intentional rapid follow-up tap (pointerDown -> pointerUp) still mutes immediately
      fireEvent.pointerDown(surface, { pointerId: 13, button: 0, clientX: 160, clientY: 300 });
      fireEvent.pointerUp(surface, { pointerId: 13, clientX: 160, clientY: 300 });
      expect(el.muted).toBe(true);
      act(() => void vi.advanceTimersByTime(120));
      fireEvent.click(surface);
      expect(el.muted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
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

  it('says that a recording without a microphone has no sound, and why it ended early', async () => {
    render(<CapturePreview photoUrl="data:image/jpeg;base64,a" videoUrl="blob:clip" silent endedBecause="The recording ended when the phone was turned." />);
    await settle();
    expect(screen.getByText('No sound')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /sound/i })).toBeNull();
    expect(screen.getByText('The recording ended when the phone was turned.')).toBeInTheDocument();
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
