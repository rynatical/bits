// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CapturePreview } from '../../src/components/CapturePreview.tsx';
import { DailyPromptViewer } from '../../src/components/DailyPromptViewer.tsx';
import { FeedCard } from '../../src/components/FeedCard.tsx';
import { MediaLightbox } from '../../src/components/MediaLightbox.tsx';
import { PictureTile } from '../../src/components/ProfileTiles.tsx';
import { DailyPrompt, FeedPost, Friend } from '../../src/types.ts';
import { setSoundChoice } from '../../src/utils/videoStage.ts';
import { installServer, server, wait as waitAtOnce } from './appServer.ts';
import { installFiles } from './fakeFiles.ts';
import { installFakePlayback } from './fakeMedia.ts';

const KIM = { id: 'kim', handle: 'kim', name: 'Kim Test', firstName: 'Kim', initials: 'KT', bio: '', avatarGradient: '#333', metViaNfcDate: '', mutualFriendIds: [] } as Friend;
const photo = (n: number | string, over: Partial<FeedPost> = {}): FeedPost => ({
  id: `p${n}`, authorId: 'kim', type: 'photo', timestamp: 'Just now', mediaUrl: `/media/${n}.jpg`, caption: 'Low tide', replies: [], ...over,
});
const clip = (n: number | string, over: Partial<FeedPost> = {}) =>
  photo(n, { type: 'video', videoUrl: `/media/${n}.mp4`, durationSec: 8, caption: 'Waves', ...over });

const card = (post: FeedPost, over: Partial<React.ComponentProps<typeof FeedCard>> = {}) => (
  <FeedCard
    key={post.id}
    post={post}
    friendsMap={{ kim: KIM }}
    isActive
    dockVisible
    onSelectFriend={vi.fn()}
    onOpenComments={vi.fn()}
    onStartVideoReply={vi.fn()}
    onShowToast={vi.fn()}
    {...over}
  />
);

/** In small steps, because React only goes on between them. */
const wait = async (ms: number) => {
  const step = ms > 2000 ? 200 : 20;
  for (let left = ms; left > 0; left -= step) await waitAtOnce(Math.min(step, left));
};

let files: ReturnType<typeof installFiles>;
let playback: ReturnType<typeof installFakePlayback>;

beforeEach(() => {
  vi.useFakeTimers();
  setSoundChoice(null);
  installServer();
  server.takes = 20;
  playback = installFakePlayback();
  files = installFiles();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  playback.restore();
  vi.useRealTimers();
});

const online = () => act(async () => void window.dispatchEvent(new Event('online')));
const tryAgain = () => screen.queryByRole('button', { name: 'Try again' });
const controls = () => ['Play', 'Pause', 'Play video', 'Turn sound on', 'Turn sound off'].filter((name) => screen.queryByRole('button', { name }));
const videoIn = (c: HTMLElement) => c.querySelector('video')!;
const questions = () => server.calls.filter((call) => call.startsWith('GET /media/')).length;

const CAN_RETURN: [string, () => void][] = [
  ['the connection is gone', () => (server.offline = true)],
  ['the server has a fault', () => (server.failing = { status: 500 })],
  ['only the proxy answers', () => (server.restarting = true)],
  ['the server is too busy', () => (server.failing = { status: 429, waitSec: 5 })],
  ['a wifi wants a sign-in first', () => (server.captured = true)],
];
const worksAgain = () => Object.assign(server, { offline: false, failing: null, restarting: false, captured: false, silent: false });

