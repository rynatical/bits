// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClipLayer } from '../../src/studio/media.ts';

/** A layer whose video takes its time to jump, as large files do: `land` ends the jump. */
function slowLayer() {
  for (const name of ['play', 'pause', 'load'] as const) vi.spyOn(HTMLMediaElement.prototype, name).mockReturnValue(undefined as never);
  let sec = 0;
  let seeking = false;
  Object.defineProperties(HTMLMediaElement.prototype, {
    readyState: { configurable: true, get: () => 4 },
    paused: { configurable: true, get: () => true },
    seeking: { configurable: true, get: () => seeking },
    currentTime: { configurable: true, get: () => sec, set: (to: number) => ((sec = to), (seeking = true)) },
  });
  const onNewFrame = vi.fn();
  const layer = new ClipLayer({ width: 1, height: 1, durationSec: 60, url: 'blob:x' }, document.body, onNewFrame);
  const land = () => {
    if (!seeking) return false;
    seeking = false;
    layer.video.dispatchEvent(new Event('seeked'));
    return true;
  };
  return { layer, onNewFrame, land };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const name of ['readyState', 'paused', 'seeking', 'currentTime']) Reflect.deleteProperty(HTMLMediaElement.prototype, name);
});

describe('a still frame of a clip', () => {
  it('is the last one asked for, however long the jumps take', () => {
    const { layer, onNewFrame, land } = slowLayer();
    for (const sec of [5, 10, 15, 24.9]) layer.hush(sec);
    expect(layer.video.currentTime).toBe(5); // one jump at a time
    land();
    expect(layer.video.currentTime).toBe(24.9);
    onNewFrame.mockClear();
    expect(land()).toBe(true);
    expect(onNewFrame).toHaveBeenCalled();
    expect(land()).toBe(false); // and then it rests
  });

  it('is the first one again when the finger went back to it', () => {
    const { layer, land } = slowLayer();
    for (const sec of [5, 10, 5]) layer.hush(sec);
    while (land());
    expect(layer.video.currentTime).toBe(5);
  });
});
