// Client-side authentic capture verifier + official 720p medium-light on-device downscaler
// Checks real binary EXIF / QuickTime camera metadata OR embedded BITS_VERIFIED_V1 signature.

import { Box, isPhoneCamera, isScreenRecording } from './phoneLabel';
import { savedPictureSize } from './pictureShape';

export type AuthSource = 'bits-camera' | 'phone-camera' | 'bits-draft';

export interface MediaVerificationResult {
  ok: boolean;
  source?: AuthSource;
  /** Why the file was refused, in words for the person who picked it. */
  reason?: string;
}

const BITS_MARKER_PREFIX = 'BITS_VERIFIED_V1|';

export const MAX_VIDEO_SEC = 30;
/** The server refuses anything larger (MAX_VIDEO_BYTES in server/storage.ts). */
export const MAX_VIDEO_BYTES = 14 * 1024 * 1024;
/**
 * What may be chosen to cut down to 30 seconds. A phone plays such a file from its storage without
 * loading it, so this is about waiting: five minutes of ordinary phone video, or over a minute of the
 * largest kind (4K at 60 pictures a second).
 */
const MAX_CHOSEN_SEC = 5 * 60;
const MAX_CHOSEN_BYTES = 500 * 1024 * 1024;

/** The same kinds of video the server takes. */
const VIDEO_TYPES = new Set(['video/mp4', 'video/quicktime', 'video/webm']);

function asciiFromBuffer(buf: ArrayBuffer | Uint8Array): string {
  const bytes = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    out += b >= 32 && b <= 126 ? String.fromCharCode(b) : ' ';
  }
  return out;
}

const nameAt = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));

const isVideoContainer = (head: Uint8Array) =>
  nameAt(head, 4) === 'ftyp' || (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3);

const isPhotoContainer = (head: Uint8Array) =>
  (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) ||
  (nameAt(head, 0) === 'RIFF' && nameAt(head, 8) === 'WEBP') ||
  nameAt(head, 4) === 'ftyp';

/** Walks the boxes of an MP4 or MOV file, reading only their headers. Stops at anything damaged. */
async function boxesIn(file: Blob, from: number, to: number): Promise<{ name: string; start: number; end: number }[]> {
  const boxes = [];
  for (let at = from; at + 8 <= to && boxes.length < 200; ) {
    const header = new Uint8Array(await file.slice(at, at + 16).arrayBuffer());
    if (header.length < 8) break;
    const view = new DataView(header.buffer);
    let size = view.getUint32(0);
    let start = at + 8;
    if (size === 1 && header.length === 16) {
      size = Number(view.getBigUint64(8));
      start = at + 16;
    } else if (size === 0) {
      size = to - at;
    }
    if (at + size < start || at + size > to) break;
    boxes.push({ name: nameAt(header, 4), start, end: at + size });
    at += size;
  }
  return boxes;
}

/**
 * The descriptive part of a video's index. The camera's mark stands there, but the tables of every
 * frame can push it far from both ends of the file.
 */
async function describingParts(file: Blob): Promise<Box[]> {
  const index = (await boxesIn(file, 0, file.size)).find((b) => b.name === 'moov');
  if (!index) return [];
  const parts = (await boxesIn(file, index.start, index.end)).filter((part) => part.name !== 'trak');
  return Promise.all(
    parts.map(async ({ name, start, end }) => ({
      name,
      content: new Uint8Array(await file.slice(start, Math.min(end, start + 65536)).arrayBuffer()),
    }))
  );
}

/**
 * Verifies a real uploaded File by inspecting binary header + tail metadata:
 * 1. Embedded Bits signature (`BITS_VERIFIED_V1|`) from Bits Video Studio Export
 * 2. Authentic phone camera EXIF (JPEG/HEIC Make/Model/Lens) or QuickTime camera atoms (MOV/MP4)
 * Rejects screenshots (PNG / stripped metadata), saved memes, and downloaded web files.
 * The studio signs what it makes from a file, so a file must pass here only when the server
 * (verifyUploadedBufferAuthenticity) would take it.
 */
