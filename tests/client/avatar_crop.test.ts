import { describe, expect, it } from 'vitest';
import { CENTERED, cropRect, MAX_ZOOM, moveCrop, zoomCrop } from '../../src/utils/avatarCrop.ts';

const PORTRAIT = { width: 3000, height: 4000 };
const LANDSCAPE = { width: 4000, height: 3000 };

describe('Profile picture crop', () => {
  it('starts with the largest centred square of a portrait or landscape photo', () => {
    expect(cropRect(PORTRAIT, CENTERED)).toEqual({ x: 0, y: 500, size: 3000 });
    expect(cropRect(LANDSCAPE, CENTERED)).toEqual({ x: 500, y: 0, size: 3000 });
  });

  it('moves with the finger and stops at the edge of the photo', () => {
    const nudged = moveCrop(LANDSCAPE, CENTERED, 0.1, 0.1);
    expect(cropRect(LANDSCAPE, nudged)).toEqual({ x: 200, y: 0, size: 3000 }); // no room to move up or down

    expect(cropRect(LANDSCAPE, moveCrop(LANDSCAPE, CENTERED, 9, 9)).x).toBe(0);
    expect(cropRect(LANDSCAPE, moveCrop(LANDSCAPE, CENTERED, -9, -9)).x).toBeCloseTo(1000);
  });

  it('keeps the point between the fingers in place while zooming', () => {
    const anchor = { x: 0.25, y: -0.25 };
    const under = (crop: typeof CENTERED) => {
      const { x, y, size } = cropRect(PORTRAIT, crop);
      return [x + (0.5 + anchor.x) * size, y + (0.5 + anchor.y) * size];
    };

    const zoomed = zoomCrop(PORTRAIT, CENTERED, 2, anchor);

    expect(cropRect(PORTRAIT, zoomed).size).toBe(1500);
    expect(under(zoomed)).toEqual(under(CENTERED));
  });

  it('never zooms out past the edges or further in than the limit', () => {
    const corner = moveCrop(PORTRAIT, zoomCrop(PORTRAIT, CENTERED, 3), 9, 9);
    expect(cropRect(PORTRAIT, corner)).toEqual({ x: 0, y: 0, size: 1000 });

    expect(cropRect(PORTRAIT, zoomCrop(PORTRAIT, corner, 0.2))).toEqual({ x: 0, y: 0, size: 3000 });
    expect(zoomCrop(PORTRAIT, corner, 99).zoom).toBe(MAX_ZOOM);
  });
});
