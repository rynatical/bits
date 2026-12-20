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

/** A phone screen is up to 1290 real pixels wide. */
const PORTRAIT_MAX_WIDTH = 1080;
const LANDSCAPE_MAX_WIDTH = 1280;

/** The size a captured photo or poster frame is saved at. Never enlarges, always keeps the shape. */
export function savedPictureSize({ width, height }: PictureSize): PictureSize {
  const limit = width >= height ? LANDSCAPE_MAX_WIDTH : PORTRAIT_MAX_WIDTH;
  const w = Math.min(limit, width);
  return { width: w, height: Math.max(1, Math.round((height / width) * w)) };
}

/**
 * The camera in bits takes upright 9:16 pictures. This is the largest such part from the middle of what
 * the camera delivers. The sides are even numbers, which video encoders need.
 */
export function verticalCrop({ width, height }: PictureSize): PictureSize & { x: number; y: number } {
  const even = (n: number) => 2 * Math.floor(n / 2);
  const w = even(Math.min(width, (height * 9) / 16));
  const h = even(Math.min(height, (width * 16) / 9));
  return { x: Math.floor((width - w) / 2), y: Math.floor((height - h) / 2), width: w, height: h };
}

/** Whether a camera picture is 9:16 already, give or take a few edge pixels. */
export function isVertical(size: PictureSize): boolean {
  const crop = verticalCrop(size);
  return crop.width >= size.width * 0.99 && crop.height >= size.height * 0.99;
}

/** The size of the tiny placeholder sent along with a photo: 32px wide, same shape. */
export function proxyPictureSize({ width, height }: PictureSize): PictureSize {
  return { width: 32, height: Math.max(1, Math.round((height / (width || 1)) * 32)) };
}
