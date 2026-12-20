import { describe, expect, it } from 'vitest';
import { freePart } from '../../src/studio/freePart.ts';
import { Box, frameSize, LightStep, lightSteps, overlayBox, Size, textBox, wrapText } from '../../src/studio/picture.ts';
import { pictureFit } from '../../src/utils/pictureShape.ts';
import { bareType, pickType, videoBitsPerSec } from '../../src/studio/recording.ts';

describe('shape of the finished video', () => {
  it('keeps the shape of the clip, no larger than needed and with even sides', () => {
    expect(frameSize({ width: 1080, height: 1920 })).toEqual({ width: 720, height: 1280 });
    expect(frameSize({ width: 3840, height: 2160 })).toEqual({ width: 1280, height: 720 });
    expect(frameSize({ width: 960, height: 1280 })).toEqual({ width: 720, height: 960 });
    expect(frameSize({ width: 2400, height: 900 })).toEqual({ width: 1280, height: 480 });
    expect(frameSize({ width: 481, height: 641 })).toEqual({ width: 482, height: 642 });
  });

  it('puts a layer top right in its own shape', () => {
    for (const frame of SHAPES) {
      for (const layer of LAYERS) {
        const free = freePart(frame, false);
        const box = overlayBox(frame, layer, free);
        expect(box.width / box.height).toBeCloseTo(layer.width / layer.height);
        expect(box.width * box.height).toBeGreaterThan(0.008 * frame.width * frame.height);
        expect(box.x + box.width / 2).toBeGreaterThan(free.x + free.width / 2);
        expect(box.y + box.height / 2).toBeLessThan(free.y + free.height * 0.7);
      }
    }
  });
});

it('what lies on a picture never touches its edge', () => {
  for (const frame of SHAPES) {
    const free = freePart(frame, false);
    const air = 0.03 * Math.min(frame.width, frame.height);
    for (const gap of [free.x, free.y, frame.width - free.x - free.width, frame.height - free.y - free.height]) {
      expect(gap).toBeGreaterThan(air);
    }
  }
});

const SHAPES: Size[] = [
  { width: 720, height: 1280 },
  { width: 720, height: 960 },
  { width: 720, height: 900 },
  { width: 590, height: 1280 },
  { width: 720, height: 720 },
  { width: 960, height: 720 },
  { width: 1280, height: 720 },
];
const LAYERS: Size[] = [{ width: 720, height: 960 }, { width: 1280, height: 720 }, { width: 400, height: 1600 }, { width: 2400, height: 400 }];

// Measured in the feed, in pixels from the edges of the screen. A caption has two lines here.
const PHONES = [
  { width: 320, height: 568, top: 20, bottom: 0 },
  { width: 360, height: 640, top: 0, bottom: 0 },
  { width: 375, height: 667, top: 20, bottom: 0 },
  { width: 360, height: 800, top: 24, bottom: 24 },
  { width: 375, height: 812, top: 50, bottom: 34 },
  { width: 393, height: 852, top: 59, bottom: 34 },
  { width: 412, height: 915, top: 24, bottom: 24 },
  { width: 430, height: 932, top: 59, bottom: 34 },
  { width: 440, height: 956, top: 62, bottom: 34 },
];
const NAME_ENDS = 112;
const FOOT_BEGINS = 170 + 10 + 2 * 21.4;
const REPLY_LINE = 42;
/** The dots at the right that count today's bits. */
const DOTS = 13;

describe.each(PHONES)('in the feed of a phone with $width by $height', (phone) => {
  /** Where something in the picture ends up on that phone. */
  const onPhone = (frame: Size, box: Box) => {
    const scale = pictureFit(frame) === 'full-width' ? phone.width / frame.width : phone.height / frame.height;
    const left = (phone.width - frame.width * scale) / 2 + box.x * scale;
    const top = (phone.height - frame.height * scale) / 2 + box.y * scale;
    return { left, top, right: left + box.width * scale, bottom: top + box.height * scale };
  };
  const expectClear = (frame: Size, box: Box, isReply: boolean) => {
    const seen = onPhone(frame, box);
    expect(seen.left).toBeGreaterThanOrEqual(0);
    expect(seen.right).toBeLessThan(phone.width - DOTS);
    expect(seen.top).toBeGreaterThanOrEqual(phone.top + NAME_ENDS);
    expect(seen.bottom).toBeLessThanOrEqual(phone.height - phone.bottom - FOOT_BEGINS - (isReply ? REPLY_LINE : 0));
  };

  it.each([false, true])('a layer is whole, and clear of the name, caption, buttons and dots (reply: %s)', (isReply) => {
    for (const frame of SHAPES) for (const layer of LAYERS) expectClear(frame, overlayBox(frame, layer, freePart(frame, isReply)), isReply);
  });

  it.each([false, true])('text is too, wherever it was put (reply: %s)', (isReply) => {
    for (const frame of SHAPES) {
      const measure = (text: string, size: number) => text.length * size * 0.55;
      for (const text of ['Hi', 'A walk by the river on Sunday with everyone and the dog too', 'W'.repeat(60)]) {
        for (const textY of [0, 50, 100]) expectClear(frame, textBox(frame, freePart(frame, isReply), text, textY, measure).box, isReply);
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
