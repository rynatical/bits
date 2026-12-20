export interface PictureSize {
  width: number;
  height: number;
}

/**
 * How a photo or video sits on a full-screen card:
 * - `full-width`: landscape and square run edge to edge at their natural height, nothing cropped
 * - `full-height`: portrait fills the height, so only its sides may fall outside a narrow phone
 */
export type PictureFit = 'full-width' | 'full-height';

export function pictureFit({ width, height }: PictureSize): PictureFit {
  return width >= height ? 'full-width' : 'full-height';
}

const PORTRAIT_MAX_WIDTH = 720;
/** Landscape is shown across the whole screen, which is up to 1290 real pixels on a phone. */
const LANDSCAPE_MAX_WIDTH = 1280;

/** The size a captured photo or poster frame is saved at. Never enlarges, always keeps the shape. */
export function savedPictureSize({ width, height }: PictureSize): PictureSize {
  const limit = width >= height ? LANDSCAPE_MAX_WIDTH : PORTRAIT_MAX_WIDTH;
  const w = Math.min(limit, width);
  return { width: w, height: Math.max(1, Math.round((height / width) * w)) };
}

/** The size of the tiny placeholder sent along with a photo: 32px wide, same shape. */
export function proxyPictureSize({ width, height }: PictureSize): PictureSize {
  return { width: 32, height: Math.max(1, Math.round((height / (width || 1)) * 32)) };
}