export async function verifyMediaAuthenticity(file: File): Promise<MediaVerificationResult> {
  const headSlice = file.slice(0, Math.min(file.size, 196608));
  const tailStart = Math.max(0, file.size - 262144);
  const tailSlice = file.size > 196608 ? file.slice(tailStart, file.size) : null;

  const headBuf = await headSlice.arrayBuffer();
  const headText = asciiFromBuffer(headBuf);
  const tailText = tailSlice ? asciiFromBuffer(await tailSlice.arrayBuffer()) : '';
  let combined = headText + ' ' + tailText;
  const isVideo = file.type.startsWith('video/') || /\.(mov|mp4|m4v)$/i.test(file.name);
  const index = isVideo ? await describingParts(file) : [];
  // Only for files the server never sees as they are: for the others both look at the same bytes.
  if (file.size > MAX_VIDEO_BYTES) for (const { content } of index) combined += ' ' + asciiFromBuffer(content);

  // 1. Reject PNG screenshots outright (iOS screenshots are PNG with no camera EXIF)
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

  const isKnownKind = isVideo
    ? VIDEO_TYPES.has(file.type.toLowerCase()) && isVideoContainer(headBytes)
    : isPhotoContainer(headBytes);
  if (!isKnownKind) {
    return {
      ok: false,
      reason: `This kind of file can't be shared. Choose a ${isVideo ? 'video' : 'photo'} from a phone camera or from bits.`,
    };
  }

  // 2. Check for embedded Bits export signature
  if (combined.includes(BITS_MARKER_PREFIX)) {
    return { ok: true, source: 'bits-draft' };
  }

  // 3. Video check (MOV / MP4 from iPhone or Android camera)
  if (isVideo) {
    const hasAppleQtCamera =
      combined.includes('com.apple.quicktime.make') ||
      combined.includes('com.apple.quicktime.model') ||
      (combined.includes('Apple') && combined.includes('iPhone'));
    const hasAndroidCamera = combined.includes('com.android.capture');

    if (hasAppleQtCamera || hasAndroidCamera || (isPhoneCamera(index) && !isScreenRecording(combined))) {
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
 * Either is undefined when this browser cannot tell; `unreadable` when it cannot play the picture at all.
 */
export async function readCapturedVideo(
  file: File
): Promise<{ posterUrl?: string; durationSec?: number; unreadable?: boolean }> {
  if (typeof document === 'undefined') return {};
  return new Promise((resolve) => {
    const video = document.createElement('video');
    const objUrl = URL.createObjectURL(file);
    let settled = false;
    const finish = (posterUrl?: string) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      const unreadable = video.videoWidth === 0 || undefined;
      const durationSec = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined;
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(objUrl);
      resolve({ posterUrl, durationSec, unreadable });
    };
    let timer = 0;
    const waitFor = (ms: number, orElse = () => finish(undefined)) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(orElse, ms);
    };
    // The cover is worth only a short wait. A large file that is still opening gets a little longer.
    waitFor(3500, () => (video.videoWidth > 0 ? finish(undefined) : waitFor(6500)));

    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.onloadedmetadata = () => {
      if (video.videoWidth === 0) finish(undefined); // only its sound can be played here
      else waitFor(3500);
    };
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

const tooLong = (durationSec: number | undefined, limit: number) => durationSec !== undefined && durationSec > limit;

/** Why a video cannot even be opened to choose a part of it, in plain words, or null when it can. */
export function chosenVideoProblem(file: Blob, durationSec?: number): string | null {
  if (tooLong(durationSec, MAX_CHOSEN_SEC + 1)) return 'Videos can be up to 5 minutes long here. Choose a shorter one.';
  if (file.size > MAX_CHOSEN_BYTES) return 'This video is too big for bits to open. Shorten it in your photos app first.';
  return null;
}

/** Why a camera video cannot be shared as it is, in plain words, or null when it can. */
export function videoLimitReason(file: Blob, durationSec?: number): string | null {
  if (tooLong(durationSec, MAX_VIDEO_SEC + 1)) {
    return `Videos can be up to ${MAX_VIDEO_SEC} seconds. Choose or record a shorter one.`;
  }
  if (file.size > MAX_VIDEO_BYTES) {
    return 'This video is too big to send. Record it inside bits, or make it shorter.';
  }
  return null;
}

/**
 * What a chosen video still needs before it can be posted: the person picks 30 seconds of it, or bits
 * makes it smaller by itself. A small one may run a moment over, as recordings do; making one smaller
 * would cut that moment off, so then the person picks.
 */
export function stillNeeds(file: Blob, durationSec?: number): 'choose' | 'smaller' | undefined {
  const large = file.size > MAX_VIDEO_BYTES;
  if (tooLong(durationSec, MAX_VIDEO_SEC + (large ? 0.1 : 1))) return 'choose';
  return large ? 'smaller' : undefined;
}
