/** Geometry of the round profile picture crop. Nothing here depends on the size of the screen. */

export interface PhotoSize {
  width: number;
  height: number;
}

/** At zoom 1 the photo just covers the circle. x and y say how far it was moved, in circle widths. */
export interface Crop {
  zoom: number;
  x: number;
  y: number;
}

export const CENTERED: Crop = { zoom: 1, x: 0, y: 0 };
export const MAX_ZOOM = 4;
const AVATAR_SIDE = 512;

/** Width and height of the photo at zoom 1, in circle widths. The short side is 1. */
export function coverSize(photo: PhotoSize): PhotoSize {
  const short = Math.min(photo.width, photo.height);
  return { width: photo.width / short, height: photo.height / short };
}

const clamp = (n: number, limit: number) => Math.max(-limit, Math.min(limit, n));

export function moveCrop(photo: PhotoSize, crop: Crop, dx: number, dy: number): Crop {
  const cover = coverSize(photo);
  return {
    zoom: crop.zoom,
    x: clamp(crop.x + dx, (cover.width * crop.zoom - 1) / 2),
    y: clamp(crop.y + dy, (cover.height * crop.zoom - 1) / 2),
  };
}

/** Zooms around a point of the circle, given from its centre, which stays where it is on the photo. */
export function zoomCrop(photo: PhotoSize, crop: Crop, zoom: number, around = { x: 0, y: 0 }): Crop {
  const next = Math.max(1, Math.min(MAX_ZOOM, zoom));
  const ratio = next / crop.zoom;
  const x = around.x - (around.x - crop.x) * ratio;
  const y = around.y - (around.y - crop.y) * ratio;
  return moveCrop(photo, { zoom: next, x, y }, 0, 0);
}

/** The square of the photo that ends up in the picture, in photo pixels. */
export function cropRect(photo: PhotoSize, crop: Crop): { x: number; y: number; size: number } {
  const size = Math.min(photo.width, photo.height) / crop.zoom;
  return {
    x: photo.width / 2 - (crop.x + 0.5) * size,
    y: photo.height / 2 - (crop.y + 0.5) * size,
    size,
  };
}

/**
 * Draws the chosen square as a small JPEG. Only pixels survive the canvas, so the place, time and phone
 * stored inside a photo stay on this phone.
 */
export function drawAvatar(photo: HTMLImageElement, crop: Crop): Promise<Blob> {
  const size = { width: photo.naturalWidth, height: photo.naturalHeight }; // already upright, like the preview
  const square = cropRect(size, crop);
  const scale = AVATAR_SIDE / square.size;
  const canvas = document.createElement('canvas');
  canvas.width = AVATAR_SIDE;
  canvas.height = AVATAR_SIDE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.reject(new Error('No canvas'));
  ctx.fillStyle = '#ffffff'; // behind see-through pictures, as in the preview
  ctx.fillRect(0, 0, AVATAR_SIDE, AVATAR_SIDE);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(photo, -square.x * scale, -square.y * scale, size.width * scale, size.height * scale);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('No picture'))), 'image/jpeg', 0.86);
  });
}
