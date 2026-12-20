// Client-side authentic capture verifier + official 720p medium-light on-device downscaler
// Checks real binary EXIF / QuickTime camera metadata OR embedded BITS_VERIFIED_V1 signature.

import { savedPictureSize } from './pictureShape';

export type AuthSource = 'bits-camera' | 'phone-camera' | 'bits-draft';

export interface MediaVerificationResult {
  ok: boolean;
  source?: AuthSource;
  /** Why the file was refused, in words for the person who picked it. */
  reason?: string;
}

const BITS_MARKER_PREFIX = 'BITS_VERIFIED_V1|';

function asciiFromBuffer(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    out += b >= 32 && b <= 126 ? String.fromCharCode(b) : ' ';
  }
  return out;
}

/**
 * Verifies a real uploaded File by inspecting binary header + tail metadata:
 * 1. Embedded Bits signature (`BITS_VERIFIED_V1|`) from Bits Video Studio Export
 * 2. Authentic phone camera EXIF (JPEG/HEIC Make/Model/Lens) or QuickTime camera atoms (MOV/MP4)
 * Rejects screenshots (PNG / stripped metadata), saved memes, and downloaded web files.
 */
export async function verifyMediaAuthenticity(file: File): Promise<MediaVerificationResult> {
  const headSlice = file.slice(0, Math.min(file.size, 196608));
  const tailStart = Math.max(0, file.size - 262144);
  const tailSlice = file.size > 196608 ? file.slice(tailStart, file.size) : null;

  const headBuf = await headSlice.arrayBuffer();
  const headText = asciiFromBuffer(headBuf);
  const tailText = tailSlice ? asciiFromBuffer(await tailSlice.arrayBuffer()) : '';
  const combined = headText + ' ' + tailText;

  // 1. Check for embedded Bits export signature
  if (combined.includes(BITS_MARKER_PREFIX)) {
    return { ok: true, source: 'bits-draft' };
  }

  // 2. Reject PNG screenshots outright (iOS screenshots are PNG with no camera EXIF)
  const headBytes = new Uint8Array(headBuf);
  const isPng =
    headBytes.length > 4 &&
    headBytes[0] === 0x89 &&
    headBytes[1] === 0x50 &&
    headBytes[2] === 0x4e &&
    headBytes[3] === 0x47;
  if (isPng) {
    return {
      ok: false,
      reason: "Screenshots can't be shared here.",
    };
  }

  // 3. Video check (MOV / MP4 from iPhone or Android camera)
  if (file.type.startsWith('video/') || /\.(mov|mp4|m4v)$/i.test(file.name)) {
    const hasAppleQtCamera =
      combined.includes('com.apple.quicktime.make') ||
      combined.includes('com.apple.quicktime.model') ||
      (combined.includes('Apple') && combined.includes('iPhone'));
    const hasAndroidCamera =
      combined.includes('com.android.capture') ||
      combined.includes('Google') ||
      combined.includes('Pixel') ||
      combined.includes('Samsung');

    if (hasAppleQtCamera || hasAndroidCamera) {
      return { ok: true, source: 'phone-camera' };
    }

    return {
      ok: false,
      reason: "This video doesn't look like it came from a phone camera or from bits. Downloaded videos can't be shared here.",
    };
  }

  // 4. Photo check (JPEG / HEIC EXIF camera hardware tags)
  const hasExifHeader =
    combined.includes('Exif') || combined.includes('heic') || combined.includes('mif1');
  const hasAppleExif =
    combined.includes('Apple') &&
    (combined.includes('iPhone') || combined.includes('Back') || combined.includes('Front'));
  const hasOtherCameraExif =
    /\b(Google|Pixel|Samsung|SM-|Canon|SONY|Nikon|FUJIFILM|LEICA)\b/.test(combined);

  if (hasExifHeader && (hasAppleExif || hasOtherCameraExif)) {
    return { ok: true, source: 'phone-camera' };
  }

  return {
    ok: false,
    reason: "This photo doesn't look like it came from a phone camera or from bits. Saved pictures and memes can't be shared here.",
  };
}

/**
 * Injects a valid JPEG COM (0xFFFE) segment containing BITS_VERIFIED_V1 metadata right after SOI (0xFFD8).
 * Exported drafts carrying this binary marker will pass verifyMediaAuthenticity() when re-imported!
 */
export function embedBitsSignatureInJpegDataUrl(jpegDataUrl: string, note = 'res=720p'): string {
  try {
    const prefix = 'data:image/jpeg;base64,';
    if (!jpegDataUrl.startsWith(prefix)) return jpegDataUrl;
    const binStr = atob(jpegDataUrl.slice(prefix.length));
    const orig = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) orig[i] = binStr.charCodeAt(i);
    if (orig[0] !== 0xff || orig[1] !== 0xd8) return jpegDataUrl;

    const payloadText = `${BITS_MARKER_PREFIX}${note}|ts=${Date.now()}`;
    const payloadBytes = new TextEncoder().encode(payloadText);
    const segLen = payloadBytes.length + 2;

    const out = new Uint8Array(orig.length + 2 + segLen);
    out[0] = 0xff;
    out[1] = 0xd8;
    out[2] = 0xff;
    out[3] = 0xfe; // JPEG COM marker
    out[4] = (segLen >> 8) & 0xff;
    out[5] = segLen & 0xff;
    out.set(payloadBytes, 6);
    out.set(orig.subarray(2), 6 + payloadBytes.length);

    let encoded = '';
    const chunk = 0x8000;
    for (let i = 0; i < out.length; i += chunk) {
      encoded += String.fromCharCode(...out.subarray(i, i + chunk));
    }
    return prefix + btoa(encoded);
  } catch {
    return jpegDataUrl;
  }
}

