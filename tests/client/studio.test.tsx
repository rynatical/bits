// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoStudioPage } from '../../src/components/VideoStudioPage.tsx';
import { MakeError, RefusedFile } from '../../src/studio/engine.ts';
import { addTrack, createProject, StudioProject } from '../../src/studio/timeline.ts';
import { startVoiceover, VoiceError } from '../../src/studio/voiceover.ts';
import type { SendState } from '../../src/utils/useSend.ts';
import { saveVideo } from '../../src/studio/saveVideo.ts';

// jsdom has no canvas, video or sound, so the page runs on a stand-in for the engine. What the real
// one makes is checked in a browser; here it is about what the page asks for and what it publishes.
const engine = vi.hoisted(() => ({
  events: null as null | {
    onTime: (t: number) => void;
    onPlaying: (p: boolean) => void;
    onBroken: (broken: { trackId: string; goodSec: number }) => void;
  },
  project: null as unknown,
  soundLost: false,
  broken: null as null | { trackId: string; goodSec: number },
  make: vi.fn(),
  open: vi.fn(),
  play: vi.fn(),
  pause: vi.fn(),
  seek: vi.fn(),
  addPicture: vi.fn(),
  dispose: vi.fn(),
}));
vi.mock('../../src/studio/engine.ts', () => {
  class MakeError extends Error {
    constructor(readonly problem: string, readonly broken?: { trackId: string; goodSec: number }) {
      super(problem);
    }
  }
  class RefusedFile extends Error {}
  class StudioEngine {
    get soundLost() {
      return engine.soundLost;
    }
    get broken() {
      return engine.broken;
    }
    constructor(_canvas: unknown, _stage: unknown, events: typeof engine.events) {
      engine.events = events;
    }
    setProject = (p: unknown) => {
      engine.project = p;
    };
    open = async (...file: unknown[]) => (engine.project = await engine.open(...file));
    make = engine.make;
    play = engine.play;
    pause = engine.pause;
    seek = engine.seek;
    addPicture = engine.addPicture;
    dispose = engine.dispose;
  }
  return { MakeError, RefusedFile, StudioEngine };
});
vi.mock('../../src/studio/voiceover.ts', () => ({
  startVoiceover: vi.fn(),
  VoiceError: class extends Error {
    constructor(readonly problem: string) {
      super(problem);
    }
  },
}));

vi.mock('../../src/studio/saveVideo.ts', () => ({ saveVideo: vi.fn(), usesShareSheet: () => false }));

const CLIP = 'blob:http://localhost/my-clip';
const FINISHED = {
  file: new Blob(['finished'], { type: 'video/mp4' }),
  posterUrl: 'data:image/jpeg;base64,/9j/first-frame',
  durationSec: 8.2,
};

const current = () => engine.project as StudioProject;

async function openStudio(onPublish = vi.fn().mockResolvedValue(true), file?: Blob) {
  const onShowToast = vi.fn();
  const onBack = vi.fn();
  const onStopSending = vi.fn();
  const page = (sendStatus?: SendState) => (
    <VideoStudioPage
      videoUrl={CLIP}
      file={file}
      posterUrl="data:image/jpeg;base64,/9j/poster"
      initialCaption="Evening"
      sendStatus={sendStatus}
      onBack={onBack}
      onPublish={onPublish}
      onStopSending={onStopSending}
      onShowToast={onShowToast}
    />
  );
  const view = render(page());
  await screen.findByRole('button', { name: 'Record Voiceover' });
  const sending = (status: SendState) => view.rerender(page(status));
  return { ...view, onPublish, onStopSending, onShowToast, onBack, sending };
}
/** What Android's back button and the back swipe do. */
const pressBack = async () => {
  await act(() => new Promise((r) => setTimeout(r, 30)));
  window.history.back();
  await act(() => new Promise((r) => setTimeout(r, 60)));
};

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const slide = (label: string, value: number) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value: String(value) } });
const pickLayer = (file: File) =>
  fireEvent.change(screen.getByLabelText('Photo or clip to put on top'), { target: { files: [file] } });

/** What the browser makes of a length such as "calc(max(44px, 10%) + 40px)" in a lane this wide. */
const inPx = (css: string, lane: number): number =>
  new Function(
    'min',
    'max',
    `return ${css
      .replace(/calc/g, '')
      .replace(/([\d.]+)%/g, (_, n) => String((Number(n) / 100) * lane))
      .replace(/px/g, '')}`
  )(Math.min, Math.max);