describe.each([
  ['photo', photo(1)],
  ['video', clip(1)],
] as const)('a %s that does not load', (kind, post) => {
  it.each(CAN_RETURN)('says so when %s, offers another try, and comes by itself', async (_, goesWrong) => {
    goesWrong();
    const { container } = render(card(post));
    await wait(500);
    expect(screen.getByText(`This ${kind} hasn't loaded yet.`)).toBeInTheDocument();
    expect(tryAgain()).toBeInTheDocument();
    expect(controls()).toEqual([]);
    expect(container.textContent).not.toMatch(/Loading|phone|internet|available/);

    await wait(5 * 60_000);
    worksAgain();
    await wait(61_000);
    expect(screen.queryByText(/hasn't loaded/)).toBeNull();
    expect(tryAgain()).toBeNull();
    expect(container.querySelector('[data-fit]')).toBeInTheDocument();
    if (kind === 'video') expect(playback.playing.has(videoIn(container))).toBe(true);
  });

  it('comes at once when the connection returns, and when asked', async () => {
    server.offline = true;
    const { container, unmount } = render(card(post));
    await wait(5 * 60_000);
    worksAgain();
    await online();
    await wait(300);
    expect(container.querySelector('[data-fit]')).toBeInTheDocument();
    unmount();

    server.offline = true;
    render(card({ ...post, id: 'again', mediaUrl: '/media/2.jpg', videoUrl: post.videoUrl && '/media/2.mp4' }));
    await wait(5 * 60_000);
    worksAgain();
    fireEvent.click(tryAgain()!);
    await wait(300);
    expect(screen.queryByText(/hasn't loaded/)).toBeNull();
  });

  it('is not asked for again when it is gone from the server', async () => {
    server.files[post.videoUrl ?? post.mediaUrl!] = 'gone';
    render(card(post));
    await wait(500);
    expect(screen.getByText(`This ${kind} isn't available any more.`)).toBeInTheDocument();
    expect(tryAgain()).toBeNull();
    expect(controls()).toEqual([]);
    const before = [questions(), files.loads.length];
    await online();
    await wait(10 * 60_000);
    expect([questions(), files.loads.length]).toEqual(before);
  });

  it('makes room for a long caption while that is open', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(64);
    server.offline = true;
    render(card(post));
    await wait(500);
    expect(tryAgain()).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'more' }));
    expect(tryAgain()).toBeNull();
    expect(screen.queryByText(/hasn't loaded/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'less' }));
    expect(tryAgain()).toBeInTheDocument();
  });

  it('of your own can only be saved once it is there', async () => {
    const save = () => screen.queryByRole('button', { name: /Save/ });
    server.offline = true;
    render(card(post, { friendsMap: { kim: { ...KIM, isYou: true } } }));
    await wait(500);
    expect(save()).toBeNull();
    worksAgain();
    await online();
    await wait(300);
    expect(save()).toBeInTheDocument();
  });

  it('only blames the phone when the file is there and still does not work', async () => {
    files.unusable.add(post.videoUrl ?? post.mediaUrl!);
    render(card(post));
    await wait(500);
    expect(screen.getByText(kind === 'photo' ? "This photo can't be shown on this phone." : "This video can't play on this phone.")).toBeInTheDocument();
    expect(tryAgain()).toBeNull();
    expect(controls()).toEqual([]);
    const before = files.loads.length;
    await wait(10 * 60_000);
    expect(files.loads).toHaveLength(before);
  });

  it('asks less and less often', async () => {
    server.offline = true;
    render(card(post));
    await wait(60_000);
    expect(questions()).toBeLessThanOrEqual(8);
    const before = questions() + files.loads.length;
    await wait(10 * 60_000);
    expect(questions() + files.loads.length - before).toBeLessThanOrEqual(14);
  });

  it('stays quiet about it on the cards above and below', async () => {
    server.offline = true;
    const { rerender } = render(card(post, { isActive: false }));
    await wait(1000);
    expect(screen.queryByText(/hasn't loaded/)).toBeNull();
    rerender(card(post));
    await wait(300);
    expect(screen.getByText(`This ${kind} hasn't loaded yet.`)).toBeInTheDocument();
  });

  it('leaves everything else where it is', async () => {
    const shape = () =>
      ['card-header', 'card-actions'].map((id) => screen.getByTestId(id).className) +
      screen.getByText(post.caption!).parentElement!.className +
      screen.getByText(post.caption!).parentElement!.children.length;
    const first = render(card(post));
    await wait(500);
    const loaded = shape();
    first.unmount();
    server.offline = true;
    render(card({ ...post, mediaUrl: '/media/9.jpg', videoUrl: post.videoUrl && '/media/9.mp4' }));
    await wait(500);
    expect(screen.getByText(/hasn't loaded/)).toBeInTheDocument();
    expect(shape()).toBe(loaded);
  });

  it('shows that it tries when asked, also when that does not help', async () => {
    server.offline = true;
    render(card(post));
    await wait(500);
    fireEvent.click(tryAgain()!);
    await wait(200);
    expect(tryAgain()).toHaveAttribute('aria-busy', 'true');
    await wait(1000);
    expect(tryAgain()).toHaveAttribute('aria-busy', 'false');
  });
});

describe('a photo on a slow line', () => {
  it('says that it loads, then that it has not yet, and is not started over while it is on its way', async () => {
    files.takes = 40_000;
    const { container } = render(card(photo(1)));
    await wait(1000);
    expect(screen.getByText('Loading bit…')).toBeInTheDocument();
    await wait(24_000);
    expect(screen.getByText("This photo hasn't loaded yet.")).toBeInTheDocument();
    await wait(16_000);
    expect(files.loads.filter((url) => url === '/media/1.jpg')).toHaveLength(1);
    expect(container.querySelector('[data-fit]')).toBeInTheDocument();
    expect(screen.queryByText(/hasn't loaded/)).toBeNull();
  });

  it('is started over when the server was silent meanwhile', async () => {
    server.silent = true;
    const { container } = render(card(photo(1)));
    await wait(60_000);
    expect(screen.getByText("This photo hasn't loaded yet.")).toBeInTheDocument();
    server.silent = false;
    await wait(90_000);
    expect(container.querySelector('[data-fit]')).toBeInTheDocument();
  });
});

describe('a video whose line breaks', () => {
  it('goes on from where it was once there is a line again', async () => {
    const { container } = render(card(clip(1)));
    await wait(300);
    const video = videoIn(container);
    video.currentTime = 5;
    server.offline = true;
    await act(async () => files.cut(video));
    await wait(300);
    expect(screen.getByText("This video hasn't loaded yet.")).toBeInTheDocument();
    expect(controls()).toEqual([]);
    expect(container.querySelector('[data-fit]')).toBeInTheDocument(); // the shape is known, and stays

    video.currentTime = 0;
    Object.defineProperty(video, 'currentTime', { configurable: true, writable: true, value: 5 });
    worksAgain();
    await online();
    await wait(300);
    expect(screen.queryByText(/hasn't loaded/)).toBeNull();
    expect(video.currentTime).toBe(5);
    expect(playback.playing.has(video)).toBe(true);
    expect(controls()).toEqual(['Pause', 'Turn sound on']);
  });

  it('stays paused when the person had paused it', async () => {
    const { container } = render(card(clip(1)));
    await wait(300);
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    server.offline = true;
    await act(async () => files.cut(videoIn(container)));
    await wait(300);
    worksAgain();
    await online();
    await wait(300);
    expect(playback.playing.size).toBe(0);
    expect(controls()).toEqual(['Play', 'Play video', 'Turn sound on']);
  });

  it('says that it loads while it stands still for lack of data, and is fetched anew when nothing comes at all', async () => {
    const { container } = render(card(clip(1)));
    await wait(300);
    const loads = files.loads.length;
    fireEvent(videoIn(container), new Event('waiting'));
    await wait(1200);
    expect(screen.getByText('Loading bit…')).toBeInTheDocument();
    for (let i = 0; i < 30; i++) {
      fireEvent(videoIn(container), new Event('progress')); // slow, but it comes
      await wait(1000);
    }
    expect(files.loads).toHaveLength(loads);
    await wait(22_000);
    expect(files.loads.length).toBeGreaterThan(loads);
    expect(screen.queryByText('Loading bit…')).toBeNull();
  });

  it('still recovers when Chrome sends timeupdate after waiting without moving', async () => {
    const { container } = render(card(clip(1)));
    await wait(300);
    const video = videoIn(container);
    video.currentTime = 2;
    fireEvent(video, new Event('timeupdate'));
    // Buffer runs dry slightly past the last timeupdate; Chrome still fires timeupdate ~250 ms later at the same spot
    video.currentTime = 2.2;
    const loads = files.loads.length;
    fireEvent(video, new Event('waiting'));
    await wait(250);
    fireEvent(video, new Event('timeupdate'));
    await wait(250);
    fireEvent(video, new Event('timeupdate'));

    await wait(1000);
    expect(screen.getByText('Loading bit…')).toBeInTheDocument();

    server.silent = true;
    await wait(42_000);
    expect(screen.getByText("This video hasn't loaded yet.")).toBeInTheDocument();
    expect(tryAgain()).toBeInTheDocument();

    worksAgain();
    await online();
    await wait(21_000);
    expect(files.loads.length).toBeGreaterThan(loads);
    expect(screen.queryByText(/hasn't loaded|Loading bit/)).toBeNull();
    expect(video.currentTime).toBe(2.2);
    expect(playback.playing.has(video)).toBe(true);
  });

  it('clears the wait once playback actually moves again, looping included, but not on a bare seek', async () => {
    const { container } = render(card(clip(1)));
    await wait(300);
    const video = videoIn(container);
    const loads = files.loads.length;

    // Stall, get a stagnant timeupdate, then real forward motion clears the wait without refetching
    video.currentTime = 2.2;
    fireEvent(video, new Event('waiting'));
    await wait(250);
    fireEvent(video, new Event('timeupdate'));
    await wait(1000);
    expect(screen.getByText('Loading bit…')).toBeInTheDocument();

    video.currentTime = 2.6;
    fireEvent(video, new Event('timeupdate'));
    expect(screen.queryByText('Loading bit…')).toBeNull();
    await wait(22_000);
    expect(files.loads).toHaveLength(loads);

    // Looping back near the start still counts as moving
    video.currentTime = 7.8;
    fireEvent(video, new Event('timeupdate'));
    fireEvent(video, new Event('waiting'));
    await wait(250);
    fireEvent(video, new Event('timeupdate'));
    await wait(1000);
    expect(screen.getByText('Loading bit…')).toBeInTheDocument();

    video.currentTime = 0.2;
    fireEvent(video, new Event('timeupdate'));
    expect(screen.queryByText('Loading bit…')).toBeNull();
    await wait(22_000);
    expect(files.loads).toHaveLength(loads);

    // Seeking to a new spot while stalled does not pretend data arrived
    fireEvent(video, new Event('waiting'));
    await wait(250);
    video.currentTime = 5;
    fireEvent(video, new Event('seeking'));
    fireEvent(video, new Event('timeupdate'));
    await wait(1000);
    expect(screen.getByText('Loading bit…')).toBeInTheDocument();
    await wait(22_000);
    expect(files.loads.length).toBeGreaterThan(loads);
    expect(screen.queryByText('Loading bit…')).toBeNull();
  });

  it('never says "can\'t play" when only the line broke while trying again', async () => {
    const { container } = render(card(clip(1)));
    await wait(300);
    const fails = () => act(async () => files.cut(videoIn(container)));
    for (let i = 0; i < 4; i++) {
      await fails();
      await wait(22); // the server has answered, and the video is being fetched again
      await fails();
      await wait(5000);
    }
    expect(container.textContent).not.toMatch(/can't play/);
  });
});

describe('a video that begins and then breaks every time', () => {
  it('is not fetched without end when the fault is in the file', async () => {
    files.breaksWith['/media/1.mp4'] = 3;
    render(card(clip(1)));
    await wait(5000);
    expect(screen.getByText("This video can't play on this phone.")).toBeInTheDocument();
    await wait(60_000);
    expect(files.loads.filter((url) => url.endsWith('.mp4')).length).toBeLessThanOrEqual(3);
  });

  it('is fetched less and less often when it is the line', async () => {
    files.breaksWith['/media/1.mp4'] = 2;
    const { container } = render(card(clip(1)));
    const loads = () => files.loads.filter((url) => url.endsWith('.mp4')).length;
    await wait(60_000);
    expect(loads()).toBeLessThanOrEqual(8);
    const before = loads();
    await wait(60_000);
    expect(loads() - before).toBeLessThanOrEqual(2);
    expect(container.textContent).not.toMatch(/can't play/);
  });

  it('does not carry its place over to the video after it', async () => {
    const first = render(card(clip(1)));
    await wait(300);
    const video = videoIn(first.container);
    Object.defineProperty(video, 'currentTime', { configurable: true, writable: true, value: 5 });
    files.takes = 1000;
    await act(async () => files.cut(video));
    await wait(100); // it is being fetched again
    first.unmount();
    video.currentTime = 0;
    const second = render(card(clip(2)));
    await wait(1500);
    expect(videoIn(second.container)).toBe(video); // elements are shared
    expect(video.currentTime).toBe(0);
  });
});

describe('the first picture of a video', () => {
  it('is not missed when the video itself is there', async () => {
    server.files['/media/1.jpg'] = 'gone';
    const { container } = render(card(clip(1)));
    await wait(500);
    expect(container.textContent).not.toMatch(/hasn't loaded|available/);
    expect(controls()).toEqual(['Pause', 'Turn sound on']);
  });
});

describe('a second layer that does not load', () => {
  const withLayer = (secondLayerUrl: string) => clip(1, { videoEdit: { brightness: 0, contrast: 0, secondLayerUrl } as FeedPost['videoEdit'] });
  it.each([
    ['/media/2.jpg', 'photo'],
    ['/media/2.mp4', 'video'],
  ])('%s says so in its own frame, and comes by itself', async (url, kind) => {
    server.files[url] = 'gone';
    const first = render(card(withLayer(url)));
    await wait(500);
    expect(screen.getByText(`This ${kind} isn't available any more.`)).toBeInTheDocument();
    expect(controls()).toEqual(['Pause', 'Turn sound on']); // the video itself is fine
    first.unmount();

    server.files = {};
    const original = server.offline;
    const { container } = render(card({ ...withLayer(url), id: 'b' }));
    server.offline = true;
    await wait(500);
    server.offline = original;
    await online();
    await wait(500);
    expect(container.textContent).not.toMatch(/hasn't loaded|available/);
  });
});

describe('a picture in a profile', () => {
  it('says what became of it instead of showing a broken picture, and still opens', async () => {
    const onOpen = vi.fn();
    server.files['/media/1.jpg'] = 'gone';
    const { container } = render(<PictureTile post={photo(1)} onOpen={onOpen} />);
    await wait(500);
    expect(screen.getByText("This photo isn't available any more.")).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Low tide/ }));
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it('offers another try that does not open the post, and comes by itself', async () => {
    const onOpen = vi.fn();
    server.offline = true;
    const { container } = render(<PictureTile post={clip(1)} onOpen={onOpen} />);
    await wait(500);
    expect(screen.getByText("This video hasn't loaded yet.")).toBeInTheDocument();
    expect(container.querySelector('img')).not.toBeVisible(); // the browser would draw its broken picture
    fireEvent.click(tryAgain()!);
    await wait(700);
    expect(onOpen).not.toHaveBeenCalled();
    worksAgain();
    await online();
    await wait(300);
    expect(screen.queryByText(/hasn't loaded/)).toBeNull();
    expect(container.querySelector('img')).toHaveAttribute('src', '/media/1.jpg');
    expect(container.querySelector('img')).toBeVisible();
  });

  it('is asked for together with all the others: a whole page of them is no flood', async () => {
    server.offline = true;
    render(<>{Array.from({ length: 20 }, (_, i) => <PictureTile key={i} post={photo(i)} />)}</>);
    await wait(60_000);
    expect(screen.getAllByText("This photo hasn't loaded yet.")).toHaveLength(20);
    expect(questions()).toBeLessThanOrEqual(8);
    expect(files.loads).toHaveLength(20);
    worksAgain();
    await online();
    await wait(300);
    expect(screen.queryByText(/hasn't loaded/)).toBeNull();
    expect(files.loads).toHaveLength(40);
  });
});

describe('other places that show media', () => {
  it('a picture over the whole screen says the same, and trying again does not close it', async () => {
    const onClose = vi.fn();
    server.offline = true;
    render(<MediaLightbox photoUrl="/media/1.jpg" videoUrl="/media/1.mp4" alt="Reply" header={null} onClose={onClose} />);
    await wait(500);
    fireEvent.click(tryAgain()!);
    expect(onClose).not.toHaveBeenCalled();
    expect(controls()).toEqual([]);
  });

  it('an answer to the Daily Prompt says the same, without a sound button', async () => {
    server.offline = true;
    const prompt = {
      id: 'q', question: 'What now?', locked: false, answeredBy: ['kim'],
      responses: [{ id: 'a', authorId: 'kim', mediaType: 'video', mediaUrl: '/media/1.jpg', videoUrl: '/media/1.mp4', timestamp: 'now', visualReplies: [] }],
    } as unknown as DailyPrompt;
    const props = { prompt, initialIndex: 0, friendsMap: { kim: KIM }, hasUserAnswered: true, expiresAt: 0 };
    render(
      <DailyPromptViewer {...props} onClose={vi.fn()} onSelectFriend={vi.fn()} onOpenPromptAnswer={vi.fn()} onOpenVisualReply={vi.fn()} onDeleted={vi.fn()} onShowToast={vi.fn()} />
    );
    await wait(500);
    expect(screen.getByText("This video hasn't loaded yet.")).toBeInTheDocument();
    expect(controls()).toEqual([]);
    worksAgain();
    await online();
    await wait(500);
    expect(controls()).toEqual(['Turn sound off']);
  });

  it('what was just picked is on the phone: nobody is asked about it', async () => {
    files.unusable.add('blob:video');
    render(<CapturePreview photoUrl="data:image/jpeg;base64,/9j/" videoUrl="blob:video" />);
    await wait(500);
    expect(screen.getByText("This video can't play on this phone.")).toBeInTheDocument();
    expect(controls()).toEqual([]);
    expect(questions()).toBe(0);
  });
});
