// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readCapturedVideo } from '../../src/utils/mediaAuth.ts';

/**
 * A browser's video element as far as a cover needs it. Chrome says "loadeddata" before there is a
 * picture to draw: until then a canvas stays see-through, and as a JPEG that is black.
 */
let video: HTMLVideoElement;
let hasPicture: boolean;
let width: number;
let pictureAfterSeeking: boolean;
let seeks: number[];
let cover: HTMLCanvasElement;

beforeEach(() => {
  hasPicture = false;
  width = 720;
  pictureAfterSeeking = true;
  seeks = [];
  URL.createObjectURL = vi.fn(() => 'blob:clip');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockReturnValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockReturnValue(undefined);
  const create = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    const el = create(tag);
    if (tag === 'video') {
      video = el as HTMLVideoElement;
      Object.defineProperties(video, {
        duration: { value: 8.2 },
        videoWidth: { get: () => width },
        videoHeight: { value: 1280 },
        currentTime: {
          get: () => seeks.at(-1) ?? 0,
          set: (at: number) => {
            seeks.push(at);
            queueMicrotask(() => {
              hasPicture = pictureAfterSeeking;
              video.dispatchEvent(new Event('seeked'));
            });
          },
        },
      });
    }
    if (tag === 'canvas') {
      let drawn = false;
      cover = el as HTMLCanvasElement;
      Object.assign(el, {
        getContext: () => ({
          drawImage: () => (drawn = hasPicture),
          getImageData: () => ({ data: [90, 90, 90, drawn ? 255 : 0] }),
        }),
        toDataURL: () => `data:image/jpeg;base64,${btoa(`\xff\xd8${drawn ? 'a real picture' : 'all black'}\xff\xd9`)}`,
      });
    }
    return el;
  }) as never);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const read = () => {
  const result = readCapturedVideo(new File(['x'], 'clip.mp4', { type: 'video/mp4' }));
  video.dispatchEvent(new Event('loadeddata'));
  return result;
};
const pictureIn = (url: string | undefined) => url && atob(url.split(',')[1]).match(/a real picture|all black/)?.[0];

describe('the cover of an uploaded video', () => {
  it('is a frame that was really there, never the black of an empty canvas', async () => {
    const { posterUrl, durationSec } = await read();
    expect(pictureIn(posterUrl)).toBe('a real picture');
    expect(durationSec).toBe(8.2);
  });

  it('is the very first frame where the browser has it at once', async () => {
    hasPicture = true;
    expect(pictureIn((await read()).posterUrl)).toBe('a real picture');
    expect(seeks).toEqual([]);
  });

  it('has the shape of the video, so that nothing jumps when it starts', async () => {
    await read();
    expect([cover.width, cover.height]).toEqual([720, 1280]);
  });

  it('is left out when there is no frame at all', async () => {
    pictureAfterSeeking = false;
    const { posterUrl, durationSec } = await read();
    expect(posterUrl).toBeUndefined();
    expect(durationSec).toBe(8.2);
  });

  it('never keeps anybody waiting', async () => {
    vi.useFakeTimers();
    const reading = readCapturedVideo(new File(['x'], 'clip.mp4', { type: 'video/mp4' }));
    await vi.advanceTimersByTimeAsync(4000);
    expect(await reading).toEqual({ posterUrl: undefined, durationSec: 8.2 });
  });

  it('waits longer for a large video that takes its time to open', async () => {
    vi.useFakeTimers();
    width = 0;
    const reading = readCapturedVideo(new File(['x'], 'clip.mov', { type: 'video/quicktime' }));
    await vi.advanceTimersByTimeAsync(8000);
    width = 720;
    hasPicture = true;
    video.dispatchEvent(new Event('loadedmetadata'));
    video.dispatchEvent(new Event('loadeddata'));
    const { posterUrl, unreadable } = await reading;
    expect(pictureIn(posterUrl)).toBe('a real picture');
    expect(unreadable).toBeUndefined();
  });

  it('says so when this phone cannot show the video at all', async () => {
    vi.useFakeTimers();
    width = 0;
    const never = readCapturedVideo(new File(['x'], 'clip.mov', { type: 'video/quicktime' }));
    await vi.advanceTimersByTimeAsync(10_100);
    expect((await never).unreadable).toBe(true);

    const onlySound = readCapturedVideo(new File(['x'], 'clip.mov', { type: 'video/quicktime' }));
    video.dispatchEvent(new Event('loadedmetadata'));
    expect((await onlySound).unreadable).toBe(true);
  });
});
