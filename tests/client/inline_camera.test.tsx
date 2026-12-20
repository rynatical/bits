// @vitest-environment jsdom
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act, cleanup, fireEvent, render, RenderResult, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, Mock, vi } from 'vitest';
import { InlineCameraViewfinder } from '../../src/components/InlineCameraViewfinder.tsx';
import { proxyPictureSize, savedPictureSize, verticalCrop } from '../../src/utils/pictureShape.ts';
import { fakeCamera, FakeRecorder, FakeStream, FakeTrack, lengthsOf, videoFile } from './cameraRecorder.ts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('saved picture size', () => {
  it('saves captures in their own shape, landscape wide enough for a full phone width', () => {
    expect(savedPictureSize({ width: 4032, height: 3024 })).toEqual({ width: 1280, height: 960 });
    expect(savedPictureSize({ width: 3024, height: 4032 })).toEqual({ width: 1080, height: 1440 });
    expect(savedPictureSize({ width: 640, height: 360 })).toEqual({ width: 640, height: 360 });
    expect(proxyPictureSize({ width: 1920, height: 1080 })).toEqual({ width: 32, height: 18 });
  });
});

describe('the upright 9:16 part of a camera picture', () => {
  it('is the middle, with the full height of a sideways or 4:3 camera', () => {
    expect(verticalCrop({ width: 1280, height: 960 })).toEqual({ x: 370, y: 0, width: 540, height: 960 });
    expect(verticalCrop({ width: 1920, height: 1080 })).toEqual({ x: 657, y: 0, width: 606, height: 1080 });
    expect(verticalCrop({ width: 960, height: 1280 })).toEqual({ x: 120, y: 0, width: 720, height: 1280 });
  });

  it('is the whole picture when the camera already gives 9:16, and gives up height only on a taller one', () => {
    expect(verticalCrop({ width: 1080, height: 1920 })).toEqual({ x: 0, y: 0, width: 1080, height: 1920 });
    expect(verticalCrop({ width: 720, height: 1600 })).toEqual({ x: 0, y: 160, width: 720, height: 1280 });
  });

  it('never stretches, and has even sides as video needs', () => {
    for (const [width, height] of [[1280, 720], [640, 480], [1920, 1440], [1088, 1920], [333, 777]]) {
      const crop = verticalCrop({ width, height });
      expect(Math.abs(crop.width / crop.height - 9 / 16)).toBeLessThan(0.006);
      expect(crop.width % 2 + crop.height % 2).toBe(0);
      expect(crop.x >= 0 && crop.y >= 0 && crop.x * 2 + crop.width <= width && crop.y * 2 + crop.height <= height).toBe(true);
    }
  });
});

