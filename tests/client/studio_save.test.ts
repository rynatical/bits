// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveVideo, usesShareSheet } from '../../src/studio/saveVideo.ts';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 Version/19.0 Mobile/15E148 Safari/604.1';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/19.0 Safari/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36';

const share = vi.fn();
function device(userAgent: string, maxTouchPoints: number) {
  for (const [key, value] of Object.entries({ userAgent, maxTouchPoints, share, canShare: () => true })) {
    Object.defineProperty(navigator, key, { configurable: true, value });
  }
}

const video = new Blob(['finished'], { type: 'video/mp4' });
let downloaded: string[] = [];

beforeEach(() => {
  downloaded = [];
  URL.createObjectURL = vi.fn(() => 'blob:finished');
  URL.revokeObjectURL = vi.fn();
  vi.useFakeTimers();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloaded.push(this.download);
  });
});

afterEach(() => {
  for (const key of ['userAgent', 'maxTouchPoints', 'share', 'canShare']) delete (navigator as unknown as Record<string, unknown>)[key];
  vi.useRealTimers();
  vi.restoreAllMocks();
  share.mockReset();
});

describe('saving the finished video', () => {
  it('uses the share sheet on an iPhone or iPad only', () => {
    device(IPHONE, 5);
    expect(usesShareSheet()).toBe(true);
    device(MAC, 5); // an iPad
    expect(usesShareSheet()).toBe(true);
    for (const [agent, touches] of [[MAC, 0], [ANDROID, 5], [WINDOWS, 10]] as const) {
      device(agent, touches);
      expect(usesShareSheet()).toBe(false);
    }
  });

  it('hands an iPhone the file itself, and notices when the sheet is closed', async () => {
    device(IPHONE, 5);
    share.mockResolvedValueOnce(undefined);
    expect(await saveVideo(video)).toBe('shared');
    const [{ files }] = share.mock.calls[0];
    expect(files[0].name).toMatch(/^bits-[\d-]+\.mp4$/);
    expect(files[0].type).toBe('video/mp4');

    share.mockRejectedValueOnce(new DOMException('closed', 'AbortError'));
    expect(await saveVideo(video)).toBe('cancelled');
    expect(downloaded).toEqual([]);
  });

  it('does not claim that it is saved when an iPhone wants another tap first', async () => {
    device(IPHONE, 5);
    share.mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'));
    expect(await saveVideo(video)).toBe('tap-again');
    expect(downloaded).toEqual([]);
  });

  it('downloads everywhere else, and when the sheet does not open', async () => {
    device(ANDROID, 5);
    expect(await saveVideo(video)).toBe('saved');
    expect(share).not.toHaveBeenCalled();

    device(IPHONE, 5);
    share.mockRejectedValueOnce(new DOMException('no', 'DataError'));
    expect(await saveVideo(video)).toBe('saved');
    expect(downloaded).toHaveLength(2);
  });
});