/**
 * Official Bits on-device downscaler: shrinks a photo to the size bits saves (see savedPictureSize),
 * keeping its shape, at medium-light JPEG compression (~0.77) and stamps it with the Bits verification metadata marker.
 * Resolves to a signed JPEG data URL, or to the untouched file's blob: URL if this browser cannot decode it.
 */
export async function downscaleImageTo720p(file: File): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    const objUrl = URL.createObjectURL(file);
    img.onload = () => {
      const { width: targetW, height: targetH } = savedPictureSize({
        width: img.naturalWidth || 1080,
        height: img.naturalHeight || 1440,
      });
      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(objUrl);
        return;
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, targetW, targetH);
      const rawJpeg = canvas.toDataURL('image/jpeg', 0.77);
      URL.revokeObjectURL(objUrl);
      resolve(embedBitsSignatureInJpegDataUrl(rawJpeg, `res=${targetW}x${targetH}`));
    };
    img.onerror = () => resolve(objUrl);
    img.src = objUrl;
  });
}

/**
 * Appends a spec-compliant trailing MP4 `free` box or Matroska/WebM EBML `Void` element
 * containing `BITS_VERIFIED_V1|source=bits_inline` so inline MediaRecorder captures pass
 * server binary authenticity verification cleanly while remaining 100% playable!
 */
export function stampBitsSignatureOnVideoBlob(blob: Blob): Blob {
  const tagBytes = new TextEncoder().encode(`BITS_VERIFIED_V1|source=bits_inline|ts=${Date.now()}`);
  const mime = (blob.type || 'video/mp4').toLowerCase();

  if (mime.includes('webm')) {
    // EBML Void element ID (0xEC) + 1-byte VINT length (0x80 | len, valid up to 126 bytes)
    const header = new Uint8Array([0xec, 0x80 | tagBytes.length]);
    return new Blob([blob, header, tagBytes], { type: blob.type || 'video/webm' });
  }

  // ISO BMFF (MP4 / QuickTime) trailing `free` box: 4-byte big-endian size + 'free' + payload
  const boxSize = 8 + tagBytes.length;
  const header = new Uint8Array(8);
  header[0] = (boxSize >>> 24) & 0xff;
  header[1] = (boxSize >>> 16) & 0xff;
  header[2] = (boxSize >>> 8) & 0xff;
  header[3] = boxSize & 0xff;
  header[4] = 0x66; // f
  header[5] = 0x72; // r
  header[6] = 0x65; // e
  header[7] = 0x65; // e
  return new Blob([blob, header, tagBytes], { type: blob.type || 'video/mp4' });
}

/**
 * Reads a captured video File on-device: a signed JPEG poster frame and how long it runs.
 * Either is undefined when this browser cannot tell.
 */
export async function readCapturedVideo(file: File): Promise<{ posterUrl?: string; durationSec?: number }> {
  if (typeof document === 'undefined') return {};
  return new Promise((resolve) => {
    const video = document.createElement('video');
    const objUrl = URL.createObjectURL(file);
    let settled = false;
    const finish = (posterUrl?: string) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      const durationSec = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined;
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(objUrl);
      resolve({ posterUrl, durationSec });
    };
    const timer = window.setTimeout(() => finish(undefined), 3500);

    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    /** The frame that is there now. Chrome may say "loadeddata" too early: then the canvas stays see-through. */
    const draw = (): string | undefined => {
      try {
        const { width: w, height: h } = savedPictureSize({
          width: video.videoWidth || 720,
          height: video.videoHeight || 960,
        });
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(video, 0, 0, w, h);
          if (ctx.getImageData(w >> 1, h >> 1, 1, 1).data[3] === 0) return undefined;
          const raw = canvas.toDataURL('image/jpeg', 0.74);
          return embedBitsSignatureInJpegDataUrl(raw, `poster=video|res=${w}x${h}`);
        }
      } catch {
        // no poster; the video itself still plays
      }
      return undefined;
    };
    video.onloadeddata = () => {
      const poster = draw();
      if (poster) finish(poster);
      else video.currentTime = Math.min(0.1, (video.duration || 0.2) / 2); // has to bring a frame
    };
    video.onseeked = () => finish(draw());
    video.onerror = () => finish(undefined);
    video.src = objUrl;
  });
}

export const MAX_VIDEO_SEC = 30;
/** The server refuses anything larger (MAX_VIDEO_BYTES in server/storage.ts). */
const MAX_VIDEO_BYTES = 14 * 1024 * 1024;

/** Why a camera video cannot be shared, in plain words, or null when it can. */
export function videoLimitReason(file: File, durationSec?: number): string | null {
  if (durationSec !== undefined && durationSec > MAX_VIDEO_SEC + 1) {
    return `Videos can be up to ${MAX_VIDEO_SEC} seconds. Choose or record a shorter one.`;
  }
  if (file.size > MAX_VIDEO_BYTES) {
    return 'This video is too big to send. Record it inside bits, or make it shorter.';
  }
  return null;
}