describe('recording in the app', () => {
  const stream = fakeCamera;
  const getUserMedia = vi.fn();
  let camera = stream(true);
  let drawn: { src: unknown; box: number[]; canvas: number[]; mirrored: boolean }[] = [];
  let canvasTrack = new FakeTrack('video');
  /** What was handed over. It takes a moment, because the file is looked at first. */
  const handedOver = async (onCapture: Mock) => {
    await waitFor(() => expect(onCapture).toHaveBeenCalled());
    expect(onCapture).toHaveBeenCalledOnce();
    return onCapture.mock.calls[0][0];
  };
  /** The file that was made for it. */
  const fileOf = () => vi.mocked(URL.createObjectURL).mock.calls.at(-1)![0] as Blob;

  beforeEach(() => {
    getUserMedia.mockReset();
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
    Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { value: null, writable: true, configurable: true });
    URL.createObjectURL = vi.fn(() => 'blob:http://localhost/clip');
    FakeRecorder.reset();
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    vi.stubGlobal('MediaStream', FakeStream);
    drawn = [];
    canvasTrack = new FakeTrack('video');
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      let [x, sideways] = [0, 1];
      return {
        translate: (by: number) => (x += by),
        scale: (by: number) => (sideways *= by),
        drawImage: (src: unknown, ...box: number[]) =>
          drawn.push({ src, box, canvas: [this.width, this.height], mirrored: sideways === -1 && x === this.width }),
      } as unknown as CanvasRenderingContext2D;
    } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,/9j/4AAQ');
    HTMLCanvasElement.prototype.captureStream = () => ({ getVideoTracks: () => [canvasTrack] }) as never;
  });
  afterEach(() => vi.unstubAllGlobals());

  /** The first picture from the camera has reached the preview. */
  const pictureArrives = async (container: HTMLElement, width = 720, height = 1280) => {
    const video = container.querySelector('video')!;
    await waitFor(() => expect(video.srcObject).not.toBeNull());
    turnPicture(video, width, height);
    fireEvent.loadedMetadata(video);
  };
  const turnPicture = (video: HTMLVideoElement, width: number, height: number) => {
    Object.defineProperty(video, 'videoWidth', { value: width, configurable: true });
    Object.defineProperty(video, 'videoHeight', { value: height, configurable: true });
  };
  const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const laterBy = (ms: number) => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + ms);
  };
  const viewfinder = (over: Partial<React.ComponentProps<typeof InlineCameraViewfinder>> = {}) => (
    <InlineCameraViewfinder mode="video" onCapture={vi.fn()} onFallbackNativeCamera={vi.fn()} {...over} />
  );
  /** Turns to the front camera and waits for its picture. */
  const turnToFront = async (container: HTMLElement, width = 720, height = 1280) => {
    const before = container.querySelector('video')!.srcObject;
    tap('Flip camera');
    await waitFor(() => expect(container.querySelector('video')!.srcObject).not.toBe(before));
    await pictureArrives(container, width, height);
  };
  const shownMirrored = (container: HTMLElement) => container.querySelector('video')!.classList.contains('scale-x-[-1]');
  /** Photos, covers and pictures of a recording, without the tiny placeholders. */
  const pictures = () => drawn.filter((d) => d.canvas[0] > 100);
  const setHidden = (hidden: boolean) => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(hidden ? 'hidden' : 'visible');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
  };

  it('lets go of the camera in the same moment it leaves the screen, not a little later', async () => {
    const camera = stream(true);
    getUserMedia.mockResolvedValue(camera);
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    env.IS_REACT_ACT_ENVIRONMENT = false; // act() would hide the difference
    try {
      const box = document.createElement('div');
      const root = createRoot(box);
      root.render(viewfinder());
      await vi.waitFor(() => expect(box.querySelector('video')?.srcObject).toBe(camera));
      const released = new Promise((resolve) =>
        new MutationObserver(() => box.firstChild || resolve(camera.getTracks().map((t) => t.stop.mock.calls.length))).observe(box, { childList: true })
      );
      root.render(null);
      expect(await released).toEqual([1, 1]);
    } finally {
      env.IS_REACT_ACT_ENVIRONMENT = true;
    }
  });

  it('opens by itself and asks for the camera in the shape it is built in, which is upright 9:16 when held upright', async () => {
    getUserMedia.mockResolvedValue(stream(true));
    const { container } = render(viewfinder());
    expect(screen.getByText(/Opening camera/)).toBeInTheDocument();
    await pictureArrives(container);
    expect(screen.queryByText(/Opening camera/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Record video' })).toBeEnabled();
    const asked = getUserMedia.mock.calls[0][0];
    expect(asked.audio).toBe(true);
    expect(asked.video.width.ideal / asked.video.height.ideal).toBeCloseTo(16 / 9);
    expect(screen.queryByText(/No sound/)).toBeNull();
  });

  it('still records when the microphone is refused, and says there is no sound', async () => {
    getUserMedia.mockImplementation(async (c: MediaStreamConstraints) => {
      if (c.audio) throw new DOMException('denied', 'NotAllowedError');
      return stream(false);
    });
    const onUnavailable = vi.fn();
    const { container } = render(viewfinder({ onUnavailable }));
    await pictureArrives(container);
    expect(onUnavailable).not.toHaveBeenCalled();
    expect(await screen.findByText(/Microphone is off/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record video' })).toBeEnabled();
  });

  it('hands over a file labelled with the plain type the server accepts', async () => {
    getUserMedia.mockResolvedValue(stream(true));
    const onCapture = vi.fn();
    const { container } = render(viewfinder({ onCapture }));
    await pictureArrives(container);
    tap('Record video');
    laterBy(3000);
    tap('Stop recording');

    expect(await handedOver(onCapture)).toMatchObject({ kind: 'video' });
    expect(fileOf().type).toBe('video/mp4');
  });

  it('tells its parent why there is no camera instead of showing an empty box', async () => {
    const onUnavailable = vi.fn();
    getUserMedia.mockRejectedValue(new DOMException('denied', 'NotAllowedError'));
    const { unmount } = render(viewfinder({ onUnavailable }));
    expect(await screen.findByText(/Allow it in your browser settings/)).toBeInTheDocument();
    expect(onUnavailable).toHaveBeenCalledExactlyOnceWith('refused');
    unmount();

    getUserMedia.mockRejectedValue(new DOMException('none', 'NotFoundError'));
    render(viewfinder({ onUnavailable }));
    expect(await screen.findByText(/found no camera/)).toBeInTheDocument();
    expect(onUnavailable).toHaveBeenLastCalledWith('missing');
  });

  it('lets go of the camera and microphone when hidden or closed, and comes back by itself', async () => {
    const first = stream(true);
    const second = stream(true);
    getUserMedia.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const { container, unmount } = render(viewfinder());
    await pictureArrives(container);

    setHidden(true);
    first.getTracks().forEach((t) => expect(t.stop).toHaveBeenCalled());

    setHidden(false);
    await pictureArrives(container);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    second.getTracks().forEach((t) => expect(t.stop).not.toHaveBeenCalled());

    unmount();
    second.getTracks().forEach((t) => expect(t.stop).toHaveBeenCalled());
  });

  it('lets go of a camera that only opens after the sheet was closed', async () => {
    const late = stream(true);
    let open = (_: unknown) => {};
    getUserMedia.mockReturnValue(new Promise((resolve) => (open = resolve)));
    const { unmount } = render(viewfinder());
    unmount();
    open(late);
    await waitFor(() => late.getTracks().forEach((t) => expect(t.stop).toHaveBeenCalled()));
  });

  it('keeps what was recorded when the phone locks mid-recording', async () => {
    getUserMedia.mockResolvedValue(stream(true));
    const onCapture = vi.fn();
    const { container } = render(viewfinder({ onCapture }));
    await pictureArrives(container);
    tap('Record video');
    laterBy(2000);
    setHidden(true);
    expect(await handedOver(onCapture)).toMatchObject({ kind: 'video', durationSec: 2 });
  });

  it('takes the upright middle out of a sideways photo, at its full height', async () => {
    getUserMedia.mockResolvedValue(stream(false));
    const onCapture = vi.fn();
    const { container } = render(viewfinder({ mode: 'photo', onCapture }));
    await pictureArrives(container, 1920, 1080);
    tap('Snap photo');
    expect(drawn[0]).toMatchObject({ box: [657, 0, 606, 1080, 0, 0, 606, 1080], canvas: [606, 1080] });
    expect(onCapture).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'photo' }));
  });

  it('records the upright middle of a sideways camera, with the sound of the microphone', async () => {
    const camera = stream(true);
    getUserMedia.mockResolvedValue(camera);
    const { container } = render(viewfinder());
    await pictureArrives(container, 1280, 960);
    tap('Record video');
    const recorded = FakeRecorder.made[0].source as MediaStream;
    expect(recorded.getVideoTracks()).toEqual([canvasTrack]);
    expect(recorded.getAudioTracks()).toEqual(camera.getAudioTracks());
    // Poster frame and video show the same part
    expect(pictures().length).toBeGreaterThan(1);
    pictures().forEach((d) => expect(d).toMatchObject({ box: [370, 0, 540, 960, 0, 0, 540, 960], canvas: [540, 960], mirrored: false }));
  });

  it('records an upright 9:16 camera directly, without redrawing it', async () => {
    const camera = stream(true);
    getUserMedia.mockResolvedValue(camera);
    const { container } = render(viewfinder());
    await pictureArrives(container, 720, 1280);
    tap('Record video');
    expect(FakeRecorder.made[0].source).toBe(camera);
  });

  it('frames the upright 9:16 part that is kept, at full height and never stretched', async () => {
    getUserMedia.mockResolvedValue(stream(true));
    const { container } = render(viewfinder());
    expect(screen.getByTestId('viewfinder-picture')).toHaveClass('aspect-[9/16]', 'h-full');
    expect(screen.getByTestId('viewfinder-picture')).not.toHaveClass('w-full');
    expect(container.querySelector('video')).toHaveClass('w-full', 'h-full', 'object-cover');
  });

  it('takes a selfie the way the viewfinder shows it, and the back camera the way the world is', async () => {
    getUserMedia.mockImplementation(async () => stream(false));
    const onCapture = vi.fn();
    const { container } = render(viewfinder({ mode: 'photo', onCapture }));
    await pictureArrives(container);
    expect(shownMirrored(container)).toBe(false);
    tap('Snap photo');
    expect(pictures().map((d) => d.mirrored)).toEqual([false]);
    cleanup();

    drawn = [];
    const again = render(viewfinder({ mode: 'photo', onCapture }));
    await pictureArrives(again.container);
    await turnToFront(again.container);
    expect(shownMirrored(again.container)).toBe(true);
    tap('Snap photo');
    expect(pictures().map((d) => d.mirrored)).toEqual([true]);
  });

  it.each([
    ['upright', 720, 1280],
    ['sideways', 1280, 960],
  ])('records a selfie video the way the viewfinder shows it, with its sound: %s camera', async (_shape, width, height) => {
    const front = stream(true);
    getUserMedia.mockResolvedValueOnce(stream(true)).mockResolvedValueOnce(front);
    const { container } = render(viewfinder());
    await pictureArrives(container);
    await turnToFront(container, width, height);
    expect(shownMirrored(container)).toBe(true);

    tap('Record video');
    const recorded = FakeRecorder.made[0].source as MediaStream;
    expect(recorded.getVideoTracks()).toEqual([canvasTrack]);
    expect(recorded.getAudioTracks()).toEqual(front.getAudioTracks());
    expect(pictures().length).toBeGreaterThan(1); // the cover and the recording
    pictures().forEach((d) => expect(d.mirrored).toBe(true));
  });

  it('does not show a selfie video mirrored where it cannot be recorded that way', async () => {
    Reflect.deleteProperty(HTMLCanvasElement.prototype, 'captureStream');
    const front = stream(true);
    getUserMedia.mockResolvedValueOnce(stream(true)).mockResolvedValueOnce(front).mockImplementation(async () => stream(false));
    const { container, rerender } = render(viewfinder());
    await pictureArrives(container);
    await turnToFront(container);
    expect(shownMirrored(container)).toBe(false);
    tap('Record video');
    expect(FakeRecorder.made[0].source).toBe(front);
    expect(pictures().map((d) => d.mirrored)).toEqual([false]);

    rerender(viewfinder({ mode: 'photo' }));
    expect(shownMirrored(container)).toBe(true); // a photo can always be turned around
  });

  it('draws every single picture of the camera into a redrawn recording, and stops when it ends', async () => {
    let next = (_: unknown) => {};
    const cancelled = vi.fn();
    Object.assign(HTMLVideoElement.prototype, {
      requestVideoFrameCallback: (fn: typeof next) => ((next = fn), 7),
      cancelVideoFrameCallback: cancelled,
    });
    try {
      getUserMedia.mockResolvedValue(stream(true));
      const { container } = render(viewfinder());
      await pictureArrives(container, 1280, 960);
      const capture = vi.spyOn(HTMLCanvasElement.prototype, 'captureStream');
      tap('Record video');
      // A limit has its own clock, which drops pictures wherever it disagrees with the camera's
      expect(capture).toHaveBeenCalledExactlyOnceWith();
      const atStart = pictures().length;
      for (let i = 1; i <= 3; i++) {
        next(0);
        expect(pictures()).toHaveLength(atStart + i);
      }
      laterBy(2000);
      tap('Stop recording');
      await waitFor(() => expect(cancelled).toHaveBeenCalledWith(7));
      expect(canvasTrack.stop).toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback');
      Reflect.deleteProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback');
    }
  });

  it('records 30 pictures a second where it has to draw at the speed of the screen', async () => {
    getUserMedia.mockResolvedValue(stream(true));
    const { container } = render(viewfinder());
    await pictureArrives(container, 1280, 960);
    const capture = vi.spyOn(HTMLCanvasElement.prototype, 'captureStream');
    tap('Record video');
    expect(capture).toHaveBeenCalledExactlyOnceWith(30);
  });

  it('stops by itself when the longest time is reached, and keeps the video', async () => {
    getUserMedia.mockResolvedValue(stream(true));
    const onCapture = vi.fn();
    const { container } = render(viewfinder({ onCapture }));
    await pictureArrives(container);
    vi.useFakeTimers();
    try {
      tap('Record video');
      act(() => void vi.advanceTimersByTime(29_000));
      expect(screen.getByText('0:29 / 0:30')).toBeInTheDocument();
      expect(onCapture).not.toHaveBeenCalled();
      act(() => void vi.advanceTimersByTime(1000));
      expect(FakeRecorder.made[0].state).toBe('inactive');
    } finally {
      vi.useRealTimers();
    }
    expect(await handedOver(onCapture)).toMatchObject({ kind: 'video', durationSec: 30 });
  });

  it('asks a sideways camera for more detail, because only its middle is kept', async () => {
    const sideways = stream(true);
    const upright = stream(true);
    getUserMedia.mockResolvedValueOnce(sideways).mockResolvedValueOnce(upright);
    const first = render(viewfinder());
    await pictureArrives(first.container, 1280, 720);
    const asked = vi.mocked(sideways.getVideoTracks()[0].applyConstraints).mock.calls[0][0];
    expect(asked.height.ideal).toBeGreaterThan(720);
    first.unmount();

    const second = render(viewfinder());
    await pictureArrives(second.container, 720, 1280);
    expect(upright.getVideoTracks()[0].applyConstraints).not.toHaveBeenCalled();
  });

  it('ends a direct recording when the phone is turned, so the video stays upright', async () => {
    getUserMedia.mockResolvedValue(stream(true));
    const onCapture = vi.fn();
    const { container } = render(viewfinder({ onCapture }));
    await pictureArrives(container, 720, 1280);
    tap('Record video');
    laterBy(2000);
    turnPicture(container.querySelector('video')!, 1280, 720);
    fireEvent(container.querySelector('video')!, new Event('resize'));
    expect(await handedOver(onCapture)).toMatchObject({ kind: 'video' });
  });

  it.each([
    [
      'the phone was turned',
      'The recording ended when the phone was turned.',
      (container: HTMLElement) => {
        turnPicture(container.querySelector('video')!, 1280, 720);
        fireEvent(container.querySelector('video')!, new Event('resize'));
      },
    ],
    ['the person left bits', 'The recording ended when you left bits.', () => setHidden(true)],
    ['the camera was taken away', 'The recording ended because the camera stopped.', () => camera.getVideoTracks()[0].end()],
    ['a call has the camera', 'The recording ended because the camera stopped.', () => camera.getVideoTracks()[0].mute()],
    ['the headset was unplugged', 'The recording ended because the microphone stopped.', () => camera.getAudioTracks()[0].end()],
    ['a call has the microphone', 'The recording ended because the microphone stopped.', () => camera.getAudioTracks()[0].mute()],
    ['the recorder gave up', 'The recording ended by itself.', () => void FakeRecorder.made[0].fail()],
  ])('keeps what was recorded and says why it ended early: %s', async (_, reason, ends) => {
    camera = stream(true);
    getUserMedia.mockResolvedValue(camera);
    const onCapture = vi.fn();
    const { container } = render(viewfinder({ onCapture }));
    await pictureArrives(container, 720, 1280);
    tap('Record video');
    laterBy(3000);
    act(() => ends(container));
    expect(await handedOver(onCapture)).toMatchObject({
      kind: 'video', videoUrl: 'blob:http://localhost/clip', durationSec: 3, endedBecause: reason, silent: false,
    });
    const { picture, sound } = await lengthsOf(fileOf());
    expect(picture).toBeCloseTo(3, 1);
    expect(sound).toBeCloseTo(3, 1);
  });

  it('a redrawn recording ends too when the camera or the microphone is lost', async () => {
    for (const kind of ['video', 'audio']) {
      camera = stream(true);
      getUserMedia.mockResolvedValue(camera);
      const onCapture = vi.fn();
      const { container, unmount } = render(viewfinder({ onCapture }));
      await pictureArrives(container, 1280, 720);
      tap('Record video');
      laterBy(3000);
      act(() => camera.getTracks().find((t) => t.kind === kind)!.end());
      expect((await handedOver(onCapture)).endedBecause).toMatch(kind === 'video' ? /the camera stopped/ : /the microphone stopped/);
      unmount();
    }
  });

  it('goes on when a phone only mutes the microphone for a moment', async () => {
    camera = stream(true);
    getUserMedia.mockResolvedValue(camera);
    const onCapture = vi.fn();
    const { container } = render(viewfinder({ onCapture }));
    await pictureArrives(container);
    tap('Record video');
    const [microphone] = camera.getAudioTracks();
    act(() => microphone.mute());
    await act(() => new Promise((done) => setTimeout(done, 200)));
    act(() => microphone.mute(false));
    await act(() => new Promise((done) => setTimeout(done, 500)));
    expect(FakeRecorder.made[0].state).toBe('recording');
    laterBy(3000);
    tap('Stop recording');
    expect((await handedOver(onCapture)).endedBecause).toBeUndefined();
  });

  it('ends also when the recorder fails without another word, and can be used again', async () => {
    getUserMedia.mockResolvedValue(stream(true));
    const { container } = render(viewfinder());
    await pictureArrives(container);
    tap('Record video');
    laterBy(3000);
    act(() => void FakeRecorder.made[0].fail('says no more'));
    expect(await screen.findByText(/Nothing was recorded/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record video' })).toBeEnabled();
  });

  it('keeps the video when the browser never says that it has stopped', async () => {
    getUserMedia.mockResolvedValue(stream(true));
    FakeRecorder.neverStops = true;
    const onCapture = vi.fn();
    const { container } = render(viewfinder({ onCapture }));
    await pictureArrives(container);
    tap('Record video');
    laterBy(3000);
    const later = vi.spyOn(window, 'setTimeout');
    tap('Stop recording');
    await act(() => new Promise((done) => setTimeout(done, 200)));
    expect(onCapture).not.toHaveBeenCalled();
    const [giveUp] = later.mock.calls.find(([, ms]) => ms === 5000)!;
    await act(async () => (giveUp as () => void)());
    expect(await handedOver(onCapture)).toMatchObject({ durationSec: 3 });
  });

  describe('what the browser does not notice', () => {
    const record = async (loses: (camera: FakeStream) => void) => {
      camera = stream(true);
      getUserMedia.mockResolvedValue(camera);
      const onCapture = vi.fn();
      const { container } = render(viewfinder({ onCapture }));
      await pictureArrives(container);
      tap('Record video');
      laterBy(1500);
      loses(camera);
      laterBy(2500);
      tap('Stop recording');
      return handedOver(onCapture);
    };
    it.each([
      ['sound', 'The sound stopped early, so the video ends there.', (c: FakeStream) => c.getAudioTracks()[0].gone()],
      ['picture', 'The picture stopped early, so the video ends there.', (c: FakeStream) => c.getVideoTracks()[0].gone()],
    ])('shows in the file: the %s stops, and the video is never longer than both', async (_, says, loses) => {
      const video = await record(loses);
      expect(video).toMatchObject({ endedBecause: says, silent: false, durationSec: 2 });
      const { picture, sound } = await lengthsOf(fileOf());
      expect(Math.abs(picture! - sound!)).toBeLessThanOrEqual(0.2);
      expect(picture).toBeLessThan(1.7);
    });

    it('a microphone that never gave anything', async () => {
      const made = await videoFile(4, 0);
      const video = await record(() => (FakeRecorder.gives = made));
      expect(video).toMatchObject({ silent: true, durationSec: 4, endedBecause: 'The microphone gave no sound, so this video has none.' });
    });

    it('a sound that comes late', async () => {
      const made = await videoFile(4, 4, 1);
      const video = await record(() => (FakeRecorder.gives = made));
      expect(video).toMatchObject({ silent: false, endedBecause: 'The beginning of this video has no sound.' });
    });

    it('a file that is no video', async () => {
      getUserMedia.mockResolvedValue(stream(true));
      FakeRecorder.gives = 'broken';
      const onCapture = vi.fn();
      const { container } = render(viewfinder({ onCapture }));
      await pictureArrives(container);
      tap('Record video');
      laterBy(3000);
      tap('Stop recording');
      expect(await screen.findByText("The recording didn't turn out. Please try again.")).toBeInTheDocument();
      expect(onCapture).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Record video' })).toBeEnabled();
    });
  });

  it.each([
    ['unplugged', (m: FakeTrack) => m.end()],
    ['muted by the phone', (m: FakeTrack) => m.mute()],
  ])('says that there will be no sound when the microphone is %s before the recording, and records without it', async (_, loses) => {
    camera = stream(true);
    getUserMedia.mockResolvedValue(camera);
    const onCapture = vi.fn();
    const { container } = render(viewfinder({ onCapture }));
    await pictureArrives(container);
    act(() => loses(camera.getAudioTracks()[0]));
    expect(screen.getByText(/Microphone is off. No sound in this video/)).toBeInTheDocument();
    tap('Record video');
    expect(FakeRecorder.made[0].source.getAudioTracks()).toEqual([]);
    await act(() => new Promise((done) => setTimeout(done, 600)));
    laterBy(3000);
    tap('Stop recording');
    expect(await handedOver(onCapture)).toMatchObject({ silent: true, endedBecause: undefined });
  });

  it('has sound again when the phone gives the microphone back before the recording', async () => {
    camera = stream(true);
    getUserMedia.mockResolvedValue(camera);
    const { container } = render(viewfinder());
    await pictureArrives(container);
    act(() => camera.getAudioTracks()[0].mute());
    act(() => camera.getAudioTracks()[0].mute(false));
    expect(screen.queryByText(/Microphone is off/)).toBeNull();
    tap('Record video');
    expect(FakeRecorder.made[0].source.getAudioTracks()).toHaveLength(1);
  });

  it('keeps the camera from being left or used while the file is looked at, and forgets it when the sheet is closed', async () => {
    getUserMedia.mockResolvedValue(stream(true));
    FakeRecorder.takes = 100;
    const [onCapture, onRecordingChange] = [vi.fn(), vi.fn()];
    const { container, unmount } = render(viewfinder({ onCapture, onRecordingChange, onUpload: vi.fn() }));
    await pictureArrives(container);
    tap('Record video');
    laterBy(3000);
    tap('Stop recording');
    expect(onRecordingChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByText('One moment…')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Flip camera' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Record video' })).toBeDisabled();
    unmount();
    await act(() => new Promise((done) => setTimeout(done, 400)));
    expect(onCapture).not.toHaveBeenCalled();
  });

  it('gives no reason when the person ended it', async () => {
    getUserMedia.mockResolvedValue(stream(true));
    const onCapture = vi.fn();
    const { container } = render(viewfinder({ onCapture }));
    await pictureArrives(container);
    tap('Record video');
    laterBy(3000);
    tap('Stop recording');
    expect((await handedOver(onCapture)).endedBecause).toBeUndefined();
  });

  it.each([
    [true, false],
    [false, true],
  ])('knows whether the video has no sound: microphone %s', async (withSound, silent) => {
    getUserMedia.mockImplementation(async (c: MediaStreamConstraints) => {
      if (c.audio && !withSound) throw new DOMException('denied', 'NotAllowedError');
      return stream(withSound);
    });
    const onCapture = vi.fn();
    const { container } = render(viewfinder({ onCapture }));
    await pictureArrives(container);
    tap('Record video');
    laterBy(3000);
    tap('Stop recording');
    expect(await handedOver(onCapture)).toMatchObject({ silent, endedBecause: undefined });
  });

  it('gives every photo and the first picture of every video the mark of bits, or the server takes neither', async () => {
    getUserMedia.mockImplementation(async () => stream(true));
    const onCapture = vi.fn();
    const photo = render(viewfinder({ mode: 'photo', onCapture }));
    await pictureArrives(photo.container);
    tap('Snap photo');
    photo.unmount();
    const video = render(viewfinder({ onCapture }));
    await pictureArrives(video.container);
    tap('Record video');
    laterBy(3000);
    tap('Stop recording');

    await waitFor(() => expect(onCapture).toHaveBeenCalledTimes(2));
    for (const [{ mediaUrl }] of onCapture.mock.calls) {
      expect(mediaUrl).toMatch(/^data:image\/jpeg;base64,/);
      expect(atob(mediaUrl.split(',')[1])).toContain('source=bits_inline');
    }
  });

  describe('a camera that was refused or is busy', () => {
    const refused = () => new DOMException('denied', 'NotAllowedError');
    const tryAgain = () => screen.getByRole('button', { name: 'Try again' });
    afterEach(() => Reflect.deleteProperty(navigator, 'permissions'));

    it.each([
      ['refused', refused()],
      ['busy', new DOMException('busy', 'NotReadableError')],
    ])('can be tried again: %s', async (_, problem) => {
      getUserMedia.mockRejectedValue(problem);
      const { container } = render(viewfinder());
      fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
      await act(async () => {});
      expect(tryAgain()).toBeInTheDocument(); // still no

      const camera = stream(true);
      getUserMedia.mockReset().mockResolvedValue(camera);
      await waitFor(() => expect(tryAgain()).toHaveAttribute('aria-busy', 'false'));
      fireEvent.click(tryAgain());
      await waitFor(() => expect(container.querySelector('video')).not.toBeNull());
      await pictureArrives(container);
      expect(getUserMedia).toHaveBeenCalledOnce(); // the person is asked once, not twice
      expect(container.querySelector('video')!.srcObject).toBe(camera);
      expect(screen.getByRole('button', { name: 'Record video' })).toBeEnabled();
    });

    it('opens by itself once the person has allowed it', async () => {
      const permission = { state: 'denied', onchange: null as null | (() => void) };
      Object.defineProperty(navigator, 'permissions', { value: { query: async () => permission }, configurable: true });
      getUserMedia.mockRejectedValue(refused());
      const { container } = render(viewfinder());
      await screen.findByText(/Allow it in your browser settings/);
      await waitFor(() => expect(permission.onchange).not.toBeNull());

      getUserMedia.mockReset().mockResolvedValue(stream(true));
      permission.state = 'prompt';
      await act(async () => permission.onchange!());
      expect(getUserMedia).not.toHaveBeenCalled(); // that would ask the person out of nowhere
      permission.state = 'granted';
      await act(async () => permission.onchange!());
      await pictureArrives(container);
      expect(screen.queryByText(/Allow it/)).toBeNull();
    });

    it.each([
      ['left', (view: RenderResult) => view.unmount()],
      ['put the phone away', () => setHidden(true)],
      ['went on to photos', (view: RenderResult) => view.rerender(viewfinder({ mode: 'photo' }))],
    ])('is let go when the person %s while it was tried again', async (_, goes) => {
      getUserMedia.mockRejectedValue(refused());
      const view = render(viewfinder());
      const button = await screen.findByRole('button', { name: 'Try again' });
      const late = stream(true);
      let open = (_: unknown) => {};
      getUserMedia.mockReturnValueOnce(new Promise((resolve) => (open = resolve)));
      fireEvent.click(button);
      act(() => goes(view));
      await act(async () => open(late));
      late.getTracks().forEach((t) => expect(t.stop).toHaveBeenCalled());
    });

    it('is asked for once when the answer to the question changes the permission too', async () => {
      const permission = { state: 'prompt', onchange: null as null | (() => void) };
      Object.defineProperty(navigator, 'permissions', { value: { query: async () => permission }, configurable: true });
      getUserMedia.mockRejectedValue(refused());
      render(viewfinder());
      const button = await screen.findByRole('button', { name: 'Try again' });
      await waitFor(() => expect(permission.onchange).not.toBeNull());
      getUserMedia.mockReset().mockReturnValue(new Promise(() => {}));
      fireEvent.click(button);
      permission.state = 'granted';
      await act(async () => permission.onchange!());
      expect(getUserMedia).toHaveBeenCalledOnce();
    });

    it('is not offered again where there can be none', async () => {
      Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
      render(viewfinder());
      await screen.findByText(/can't open inside bits/);
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    });
  });

  it('keeps the longest video well under the size the server takes', async () => {
    getUserMedia.mockResolvedValue(stream(true));
    const { container } = render(viewfinder({ maxVideoSec: 30 }));
    await pictureArrives(container);
    tap('Record video');
    const { videoBitsPerSecond = 0, audioBitsPerSecond = 0 } = FakeRecorder.made[0].options!;
    const bytes = ((videoBitsPerSecond + audioBitsPerSecond) / 8) * 30;
    expect(videoBitsPerSecond).toBeGreaterThanOrEqual(2_000_000);
    expect(bytes).toBeLessThan(14 * 1024 * 1024 * 0.75);
  });

  it('tells its parent while it records, and leaves only the stop button then', async () => {
    getUserMedia.mockResolvedValue(stream(true));
    const onRecordingChange = vi.fn();
    const { container } = render(viewfinder({ onRecordingChange, onUpload: vi.fn() }));
    await pictureArrives(container);
    expect(screen.getByRole('button', { name: 'Flip camera' })).toBeInTheDocument();
    expect(screen.queryByText('Live')).toBeNull();

    tap('Record video');
    expect(onRecordingChange).toHaveBeenLastCalledWith(true);
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Stop recording']);
    expect(screen.getByText('0:00 / 0:30')).toBeInTheDocument();

    laterBy(2000);
    tap('Stop recording');
    await waitFor(() => expect(onRecordingChange).toHaveBeenLastCalledWith(false));
  });

  it('offers an upload beside the shutter, and also when there is no camera', async () => {
    getUserMedia.mockResolvedValueOnce(stream(true));
    const onUpload = vi.fn();
    const { container, unmount } = render(viewfinder({ onUpload }));
    await pictureArrives(container);
    tap('Upload');
    expect(onUpload).toHaveBeenCalledOnce();
    unmount();

    getUserMedia.mockRejectedValue(new DOMException('denied', 'NotAllowedError'));
    render(viewfinder({ onUpload }));
    await screen.findByText(/Allow it in your browser settings/);
    tap('Upload');
    expect(onUpload).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Open phone camera' })).toBeInTheDocument();
  });

  it('shows the heading above its own messages, also without a camera, and clears it away while recording', async () => {
    getUserMedia.mockImplementation(async (c: MediaStreamConstraints) => {
      if (c.audio) throw new DOMException('denied', 'NotAllowedError');
      return stream(false);
    });
    const heading = <h3>What is in front of you?</h3>;
    const { container, unmount } = render(viewfinder({ heading }));
    await pictureArrives(container);
    const before = (a: HTMLElement, b: HTMLElement) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(before(screen.getByText('What is in front of you?'), screen.getByText(/Microphone is off/))).toBe(true);

    tap('Record video');
    expect(screen.queryByText('What is in front of you?')).toBeNull();
    expect(screen.getByText(/Microphone is off/)).toBeInTheDocument();
    unmount();

    getUserMedia.mockRejectedValue(new DOMException('denied', 'NotAllowedError'));
    render(viewfinder({ heading }));
    const reason = await screen.findByText(/Allow it in your browser settings/);
    expect(before(screen.getByText('What is in front of you?'), reason)).toBe(true);
  });

  it('darkens the picture behind its own words, however long the heading is and wherever the notch ends', async () => {
    getUserMedia.mockResolvedValue(stream(true));
    const { container } = render(viewfinder({ heading: <h3>What is in front of you?</h3> }));
    await pictureArrives(container);
    const head = container.querySelector('.head-fade')!;
    expect(head).toHaveClass('top-0', '-bottom-24', '-z-10');
    expect(head.parentElement).toHaveClass('isolate', 'safe-top');
    expect(head.parentElement).toContainElement(screen.getByText('What is in front of you?'));
    // The note of the parent ends 106 px above the safe area and is two lines high
    expect(container.querySelector('.foot-fade')).toHaveClass('bottom-0', 'h-[calc(env(safe-area-inset-bottom,0px)+150px+6rem)]');
  });

  it('does not end a recording on the second half of a double tap', async () => {
    getUserMedia.mockResolvedValue(stream(true));
    const onCapture = vi.fn();
    const { container } = render(viewfinder({ onCapture }));
    await pictureArrives(container);
    tap('Record video');
    laterBy(200);
    tap('Stop recording');
    expect(onCapture).not.toHaveBeenCalled();
    laterBy(2000);
    tap('Stop recording');
    await handedOver(onCapture);
  });

  it('says so and stays ready when the phone delivered an empty recording', async () => {
    FakeRecorder.gives = '';
    getUserMedia.mockResolvedValue(stream(true));
    const onCapture = vi.fn();
    const { container } = render(viewfinder({ onCapture }));
    await pictureArrives(container);
    tap('Record video');
    laterBy(2000);
    tap('Stop recording');
    expect(await screen.findByText(/Nothing was recorded/)).toBeInTheDocument();
    expect(onCapture).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Record video' })).toBeEnabled();
  });
});
