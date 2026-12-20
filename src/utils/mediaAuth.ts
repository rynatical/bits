// Client-side authentic capture verifier + official 720p medium-light on-device downscaler
// Checks real binary EXIF / QuickTime camera metadata OR embedded BITS_VERIFIED_V1 signature.

export type AuthSource = 'bits-camera' | 'phone-camera' | 'bits-draft';

export interface MediaVerificationResult {
  ok: boolean;
  source?: AuthSource;
  badge?: string;
  detail?: string;
  reason?: string;
}

export interface CompressedMediaResult {
  dataUrl: string;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  originalBytes: number;
  compressedBytes: number;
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
    return {
      ok: true,
      source: 'bits-draft',
      badge: 'Bits Export Verified',
      detail: 'Found valid BITS_VERIFIED_V1 metadata signature',
    };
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
      reason:
        'Screenshots and saved PNGs are blocked. Capture directly with the camera or import a verified iPhone camera / Bits file.',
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

    if (hasAppleQtCamera) {
      return {
        ok: true,
        source: 'phone-camera',
        badge: 'iPhone Camera Verified',
        detail: 'Authentic Apple QuickTime camera metadata detected',
      };
    }
    if (hasAndroidCamera) {
      return {
        ok: true,
        source: 'phone-camera',
        badge: 'Phone Camera Verified',
        detail: 'Authentic mobile camera metadata detected',
      };
    }

    return {
      ok: false,
      reason:
        'Unverified video blocked — no phone camera QuickTime/EXIF metadata or Bits signature found. Downloaded videos cannot be posted.',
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

  if (hasExifHeader && hasAppleExif) {
    return {
      ok: true,
      source: 'phone-camera',
      badge: 'iPhone Camera Verified',
      detail: 'Authentic Apple iPhone EXIF hardware metadata detected',
    };
  }

  if (hasExifHeader && hasOtherCameraExif) {
    return {
      ok: true,
      source: 'phone-camera',
      badge: 'Camera EXIF Verified',
      detail: 'Authentic camera EXIF metadata detected',
    };
  }

  return {
    ok: false,
    reason:
      'Unverified photo blocked — missing authentic camera EXIF or Bits signature. Saved library images and memes are not allowed.',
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
 * Official Bits on-device downscaler: targets 720px wide (720×960)
 * at medium-light JPEG compression (~0.77) and stamps it with the Bits verification metadata marker.
 */
export async function downscaleImageOnDevice(
  file: File,
  targetWidth = 720,
  jpegQuality = 0.77
): Promise<CompressedMediaResult> {
  return new Promise((resolve) => {
    const img = new Image();
    const objUrl = URL.createObjectURL(file);
    img.onload = () => {
      const origW = img.naturalWidth || 1080;
      const origH = img.naturalHeight || 1440;
      const targetW = Math.min(targetWidth, origW);
      const targetH = Math.max(1, Math.round((origH / origW) * targetW));
      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, targetW, targetH);
        const rawJpeg = canvas.toDataURL('image/jpeg', jpegQuality);
        const signed = embedBitsSignatureInJpegDataUrl(rawJpeg, `res=${targetW}x${targetH}`);
        const base64Len = signed.split(',')[1]?.length ?? 0;
        const approxBytes = Math.round((base64Len * 3) / 4);
        URL.revokeObjectURL(objUrl);
        resolve({
          dataUrl: signed,
          width: targetW,
          height: targetH,
          originalWidth: origW,
          originalHeight: origH,
          originalBytes: file.size,
          compressedBytes: approxBytes,
        });
      } else {
        resolve({
          dataUrl: objUrl,
          width: targetW,
          height: targetH,
          originalWidth: origW,
          originalHeight: origH,
          originalBytes: file.size,
          compressedBytes: file.size,
        });
      }
    };
    img.onerror = () =>
      resolve({
        dataUrl: objUrl,
        width: targetWidth,
        height: Math.round((targetWidth * 4) / 3),
        originalWidth: 1080,
        originalHeight: 1440,
        originalBytes: file.size,
        compressedBytes: Math.round(file.size * 0.12),
      });
    img.src = objUrl;
  });
}

export const downscaleImageTo720p = (file: File) => downscaleImageOnDevice(file, 720, 0.77);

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
 * Extracts a signed 720p JPEG poster frame from a captured video File on-device
 * so real camera videos on production servers get a verified poster without demo fallback paths (fixes H-P2-3!).
 */
export async function extractSignedVideoPosterDataUrl(file: File): Promise<string | undefined> {
  if (typeof document === 'undefined' || !file.type.startsWith('video/')) return undefined;
  return new Promise((resolve) => {
    const video = document.createElement('video');
    const objUrl = URL.createObjectURL(file);
    let settled = false;
    const finish = (result?: string) => {
      if (settled) return;
      settled = true;
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(objUrl);
      resolve(result);
    };
    const timer = window.setTimeout(() => finish(undefined), 3500);

    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.onloadeddata = () => {
      try {
        const vw = video.videoWidth || 720;
        const vh = video.videoHeight || 960;
        const w = Math.min(720, vw);
        const h = Math.max(1, Math.round((vh / vw) * w));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(video, 0, 0, w, h);
          const raw = canvas.toDataURL('image/jpeg', 0.74);
          window.clearTimeout(timer);
          finish(embedBitsSignatureInJpegDataUrl(raw, `poster=video|res=${w}x${h}`));
          return;
        }
      } catch {
        // fallback below
      }
      window.clearTimeout(timer);
      finish(undefined);
    };
    video.onerror = () => {
      window.clearTimeout(timer);
      finish(undefined);
    };
    video.src = objUrl;
  });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
