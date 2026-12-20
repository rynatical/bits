import { describe, expect, it } from 'vitest';
import { frameSize, LightStep, lightSteps, overlayBox, wrapText } from '../../src/studio/picture.ts';
import { bareType, pickType, videoBitsPerSec } from '../../src/studio/recording.ts';

describe('shape of the finished video', () => {
  it('keeps the shape of the clip, no larger than needed and with even sides', () => {
    expect(frameSize({ width: 1080, height: 1920 })).toEqual({ width: 720, height: 1280 });
    expect(frameSize({ width: 3840, height: 2160 })).toEqual({ width: 1280, height: 720 });
    expect(frameSize({ width: 960, height: 1280 })).toEqual({ width: 720, height: 960 });
    expect(frameSize({ width: 2400, height: 900 })).toEqual({ width: 1280, height: 480 });
    expect(frameSize({ width: 481, height: 641 })).toEqual({ width: 482, height: 642 });
  });

  it('puts a layer inside the picture, top right, in its own shape', () => {
    for (const frame of [{ width: 720, height: 960 }, { width: 1280, height: 720 }, { width: 720, height: 1280 }]) {
      for (const layer of [{ width: 720, height: 960 }, { width: 1280, height: 720 }, { width: 400, height: 1600 }, { width: 2400, height: 400 }]) {
        const box = overlayBox(frame, layer);
        expect(box.width / box.height).toBeCloseTo(layer.width / layer.height);
        expect(box.x).toBeGreaterThan(frame.width * 0.45);
        expect(box.x + box.width).toBeLessThan(frame.width);
        expect(box.y).toBeGreaterThan(0);
        expect(box.y + box.height).toBeLessThan(frame.height * 0.75);
      }
    }
  });
});

describe('brightness and contrast', () => {
  // The blend formulas of the compositing spec, for an opaque picture under a gray fill.
  const blend = (picture: number, { op, gray, alpha }: LightStep) => {
    if (op === 'source-over') return picture * (1 - alpha) + gray * alpha;
    if (op === 'color-dodge') return picture === 0 ? 0 : Math.min(1, picture / (1 - gray));
    if (op === 'color-burn') return picture === 1 ? 1 : 1 - Math.min(1, (1 - picture) / gray);
    throw new Error(op);
  };
  const css = (x: number, brightness: number, contrast: number) => {
    const bright = Math.min(1, x * (1 + brightness / 100));
    return Math.min(1, Math.max(0, (bright - 0.5) * (1 + contrast / 100) + 0.5));
  };

  it('comes out as the CSS filters older bits are shown with', () => {
    for (const brightness of [-40, -13, 0, 20, 40]) {
      for (const contrast of [-40, -5, 0, 15, 40]) {
        for (let x = 0; x <= 1; x += 0.05) {
          const ours = lightSteps(brightness, contrast).reduce(blend, x);
          expect(ours).toBeCloseTo(css(x, brightness, contrast), 6);
        }
      }
    }
  });

  it('does nothing when both are at zero', () => {
    expect(lightSteps(0, 0)).toEqual([]);
  });
});

describe('text over the video', () => {
  const measure = (s: string) => Array.from(s).length;

  it('breaks between words', () => {
    expect(wrapText('  Sunday walk with the dog ', 12, measure)).toEqual(['Sunday walk', 'with the dog']);
    expect(wrapText('Hi', 12, measure)).toEqual(['Hi']);
    expect(wrapText('   ', 12, measure)).toEqual([]);
  });

  it('splits a word that is wider than the picture, without breaking an emoji', () => {
    expect(wrapText('so loooooong', 5, measure)).toEqual(['so', 'loooo', 'oong']);
    expect(wrapText('🎉🎉🎉', 2, measure)).toEqual(['🎉🎉', '🎉']);
    expect(wrapText('abc', 0.5, measure).join('')).toBe('abc');
  });
});

describe('the recorded file', () => {
  it('is MP4 wherever the browser can write it', () => {
    expect(pickType('video', () => true)).toMatch(/^video\/mp4/);
    expect(pickType('video', (t) => t.includes('webm'))).toMatch(/^video\/webm/);
    expect(pickType('voice', (t) => t === 'audio/mp4')).toBe('audio/mp4');
    expect(pickType('video', () => false)).toBeUndefined();
    expect(bareType('video/mp4;codecs=avc1.42E01F,mp4a.40.2')).toBe('video/mp4');
  });

  it('fits comfortably under the 14 MB upload limit at any length', () => {
    for (const sec of [0.5, 5, 12, 30]) {
      const bits = videoBitsPerSec(sec, { width: 720, height: 1280 }) + 128_000;
      expect((bits * sec) / 8).toBeLessThan(10.6 * 1024 * 1024);
    }
    expect(videoBitsPerSec(5, { width: 720, height: 1280 })).toBe(3_000_000);
    expect(videoBitsPerSec(5, { width: 320, height: 240 })).toBe(800_000);
  });
});