/** The grips at both ends of a bar, which lie outside the stretch of time it stands for. */
const GRIPS = 40;

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:http://localhost/finished');
  URL.revokeObjectURL = vi.fn();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ blob: async () => new Blob(['clip'], { type: 'video/mp4' }) }));
  engine.project = null;
  engine.soundLost = false;
  engine.broken = null;
  engine.open.mockImplementation(async () => createProject({ sourceId: 'a', durationSec: 12, soundSec: 12 }));
  engine.make.mockResolvedValue(FINISHED);
  engine.addPicture.mockResolvedValue({ sourceId: 'b', sourceSec: Infinity });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('VideoStudioPage', () => {
  it("opens with the person's own clip and its sound, and nothing invented", async () => {
    const { container } = await openStudio();

    expect([...container.querySelectorAll('[data-track]')].map((el) => el.textContent)).toEqual([
      'Your clip · 12.0s',
      'Clip sound · 12.0s',
    ]);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).not.toMatch(/room tone|overlay|720p|MB|LUT|iPhone|metadata|signature/i);
  });

  it('gives the reason when the clip may not be shared', async () => {
    engine.open.mockRejectedValue(new RefusedFile('It is not from a phone camera.'));
    render(<VideoStudioPage videoUrl={CLIP} onBack={vi.fn()} onPublish={vi.fn()} onShowToast={vi.fn()} />);
    expect(await screen.findByText('It is not from a phone camera.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled();
  });

  it('opens a chosen file itself, not a copy of it read into memory', async () => {
    const file = new File(['x'], 'IMG_1.MOV', { type: 'video/quicktime' });
    await openStudio(undefined, file);
    expect(engine.open.mock.calls[0][0]).toBe(file);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("says so before anything else when the clip's sound cannot be played", async () => {
    engine.soundLost = true;
    const { onBack } = await openStudio();
    expect(screen.getByRole('dialog')).toHaveTextContent(/can't play (its|the) sound/);
    click('Go on without it');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    cleanup();
    const again = await openStudio();
    click('Go back');
    expect(again.onBack).toHaveBeenCalled();
    expect(onBack).not.toHaveBeenCalled();
  });

  describe('with a long clip', () => {
    beforeEach(() => {
      engine.open.mockImplementation(async () => createProject({ sourceId: 'a', durationSec: 180, soundSec: 180 }));
    });
    const strip = () => screen.getByRole('slider', { name: 'Which part of your clip' });
    const main = () => current().tracks[0];
    const drag = (el: Element, from: number, to: number) => {
      fireEvent.pointerDown(el, { clientX: from, pointerId: 1 });
      fireEvent.pointerMove(el, { clientX: (from + to) / 2, pointerId: 1 });
      fireEvent.pointerMove(el, { clientX: to, pointerId: 1 });
      fireEvent.pointerUp(el, { clientX: to, pointerId: 1 });
    };

    it('starts with the first 30 seconds and says what to do', async () => {
      const { container } = await openStudio();
      expect(screen.getByText('Choose up to 30 seconds')).toBeInTheDocument();
      expect(screen.getByText('0:00 to 0:30 of 3:00')).toBeInTheDocument();
      expect(container.querySelector('[data-track]')).toHaveTextContent('Your clip · 30.0s');
      // The handles have room around them in the lanes: 30 of 36 seconds, not 30 of 180.
      expect((container.querySelector('[data-track]') as HTMLElement).style.width).toContain('83.3');
    });

    it('slides the whole part along the clip by dragging the strip, all the way to the end', async () => {
      await openStudio();
      Object.defineProperty(strip(), 'clientWidth', { value: 360 });
      strip().getBoundingClientRect = () => ({ left: 0, width: 360 }) as DOMRect;
      // 30 of 180 s is 60 of 360 px wide, so 300 px of travel are 150 s.
      drag(strip(), 30, 130);
      expect(main()).toMatchObject({ start: 50, end: 80, offset: 50 });
      expect(engine.seek).toHaveBeenLastCalledWith(50);
      expect(strip()).toHaveAttribute('aria-valuetext', '0:50 to 1:20');
      drag(strip(), 130, 900);
      expect(main()).toMatchObject({ start: 150, end: 180 });
    });

    it('jumps to where the strip is touched', async () => {
      await openStudio();
      Object.defineProperty(strip(), 'clientWidth', { value: 360 });
      strip().getBoundingClientRect = () => ({ left: 0, width: 360 }) as DOMRect;
      fireEvent.pointerDown(strip(), { clientX: 230, pointerId: 1 });
      fireEvent.pointerUp(strip(), { clientX: 230, pointerId: 1 });
      expect(main()).toMatchObject({ start: 100, end: 130 });
    });

    it('moves by the second with the arrow keys', async () => {
      await openStudio();
      fireEvent.keyDown(strip(), { key: 'ArrowRight' });
      fireEvent.keyDown(strip(), { key: 'ArrowRight' });
      fireEvent.keyDown(strip(), { key: 'ArrowLeft' });
      expect(main()).toMatchObject({ start: 1, end: 31 });
    });

    it('holds the lanes still while a bar is dragged, and settles afterwards', async () => {
      const { container } = await openStudio();
      fireEvent.keyDown(strip(), { key: 'ArrowRight' });
      for (let i = 0; i < 60; i++) fireEvent.keyDown(strip(), { key: 'ArrowRight' });
      expect(main().start).toBe(61); // the lanes show 58 to 94
      const bar = container.querySelector('[data-track]') as HTMLElement;
      Object.defineProperty(bar.parentElement!, 'clientWidth', { value: 360 });
      const grip = bar.querySelector('[data-grip="start"]') as HTMLElement;
      fireEvent.pointerDown(grip, { clientX: 30, pointerId: 1 });
      fireEvent.pointerMove(grip, { clientX: 100, pointerId: 1 });
      fireEvent.pointerMove(grip, { clientX: 130, pointerId: 1 });
      expect(main()).toMatchObject({ start: 71, end: 91 });
      expect(inPx(bar.style.left, 360) + GRIPS / 2).toBeCloseTo(130, 0);
      fireEvent.pointerUp(grip, { clientX: 130, pointerId: 1 });
      expect(inPx(bar.style.left, 360) + GRIPS / 2).toBeCloseTo(80, 0);
    });

    it("cuts the clip's sound where the lane shows it, though the sound runs on beyond", async () => {
      const { container } = await openStudio();
      const bar = container.querySelectorAll('[data-track]')[1] as HTMLElement;
      Object.defineProperty(bar.parentElement!, 'clientWidth', { value: 360 });
      const grip = bar.querySelector('[data-grip="end"]') as HTMLElement;
      drag(grip, 360, 200);
      expect(current().tracks[1]).toMatchObject({ start: 0, end: 20 });
    });

    it('leaves a short clip without the strip', async () => {
      engine.open.mockImplementation(async () => createProject({ sourceId: 'a', durationSec: 12, soundSec: 12 }));
      await openStudio();
      expect(screen.queryByRole('slider', { name: 'Which part of your clip' })).toBeNull();
      expect(screen.queryByText('Choose up to 30 seconds')).toBeNull();
    });
  });

  it('says so when the clip cannot be opened', async () => {
    engine.open.mockRejectedValue(new Error('clip'));
    const onBack = vi.fn();
    render(<VideoStudioPage videoUrl={CLIP} onBack={onBack} onPublish={vi.fn()} onShowToast={vi.fn()} />);

    expect(await screen.findByText(/can't open that clip/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled();
    click('Back');
    expect(onBack).toHaveBeenCalled();
  });

  describe('the preview', () => {
    const ratioOf = (el: HTMLElement) => parseFloat(el.style.aspectRatio);
    const openOn = async (width: number, height: number, clip: [number, number]) => {
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(width);
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(height);
      engine.open.mockImplementation(async () => {
        Object.assign(screen.getByRole('img', { name: 'Preview of your video' }), { width: clip[0], height: clip[1] });
        return createProject({ sourceId: 'a', durationSec: 12, soundSec: 12 });
      });
      await openStudio();
      return screen.getByRole('img', { name: 'Preview of your video' });
    };

    it('cuts off the sides of a tall clip as the feed does on this phone', async () => {
      const preview = await openOn(393, 852, [720, 1280]);
      expect(ratioOf(preview)).toBeCloseTo(393 / 852);
      expect(preview).toHaveClass('object-cover');
      // The videos it is drawn from lie behind it and must not show at its sides
      expect(preview.parentElement).toHaveClass('absolute', 'inset-0', 'bg-black');
    });

    it.each([
      ['wide', [1280, 720]],
      ['square', [720, 720]],
    ] as [string, [number, number]][])('shows all of a %s clip', async (_shape, clip) => {
      const preview = await openOn(393, 852, clip);
      expect(preview.style.aspectRatio).toBe('');
      expect(preview).toHaveClass('object-contain');
    });

    it('shows all of a clip that is even narrower than the phone', async () => {
      expect(ratioOf(await openOn(320, 568, [590, 1280]))).toBeCloseTo(590 / 1280);
    });
  });

  it('tells the engine that the video is a reply, which takes room in the feed', async () => {
    render(<VideoStudioPage videoUrl={CLIP} isReply onBack={vi.fn()} onPublish={vi.fn()} onShowToast={vi.fn()} />);
    await screen.findByRole('button', { name: 'Record Voiceover' });
    expect(engine.open).toHaveBeenCalledWith(expect.any(Blob), true);
  });

  describe('with a damaged file', () => {
    const breaks = (trackId: string, goodSec: number) => act(() => engine.events!.onBroken({ trackId, goodSec }));

    it('says where the clip breaks off as soon as the preview finds out, and cuts it there', async () => {
      await openStudio();
      breaks(current().tracks[0].id, 4.97);
      expect(screen.getByRole('dialog', { name: 'Your clip breaks off' })).toHaveTextContent(/damaged after 4\.9 seconds\. Cut it there/);
      click('Cut it there');
      expect(current().tracks.map((t) => [t.start, t.end])).toEqual([[0, 4.9], [0, 4.9]]);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('says so at once when opening the clip already showed it', async () => {
      const project = createProject({ sourceId: 'a', durationSec: 12, soundSec: 12 });
      engine.open.mockResolvedValue(project);
      engine.broken = { trackId: project.tracks[0].id, goodSec: 4.97 };
      await openStudio();
      expect(screen.getByRole('dialog', { name: 'Your clip breaks off' })).toBeInTheDocument();
    });

    it('posts nothing when it turns out while the video is made, and keeps the edit', async () => {
      const { onPublish } = await openStudio();
      engine.make.mockRejectedValueOnce(new MakeError('broken', { trackId: current().tracks[0].id, goodSec: 4.97 }));
      click('Publish');
      await screen.findByRole('dialog', { name: 'Your clip breaks off' });
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      click('Keep editing');
      expect(current().tracks[0].end).toBe(12);
      expect(onPublish).not.toHaveBeenCalled();
    });

    it('names the clip on top when that one is damaged, and offers to take it away when nothing of it is left', async () => {
      engine.addPicture.mockResolvedValue({ sourceId: 'b', sourceSec: 6 });
      await openStudio();
      pickLayer(new File(['x'], 'b.mp4', { type: 'video/mp4' }));
      await waitFor(() => expect(current().tracks).toHaveLength(3));
      const layer = current().tracks[1].id;
      breaks(layer, 3.3);
      expect(screen.getByRole('dialog', { name: 'The clip on top breaks off' })).toHaveTextContent(/3\.3 seconds/);
      breaks(layer, 0.1);
      click('Remove it');
      expect(current().tracks.map((t) => t.kind)).toEqual(['main', 'sound']);
    });

    it('leads back to choosing when nothing of the clip can be read', async () => {
      const { onBack } = await openStudio();
      breaks(current().tracks[0].id, 0);
      expect(screen.getByRole('dialog')).toHaveTextContent(/no longer on this phone/);
      click('Go back');
      expect(onBack).toHaveBeenCalled();
    });

    it('tells when only the sound breaks off', async () => {
      await openStudio();
      breaks(current().tracks[1].id, 6.02);
      expect(screen.getByRole('dialog', { name: 'The sound of your clip breaks off' })).toHaveTextContent(/after 6\.0 seconds/);
      click('Go on');
      expect(current().tracks.map((t) => t.end)).toEqual([12, 6]);
    });
  });

  it('does not hand over a video that lacks a part, and says so', async () => {
    engine.make.mockRejectedValueOnce(new MakeError('incomplete'));
    const { onPublish } = await openStudio();
    click('Publish');
    expect(await screen.findByText(/part of the picture or the sound is missing/)).toBeInTheDocument();
    expect(onPublish).not.toHaveBeenCalled();
    click('Try again');
    await waitFor(() => expect(onPublish).toHaveBeenCalledTimes(1));
  });

  it('publishes one finished video, without sending the edits along to be applied twice', async () => {
    const { onPublish, unmount } = await openStudio();
    click('Light');
    slide('Brightness', 12);
    slide('Contrast', -5);
    click('Text');
    click('Add text');
    fireEvent.change(screen.getByLabelText('Text over your video'), { target: { value: ' Sunday ' } });
    slide('Vertical position', 70);

    expect(current()).toMatchObject({ brightness: 12, contrast: -5 });
    expect(current().tracks[1]).toMatchObject({ kind: 'text', text: ' Sunday ', textY: 70, start: 0, end: 12 });

    click('Publish');
    await waitFor(() => expect(onPublish).toHaveBeenCalledTimes(1));
    expect(onPublish).toHaveBeenCalledWith({
      videoUrl: 'blob:http://localhost/finished',
      posterUrl: FINISHED.posterUrl,
      durationSec: 8.2,
      caption: 'Evening',
    });
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:http://localhost/finished');
  });

  it('never cuts the caption off, and waits with publishing while it is too long', async () => {
    const { onPublish } = await openStudio();
    const caption = screen.getByRole('textbox', { name: 'Caption' });
    fireEvent.change(caption, { target: { value: 'a'.repeat(403) } });
    expect(caption).toHaveValue('a'.repeat(403));
    expect(screen.getByText('3 characters too many')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Export' })).toBeEnabled();
    fireEvent.change(caption, { target: { value: 'Short' } });
    click('Publish');
    await waitFor(() => expect(onPublish).toHaveBeenCalledTimes(1));
  });

  it('shows how far along the video is, and goes back to the edit when cancelled', async () => {
    let report!: (done: number) => void;
    engine.make.mockImplementation(
      ({ signal, onProgress }: { signal: AbortSignal; onProgress: (done: number) => void }) =>
        new Promise((_, reject) => {
          report = onProgress;
          signal.addEventListener('abort', () => reject(new MakeError('cancelled')));
        })
    );
    const { onPublish } = await openStudio();
    click('Publish');

    act(() => report(0.42));
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '42');
    expect(screen.getByText(/about 12 seconds/)).toBeInTheDocument();
    click('Cancel');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onPublish).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Publish' })).toBeEnabled();
  });

  it('keeps the edit when the video fails, and says why in plain words', async () => {
    engine.make.mockRejectedValueOnce(new MakeError('left'));
    const { onPublish, container } = await openStudio();
    click('Publish');

    expect(await screen.findByText(/has to stay open/)).toBeInTheDocument();
    expect(container.querySelectorAll('[data-track]')).toHaveLength(2);
    click('Try again');
    await waitFor(() => expect(onPublish).toHaveBeenCalledTimes(1));
  });

  it('does not make the same video twice when posting fails', async () => {
    const onPublish = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    await openStudio(onPublish);
    click('Publish');
    await screen.findByText('Your video was not posted');
    click('Try again');
    await waitFor(() => expect(onPublish).toHaveBeenCalledTimes(2));
    expect(engine.make).toHaveBeenCalledTimes(1);
  });

  describe('when sending hangs', () => {
    beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true }));
    afterEach(async () => {
      cleanup();
      await vi.advanceTimersByTimeAsync(100); // leaving takes its step out of the phone's history
      vi.useRealTimers();
    });
    const openAndSend = async () => {
      let answer!: (posted: boolean) => void;
      const onPublish = vi.fn(() => new Promise<boolean>((done) => (answer = done)));
      const opened = await openStudio(onPublish);
      click('Publish');
      await screen.findByRole('dialog', { name: 'Posting your video' });
      return { ...opened, answer: (posted: boolean) => act(async () => answer(posted)) };
    };
    const wait = (sec: number) => act(async () => void (await vi.advanceTimersByTimeAsync(sec * 1000)));

    it('offers a way out after a while, not as long as it moves on', async () => {
      const { sending: show, onStopSending, answer } = await openAndSend();
      for (const done of [0.1, 0.2, 0.3]) {
        show({ kind: 'sending', progress: done });
        await wait(12);
        expect(screen.queryByRole('button', { name: 'Stop sending' })).toBeNull();
      }
      show({ kind: 'sending', progress: 1 });
      await wait(16);
      expect(screen.getByRole('dialog')).toHaveTextContent(/taking long/);
      click('Keep waiting');
      expect(screen.queryByRole('button', { name: 'Stop sending' })).toBeNull();
      await wait(16);
      click('Stop sending');
      expect(onStopSending).toHaveBeenCalledTimes(1);
      await answer(false);
      // Nobody knows whether the last bit of it arrived.
      expect(screen.getByRole('dialog', { name: 'Sending was stopped' })).toHaveTextContent(/may have gone out.*never posts it twice/);
      expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
      expect(screen.queryByText(/not posted/)).toBeNull();
    });
  });

  it('sends the very same file again when posting failed, so it is never posted twice', async () => {
    let n = 0;
    URL.createObjectURL = vi.fn(() => `blob:http://localhost/finished-${++n}`);
    const onPublish = vi.fn().mockResolvedValue(false);
    await openStudio(onPublish);
    click('Publish');
    await screen.findByText('Your video was not posted');
    click('Try again');
    await waitFor(() => expect(onPublish).toHaveBeenCalledTimes(2));
    expect(onPublish.mock.calls[1][0]).toEqual(onPublish.mock.calls[0][0]);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();

    await screen.findByText('Your video was not posted');
    click('Keep editing');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    click('Light');
    slide('Brightness', 12);
    click('Publish');
    await waitFor(() => expect(onPublish).toHaveBeenCalledTimes(3));
    expect(onPublish.mock.calls[2][0].videoUrl).toBe('blob:http://localhost/finished-2');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:http://localhost/finished-1');
  });

  it('shows how far sending is, and why it failed', async () => {
    let answer!: (posted: boolean) => void;
    const { sending } = await openStudio(vi.fn(() => new Promise<boolean>((r) => (answer = r))));
    click('Publish');
    await screen.findByRole('dialog', { name: 'Posting your video' });
    sending({ kind: 'sending', progress: 0.42 });
    expect(screen.getByRole('progressbar', { name: 'Sending' })).toHaveAttribute('aria-valuenow', '42');
    expect(screen.getByText('Sending 42%')).toBeInTheDocument();
    sending({ kind: 'failed', message: 'You are offline.', final: false });
    await act(async () => answer(false));
    expect(await screen.findByText(/You are offline\./)).toBeInTheDocument();
  });

  it('offers to save a video that can never be posted, instead of trying in vain', async () => {
    const { sending } = await openStudio(vi.fn().mockResolvedValue(false));
    click('Publish');
    await screen.findByText('Your video was not posted');
    sending({ kind: 'failed', message: 'This post is gone.', final: true });
    expect(screen.getByRole('alert')).toHaveTextContent('This post is gone. Your video is finished, so you can save it to your phone.');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    click('Save your video');
    expect(await screen.findByText('Your video is ready')).toBeInTheDocument();
    expect(engine.make).toHaveBeenCalledTimes(1);
  });

  it('takes no more words while the video is made and sent', async () => {
    let answer!: (posted: boolean) => void;
    await openStudio(vi.fn(() => new Promise<boolean>((r) => (answer = r))));
    const caption = screen.getByRole('textbox', { name: 'Caption' });
    expect(caption).not.toHaveAttribute('readonly');
    click('Publish');
    await screen.findByRole('dialog', { name: 'Posting your video' });
    expect(caption).toHaveAttribute('readonly');
    await act(async () => answer(false));
    click('Keep editing');
    await waitFor(() => expect(caption).not.toHaveAttribute('readonly'));
  });

  describe('with the back button or back swipe of the phone', () => {
    it('asks before dropping an edit, and leaves an untouched one at once', async () => {
      const { onBack } = await openStudio();
      click('Light');
      slide('Brightness', 12);
      await pressBack();
      expect(screen.getByText('Discard this?')).toBeInTheDocument();
      expect(onBack).not.toHaveBeenCalled();
      click('Discard');
      expect(onBack).toHaveBeenCalledTimes(1);
      cleanup();

      const untouched = await openStudio();
      await pressBack();
      expect(untouched.onBack).toHaveBeenCalledTimes(1);
    });

    it('stops making the video, and stays in the studio', async () => {
      engine.make.mockImplementation(
        ({ signal }: { signal: AbortSignal }) =>
          new Promise((_, reject) => signal.addEventListener('abort', () => reject(new MakeError('cancelled'))))
      );
      const { onBack } = await openStudio();
      click('Publish');
      await screen.findByRole('dialog', { name: 'Making your video' });
      await pressBack();
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(onBack).not.toHaveBeenCalled();
    });

    it('never ends a voiceover or a post that is on its way', async () => {
      const discard = vi.fn();
      vi.mocked(startVoiceover).mockResolvedValue({ startSec: 2, lost: new Promise(() => {}), finish: vi.fn(), discard });
      const { onBack } = await openStudio(vi.fn(() => new Promise<boolean>(() => {})));
      click('Record Voiceover');
      await screen.findByRole('button', { name: /Stop Voiceover/ });
      await pressBack();
      expect(screen.getByRole('button', { name: /Stop Voiceover/ })).toBeInTheDocument();
      expect(discard).not.toHaveBeenCalled();
      expect(screen.queryByText('Discard this?')).toBeNull();
      cleanup();

      const posting = await openStudio(vi.fn(() => new Promise<boolean>(() => {})));
      click('Publish');
      await screen.findByRole('dialog', { name: 'Posting your video' });
      await pressBack();
      expect(screen.getByRole('dialog', { name: 'Posting your video' })).toBeInTheDocument();
      expect(posting.onBack).not.toHaveBeenCalled();
      expect(onBack).not.toHaveBeenCalled();
    });
  });

  it('posts once, however often Publish or Try again is tapped', async () => {
    let answer!: (posted: boolean) => void;
    const onPublish = vi.fn(() => new Promise<boolean>((r) => (answer = r)));
    await openStudio(onPublish);
    const publish = screen.getByRole('button', { name: 'Publish' });
    fireEvent.click(publish);
    fireEvent.click(publish);
    await waitFor(() => expect(onPublish).toHaveBeenCalled());
    fireEvent.click(publish);
    await act(async () => answer(false));
    expect(onPublish).toHaveBeenCalledTimes(1);

    const again = await screen.findByRole('button', { name: 'Try again' });
    fireEvent.click(again);
    await act(async () => {});
    fireEvent.click(again);
    await act(async () => {});
    expect(onPublish).toHaveBeenCalledTimes(2);
    await act(async () => answer(true));
  });

  it('saves once, however often Save is tapped', async () => {
    let close!: (result: 'saved') => void;
    vi.mocked(saveVideo).mockImplementation(() => new Promise((r) => (close = r)));
    const { onShowToast } = await openStudio();
    click('Export');
    const save = await screen.findByRole('button', { name: 'Save' });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(saveVideo).toHaveBeenCalledTimes(1);
    await act(async () => close('saved'));
    expect(onShowToast).toHaveBeenCalledWith('Saved to your phone');
  });

  it('stays, and asks for another tap, when the phone did not open its share sheet', async () => {
    vi.mocked(saveVideo).mockResolvedValue('tap-again');
    const { onShowToast } = await openStudio();
    click('Export');
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onShowToast).toHaveBeenCalledWith('It is ready. Tap Save again.'));
    expect(screen.getByRole('dialog', { name: 'Your video is ready' })).toBeInTheDocument();
  });

  it('makes the video again after the edit changed', async () => {
    await openStudio();
    click('Export');
    await screen.findByText('Your video is ready');
    click('Not now');
    click('Light');
    slide('Brightness', 5);
    click('Export');
    await waitFor(() => expect(engine.make).toHaveBeenCalledTimes(2));
  });

  it('refuses a video too big for the server, but still offers to save it', async () => {
    const big = { ...FINISHED, file: { size: 15 * 1024 * 1024, type: 'video/mp4' } as Blob };
    engine.make.mockResolvedValue(big);
    const { onPublish } = await openStudio();
    click('Publish');
    await screen.findByText(/too long to post/);
    expect(onPublish).not.toHaveBeenCalled();
    click('Save it');
    expect(await screen.findByText('Your video is ready')).toBeInTheDocument();
  });

  it('adds a camera photo on top, and refuses a screenshot with the reason', async () => {
    const { container, onShowToast } = await openStudio();
    engine.addPicture.mockRejectedValueOnce(new RefusedFile("Screenshots can't be shared here."));
    pickLayer(new File(['x'], 'shot.png', { type: 'image/png' }));
    await waitFor(() => expect(onShowToast).toHaveBeenCalledWith("Screenshots can't be shared here."));
    expect(container.querySelectorAll('[data-track]')).toHaveLength(2);

    act(() => engine.events!.onTime(4));
    pickLayer(new File(['x'], 'me.jpg', { type: 'image/jpeg' }));
    await waitFor(() => expect(current()?.tracks).toHaveLength(3));
    expect(current().tracks[1]).toMatchObject({ kind: 'overlay', label: 'Photo', start: 4, end: 9 });
  });

  it('puts the next one where the first one ends, and says why one is not seen when they overlap', async () => {
    await openStudio();
    for (const count of [3, 4]) {
      pickLayer(new File(['x'], 'p.jpg', { type: 'image/jpeg' }));
      await waitFor(() => expect(current()?.tracks).toHaveLength(count));
    }
    expect(current().tracks.slice(1, 3)).toMatchObject([{ start: 0, end: 5 }, { start: 5, end: 10 }]);
    expect(screen.queryByText(/one at a time/)).toBeNull();
    click('On top 2 options');
    click('Copy'); // only 2 seconds are left for it
    expect(screen.getByText(/one at a time/)).toBeInTheDocument();
  });

  it('can play any part of a long clip that was put on top', async () => {
    const { container } = await openStudio();
    engine.addPicture.mockResolvedValueOnce({ sourceId: 'long', sourceSec: 120 });
    pickLayer(new File(['x'], 'long.mov', { type: 'video/quicktime' }));
    await waitFor(() => expect(container.querySelectorAll('[data-track]')).toHaveLength(3));
    expect(screen.queryByRole('slider', { name: 'Which part of this clip' })).toBeNull();
    click('On top options');
    const strip = screen.getByRole('slider', { name: 'Which part of this clip' });
    fireEvent.keyDown(strip, { key: 'PageUp' });
    expect(current().tracks[1]).toMatchObject({ start: 0, end: 5, offset: 10 });
    fireEvent.keyDown(strip, { key: 'End' });
    expect(current().tracks[1]).toMatchObject({ start: 0, end: 5, offset: 115 });
  });

  it('removes a text where it was written, and goes on with the one that is left', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      await openStudio();
      click('Text');
      expect(screen.queryByRole('button', { name: 'Remove text' })).toBeNull();
      click('Add text');
      fireEvent.change(screen.getByLabelText('Text over your video'), { target: { value: 'One' } });
      click('Add more text');
      fireEvent.change(screen.getByLabelText('Text over your video'), { target: { value: 'Two' } });
      click('Remove text');
      expect(current().tracks.filter((t) => t.kind === 'text').map((t) => t.text)).toEqual(['One']);
      expect(screen.getByLabelText('Text over your video')).toHaveValue('One');
      await act(async () => void (await vi.advanceTimersByTimeAsync(600)));
      click('Remove text');
      expect(current().tracks.some((t) => t.kind === 'text')).toBe(false);
    } finally {
      cleanup();
      await vi.advanceTimersByTimeAsync(100);
      vi.useRealTimers();
    }
  });

  it('shows how long a text may be instead of cutting it, and posts none that is too long', async () => {
    const { onPublish, onShowToast } = await openStudio();
    click('Text');
    click('Add text');
    const write = (text: string) => fireEvent.change(screen.getByLabelText('Text over your video'), { target: { value: text } });
    write('a'.repeat(49));
    expect(screen.queryByText(/left|too many/)).toBeNull();
    write('a'.repeat(50));
    expect(screen.getByText('10 characters left')).toBeInTheDocument();
    write('a'.repeat(63));
    expect(screen.getByText('3 characters too many')).toBeInTheDocument();
    expect(screen.getByLabelText('Text over your video')).toHaveValue('a'.repeat(63));
    click('Add more text');
    write('Short');
    for (const button of ['Publish', 'Export']) {
      click('Tracks');
      await act(async () => click(button));
      expect(onShowToast).toHaveBeenLastCalledWith(expect.stringMatching(/too long/));
      expect(screen.getByLabelText('Text over your video')).toHaveValue('a'.repeat(63));
    }
    expect(engine.make).not.toHaveBeenCalled();
    write('a'.repeat(60));
    click('Publish');
    await waitFor(() => expect(onPublish).toHaveBeenCalledTimes(1));
  });

  it('mutes, copies, turns down and removes a sound', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    await openStudio();
    expect(scrolled).not.toHaveBeenCalled();
    click('Sound options');
    // On a small phone the volume would open below the visible rows.
    expect(scrolled.mock.contexts[0]).toContainElement(screen.getByLabelText('Volume'));
    click('Mute');
    expect(current().tracks[1].hidden).toBe(true);
    click('Turn sound on');
    expect(current().tracks[1].hidden).toBe(false);
    slide('Volume', 40);
    expect(current().tracks[1].volume).toBe(0.4);
    click('Copy');
    expect(current().tracks).toHaveLength(3);
    click('Sound 2 options');
    // The first row's actions may still be sliding shut, so take the last one.
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' }).slice(-1)[0]);
    expect(current().tracks).toHaveLength(2);
  });

  describe('removing a track and undoing it', () => {
    beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true }));
    afterEach(async () => {
      cleanup();
      await vi.advanceTimersByTimeAsync(100);
      vi.useRealTimers();
    });
    const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

    it('removes only one text on a rapid double-tap of the bin button, then allows removing the next', async () => {
      await openStudio();
      click('Text');
      click('Add text');
      fireEvent.change(screen.getByLabelText('Text over your video'), { target: { value: 'One' } });
      click('Add more text');
      fireEvent.change(screen.getByLabelText('Text over your video'), { target: { value: 'Two' } });

      // Rapid double-tap on the same spot where the next text shifts right under the finger.
      click('Remove text');
      click('Remove text');
      await wait(200);
      click('Remove text');

      expect(current().tracks.filter((t) => t.kind === 'text').map((t) => t.text)).toEqual(['One']);
      expect(screen.getByLabelText('Text over your video')).toHaveValue('One');

      await wait(400);
      click('Remove text');
      expect(current().tracks.some((t) => t.kind === 'text')).toBe(false);
    });

    it('removes only one track on a rapid double-tap of a track bin button', async () => {
      await openStudio();
      click('Sound options');
      click('Copy');
      expect(current().tracks).toHaveLength(3);

      click('Sound 1 options');
      click('Sound 2 options');
      const bins = screen.getAllByRole('button', { name: 'Remove' });
      // Rapid double-tap: hits active row's bin, and even an exiting row's bin right next to it.
      fireEvent.click(bins[bins.length - 1]);
      fireEvent.click(bins[bins.length - 1]);
      fireEvent.click(bins[0]);

      expect(current().tracks).toHaveLength(2);
    });

    it('restores a removed text with Undo and clears the Undo pill', async () => {
      await openStudio();
      click('Text');
      click('Add text');
      fireEvent.change(screen.getByLabelText('Text over your video'), { target: { value: 'One' } });
      click('Add more text');
      fireEvent.change(screen.getByLabelText('Text over your video'), { target: { value: 'Two' } });
      slide('Vertical position', 25);
      const removedId = current().tracks.filter((t) => t.kind === 'text')[1].id;

      click('Remove text');
      expect(current().tracks.filter((t) => t.kind === 'text').map((t) => t.text)).toEqual(['One']);
      expect(screen.getByRole('status')).toHaveTextContent(/Removed Text 2/);
      click('Undo');

      const texts = current().tracks.filter((t) => t.kind === 'text');
      expect(texts.map((t) => t.text)).toEqual(['One', 'Two']);
      expect(texts[1]).toMatchObject({ id: removedId, text: 'Two', textY: 25 });
      expect(screen.getByLabelText('Text over your video')).toHaveValue('Two');
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull());
    });

    it('restores a removed layer on top or sound with Undo in its exact place', async () => {
      await openStudio();
      pickLayer(new File(['x'], 'me.jpg', { type: 'image/jpeg' }));
      await waitFor(() => expect(current()?.tracks).toHaveLength(3));
      const originalLayer = current().tracks[1];

      click('On top options');
      click('Remove');
      expect(current().tracks).toHaveLength(2);
      expect(screen.getByRole('status')).toHaveTextContent(/Removed On top/);
      click('Undo');
      expect(current().tracks).toHaveLength(3);
      expect(current().tracks[1]).toEqual(originalLayer);
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull());

      click('Sound options');
      slide('Volume', 40);
      const originalSound = current().tracks[2];
      click('Remove');
      expect(current().tracks).toHaveLength(2);
      expect(screen.getByRole('status')).toHaveTextContent(/Removed Sound/);
      click('Undo');
      expect(current().tracks).toHaveLength(3);
      expect(current().tracks[2]).toEqual(originalSound);
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull());
    });

    it('hides the Undo pill cleanly after 5 seconds', async () => {
      await openStudio();
      click('Sound options');
      click('Remove');
      expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();

      await wait(4500);
      expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();

      await wait(600);
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull());
    });

    it('hides the Undo pill cleanly on the next edit action', async () => {
      await openStudio();
      click('Text');
      click('Add text');
      fireEvent.change(screen.getByLabelText('Text over your video'), { target: { value: 'One' } });
      click('Add more text');
      fireEvent.change(screen.getByLabelText('Text over your video'), { target: { value: 'Two' } });

      click('Remove text');
      expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText('Text over your video'), { target: { value: 'One edited' } });
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull());

      click('Tracks');
      click('Sound options');
      click('Remove');
      expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();

      click('Light');
      slide('Brightness', 10);
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull());
    });

    it('leaves an untouched clip untouched after removing and undoing', async () => {
      const { onBack } = await openStudio();
      click('Sound options');
      click('Remove');
      click('Undo');
      click('Back');
      expect(onBack).toHaveBeenCalledTimes(1);
    });
  });

  it('trims by dragging the end of a bar', async () => {
    const { container } = await openStudio();
    const bar = container.querySelector('[data-track]') as HTMLElement;
    const grip = bar.querySelector('[data-grip="end"]') as HTMLElement;
    Object.defineProperty(bar.parentElement!, 'clientWidth', { value: 240 });
    fireEvent.pointerDown(grip, { clientX: 240, pointerId: 1 });
    fireEvent.pointerMove(grip, { clientX: 200, pointerId: 1 });
    fireEvent.pointerMove(grip, { clientX: 180, pointerId: 1 });
    fireEvent.pointerUp(grip, { clientX: 180, pointerId: 1 });
    fireEvent.pointerMove(grip, { clientX: 100, pointerId: 1 });

    expect(current().tracks[0]).toMatchObject({ start: 0, end: 9 });
    expect(bar).toHaveTextContent('Your clip · 9.0s');
  });

  describe('a bar in its lane', () => {
    it.each([
      [0, 0.5],
      [3, 1],
      [11.5, 0.5],
      [0, 3],
      [2, 6],
      [0, 12],
    ])('from second %s, %s long, has a middle for a finger between its grips, on every phone', async (start, length) => {
      engine.open.mockImplementation(async () =>
        addTrack(createProject({ sourceId: 'a', durationSec: 12, soundSec: 0 }), {
          id: 'text', kind: 'text', label: 'Text', text: 'Hi', start, end: start + length, offset: 0, sourceSec: Infinity, hidden: false,
        })
      );
      const { container } = await openStudio();
      const bar = container.querySelector('[data-track="text"]') as HTMLElement;
      for (const lane of [190, 265, 310]) {
        const from = inPx(bar.style.left, lane) + GRIPS / 2;
        const middle = inPx(bar.style.width, lane) - GRIPS;
        const sec = lane / 12;
        expect(middle).toBeCloseTo(Math.max(44, length * sec));
        expect(from).toBeGreaterThanOrEqual(0);
        expect(from + middle).toBeLessThanOrEqual(lane + 0.01);
        // Wide enough, it begins and ends exactly where the text does
        if (length * sec > 44) expect(from).toBeCloseTo(start * sec);
        else expect(Math.abs(from + 22 - (start + length / 2) * sec)).toBeLessThanOrEqual(22);
      }
    });
  });

  it('records a voiceover as its own sound, aligned with the picture', async () => {
    const finish = vi.fn().mockResolvedValue({ sourceId: 'v', sourceSec: 3, skipSec: 0.2 });
    vi.mocked(startVoiceover).mockResolvedValue({ startSec: 2, lost: new Promise(() => {}), finish, discard: vi.fn() });
    await openStudio();
    click('Record Voiceover');
    fireEvent.click(await screen.findByRole('button', { name: /Stop Voiceover/ }));

    await waitFor(() => expect(current()?.tracks).toHaveLength(3));
    const voice = current().tracks[2];
    expect(voice).toMatchObject({ kind: 'sound', label: 'Voiceover', sourceId: 'v', start: 2, offset: 0.2 });
    expect(voice.end).toBeCloseTo(4.8);
  });

  it('explains a refused microphone and adds no track', async () => {
    vi.mocked(startVoiceover).mockRejectedValue(new VoiceError('refused'));
    const { onShowToast, container } = await openStudio();
    click('Record Voiceover');
    await waitFor(() => expect(onShowToast).toHaveBeenCalledWith(expect.stringMatching(/Allow the microphone/)));
    expect(container.querySelectorAll('[data-track]')).toHaveLength(2);
    expect(await screen.findByRole('button', { name: 'Record Voiceover' })).toBeEnabled();
  });

  it('asks before leaving an edit, not before leaving an untouched clip, and lets go of everything', async () => {
    const first = await openStudio();
    click('Back');
    expect(first.onBack).toHaveBeenCalledTimes(1);
    first.unmount();
    expect(engine.dispose).toHaveBeenCalledTimes(1);

    const second = await openStudio();
    click('Light');
    slide('Brightness', 5);
    click('Back');
    expect(second.onBack).not.toHaveBeenCalled();
    click('Discard');
    expect(second.onBack).toHaveBeenCalledTimes(1);
  });

  describe('when the microphone is lost during a voiceover', () => {
    const recordAndLose = async (finish: () => Promise<{ sourceId: string; sourceSec: number; skipSec: number }>) => {
      let lose!: () => void;
      vi.mocked(startVoiceover).mockResolvedValue({ startSec: 2, lost: new Promise((r) => (lose = r)), finish, discard: vi.fn() });
      const page = await openStudio();
      click('Record Voiceover');
      await screen.findByRole('button', { name: /Stop Voiceover/ });
      await act(async () => lose());
      return page;
    };

    it('stops showing that it records, keeps what there is, and says so', async () => {
      const { onShowToast } = await recordAndLose(async () => ({ sourceId: 'v', sourceSec: 1.7, skipSec: 0.2 }));
      await screen.findByRole('button', { name: 'Record Voiceover' });
      expect(screen.queryByText('Recording your voice')).toBeNull();
      expect(current().tracks[2]).toMatchObject({ label: 'Voiceover', start: 2, end: 3.5 });
      expect(onShowToast).toHaveBeenCalledWith(expect.stringMatching(/microphone stopped.*first 1\.5 seconds/));
    });

    it('says that there was nothing to keep', async () => {
      const { onShowToast } = await recordAndLose(() => Promise.reject(new VoiceError('silent')));
      expect(onShowToast).toHaveBeenCalledWith(expect.stringMatching(/microphone gave no sound/));
      expect(current().tracks).toHaveLength(2);
    });
  });

  it('discards a voiceover still being recorded when leaving', async () => {
    const discard = vi.fn();
    vi.mocked(startVoiceover).mockResolvedValue({ startSec: 0, lost: new Promise(() => {}), finish: vi.fn(), discard });
    const { unmount } = await openStudio();
    click('Record Voiceover');
    await screen.findByRole('button', { name: /Stop Voiceover/ });
    unmount();
    expect(discard).toHaveBeenCalled();
  });

  describe('touch usability, split, undo/redo, and zero-rerender playhead', () => {
    it('toggles playback by tapping directly on the preview canvas', async () => {
      await openStudio();
      const preview = screen.getByRole('img', { name: 'Preview of your video' });
      const surface = preview.parentElement!;

      fireEvent.pointerDown(surface, { clientX: 120, clientY: 200, pointerId: 1 });
      fireEvent.pointerUp(surface, { clientX: 121, clientY: 201, pointerId: 1 });
      expect(engine.play).toHaveBeenCalledTimes(1);

      act(() => engine.events!.onPlaying(true));
      fireEvent.pointerDown(surface, { clientX: 120, clientY: 200, pointerId: 2 });
      fireEvent.pointerUp(surface, { clientX: 120, clientY: 200, pointerId: 2 });
      expect(engine.pause).toHaveBeenCalledTimes(1);
    });

    it('lets you drag text vertically on the preview, snapping gently to center and rolling back on cancel', async () => {
      await openStudio();
      click('Text');
      click('Add text');
      fireEvent.change(screen.getByLabelText('Text over your video'), { target: { value: 'Hi there' } });
      expect(current().tracks[1].textY).toBe(70);

      const surface = screen.getByRole('img', { name: 'Preview of your video' }).parentElement!;
      Object.defineProperty(surface, 'clientHeight', { value: 300, configurable: true });

      // Drag up by 60px (20% of 300px) -> 70 - 20 = 50 (snapped center!)
      fireEvent.pointerDown(surface, { clientX: 100, clientY: 200, pointerId: 1 });
      fireEvent.pointerMove(surface, { clientX: 100, clientY: 140, pointerId: 1 });
      expect(current().tracks[1].textY).toBe(50);
      fireEvent.pointerUp(surface, { clientX: 100, clientY: 140, pointerId: 1 });
      expect(current().tracks[1].textY).toBe(50);

      // Dragging and getting cancelled by OS restores 50
      fireEvent.pointerDown(surface, { clientX: 100, clientY: 150, pointerId: 2 });
      fireEvent.pointerMove(surface, { clientX: 100, clientY: 60, pointerId: 2 });
      expect(current().tracks[1].textY).toBe(20);
      fireEvent.pointerCancel(surface, { pointerId: 2 });
      expect(current().tracks[1].textY).toBe(50);
    });

    it('splits a track at the playhead and jumps to Edit text from the expanded track drawer', async () => {
      await openStudio();

      // Scrub to 4.0s and split the clip sound cleanly into [0, 4] and [4, 12]
      act(() => engine.events!.onTime(4));
      click('Sound options');
      const splitBtn = screen.getByRole('button', { name: 'Split' });
      expect(splitBtn).toBeEnabled();
      fireEvent.click(splitBtn);

      const sounds = current().tracks.filter((t) => t.kind === 'sound');
      expect(sounds).toHaveLength(2);
      expect(sounds[0]).toMatchObject({ start: 0, end: 4, offset: 0 });
      expect(sounds[1]).toMatchObject({ start: 4, end: 12, offset: 4 });

      // Add a text track, switch back to Tracks, expand its drawer, and tap Edit text
      click('Text');
      click('Add text');
      fireEvent.change(screen.getByLabelText('Text over your video'), { target: { value: 'Sunset' } });
      click('Tracks');
      click('Text options');
      click('Edit text');
      expect(screen.getByLabelText('Text over your video')).toHaveValue('Sunset');
    });

    it('supports multi-step Undo edit and Redo edit all the way back to untouched state', async () => {
      const { onBack } = await openStudio();
      const undoBtn = screen.getByRole('button', { name: 'Undo edit' });
      const redoBtn = screen.getByRole('button', { name: 'Redo edit' });
      expect(undoBtn).toBeDisabled();
      expect(redoBtn).toBeDisabled();

      // Step 1: Light edit
      click('Light');
      slide('Brightness', 20);
      expect(current().brightness).toBe(20);
      expect(undoBtn).toBeEnabled();

      // Step 2: Add text
      click('Text');
      click('Add text');
      expect(current().tracks).toHaveLength(3);

      // Step 3: Mute sound
      click('Tracks');
      click('Sound options');
      click('Mute');
      expect(current().tracks.find((t) => t.kind === 'sound')?.hidden).toBe(true);

      // Undo all 3 steps one by one
      fireEvent.click(undoBtn);
      expect(current().tracks.find((t) => t.kind === 'sound')?.hidden).toBe(false);
      expect(redoBtn).toBeEnabled();

      fireEvent.click(undoBtn);
      expect(current().tracks).toHaveLength(2);

      fireEvent.click(undoBtn);
      expect(current().brightness).toBe(0);
      expect(undoBtn).toBeDisabled();

      // Back to untouched initial reference -> Back leaves immediately without asking Discard this?
      click('Back');
      expect(onBack).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('Discard this?')).toBeNull();

      // Redo restores step 1 -> step 2 -> step 3
      fireEvent.click(redoBtn);
      expect(current().brightness).toBe(20);
      fireEvent.click(redoBtn);
      expect(current().tracks).toHaveLength(3);
      fireEvent.click(redoBtn);
      expect(current().tracks.find((t) => t.kind === 'sound')?.hidden).toBe(true);
      expect(redoBtn).toBeDisabled();
    });

    it('ignores vertical scroll flicks on a track bar body and rolls back cancelled trims', async () => {
      const { container } = await openStudio();
      // Add an overlay so we can test moving its bar body
      pickLayer(new File(['x'], 'me.jpg', { type: 'image/jpeg' }));
      await waitFor(() => expect(current()?.tracks).toHaveLength(3));
      const overlayId = current().tracks[1].id;
      const bar = container.querySelector(`[data-track="${overlayId}"]`) as HTMLElement;
      Object.defineProperty(bar.parentElement!, 'clientWidth', { value: 240 });

      // Vertical scroll flick (dy = 25, dx = 2) -> axis locks to Y and does NOT move track
      fireEvent.pointerDown(bar, { clientX: 60, clientY: 100, pointerId: 1 });
      fireEvent.pointerMove(bar, { clientX: 62, clientY: 125, pointerId: 1 });
      fireEvent.pointerMove(bar, { clientX: 120, clientY: 130, pointerId: 1 });
      fireEvent.pointerUp(bar, { clientX: 120, clientY: 130, pointerId: 1 });
      expect(current().tracks[1].start).toBe(0);

      // Trim end grip then pointerCancel -> rolls back to 5.0s
      const grip = bar.querySelector('[data-grip="end"]') as HTMLElement;
      fireEvent.pointerDown(grip, { clientX: 100, clientY: 100, pointerId: 2 });
      fireEvent.pointerMove(grip, { clientX: 160, clientY: 100, pointerId: 2 });
      expect(current().tracks[1].end).toBeGreaterThan(5);
      fireEvent.pointerCancel(grip, { pointerId: 2 });
      expect(current().tracks[1].end).toBe(5);
    });

    it('renders the live voiceover row aligned with tracks and scrolls it into view', async () => {
      const scrolled = vi.fn();
      Element.prototype.scrollIntoView = scrolled;
      vi.mocked(startVoiceover).mockResolvedValue({
        startSec: 2,
        lost: new Promise(() => {}),
        finish: vi.fn().mockResolvedValue({ sourceId: 'v', sourceSec: 2, skipSec: 0 }),
        discard: vi.fn(),
      });
      const { container } = await openStudio();
      click('Record Voiceover');
      await screen.findByRole('button', { name: /Stop Voiceover/ });

      expect(scrolled).toHaveBeenCalled();
      expect(container.querySelector('[data-track="recording"]')).not.toBeNull();

      act(() => engine.events!.onTime(4.5));
      expect(screen.getByRole('button', { name: /Stop Voiceover \(2\.5s\)/ })).toBeInTheDocument();
    });
  });
});
