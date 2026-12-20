import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Request, Response } from 'express';
import { boxesOf, isPhoneCamera, isScreenRecording } from '../src/utils/phoneLabel.ts';
import { decryptAtRest, encryptAtRest, HybridKeyPair } from './crypto/pqc.ts';

export const MAX_PHOTO_BYTES = 4 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 14 * 1024 * 1024;
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
export const MAX_CONCURRENT_UPLOADS = 4;
const MAX_MEM_CACHE_BYTES = 32 * 1024 * 1024;

const ALLOWED_MIMES: Record<'photo' | 'video' | 'audio', Set<string>> = {
  photo: new Set(['image/jpeg', 'image/jpg', 'image/webp', 'image/heic']),
  video: new Set(['video/mp4', 'video/quicktime', 'video/webm']),
  audio: new Set(['audio/mp4', 'audio/m4a', 'audio/webm', 'audio/mpeg']),
};

export interface ServerAuthenticityResult {
  ok: boolean;
  source?: 'bits-camera' | 'phone-camera' | 'bits-draft';
  reason?: string;
}

function asciiPreview(buf: Buffer): string {
  let out = '';
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    out += b >= 32 && b <= 126 ? String.fromCharCode(b) : ' ';
  }
  return out;
}

/**
 * Validates binary magic bytes so attacker-supplied HTML/SVG/JS can NEVER masquerade as media (fixes C1!).
 */
function matchesMagicBytes(buf: Buffer, mimeType: string): boolean {
  if (buf.length < 4) return false;
  const m = mimeType.toLowerCase();
  if (m === 'image/jpeg' || m === 'image/jpg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (m === 'image/webp') {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  if (m === 'image/heic' || m === 'video/mp4' || m === 'video/quicktime' || m === 'audio/mp4' || m === 'audio/m4a') {
    return buf.length >= 8 && buf.subarray(4, 8).toString('ascii') === 'ftyp';
  }
  if (m === 'video/webm' || m === 'audio/webm') {
    return buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
  }
  if (m === 'audio/mpeg') {
    return (
      (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) || // ID3
      (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) // MPEG frame sync
    );
  }
  return false;
}

export function verifyUploadedBufferAuthenticity(
  buf: Buffer,
  mimeType: string,
  kind: 'photo' | 'video' | 'audio'
): ServerAuthenticityResult {
  const normalizedMime = mimeType.toLowerCase().trim();
  if (!ALLOWED_MIMES[kind].has(normalizedMime)) {
    return {
      ok: false,
      reason:
        kind === 'audio'
          ? 'This recording is in a format bits cannot play.'
          : `This kind of file can't be shared. Use a ${kind} from a phone camera or from bits.`,
    };
  }

  // Reject PNG bytes outright even if mislabeled
  if (buf.length > 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return {
      ok: false,
      reason: "Screenshots can't be shared. Take the photo with your camera.",
    };
  }

  if (!matchesMagicBytes(buf, normalizedMime)) {
    return {
      ok: false,
      reason: `This file is damaged or isn't really ${kind === 'audio' ? 'a recording' : `a ${kind}`}.`,
    };
  }

  if (kind === 'audio') {
    return { ok: true, source: 'bits-camera' };
  }

  const head = buf.subarray(0, Math.min(buf.length, 196608));
  const tail = buf.length > 196608 ? buf.subarray(Math.max(0, buf.length - 262144)) : Buffer.alloc(0);
  const text = `${asciiPreview(head)} ${asciiPreview(tail)}`;

  if (text.includes('BITS_VERIFIED_V1|')) {
    return { ok: true, source: 'bits-draft' };
  }

  if (kind === 'video') {
    const hasCameraAtom =
      text.includes('com.apple.quicktime.make') ||
      text.includes('com.apple.quicktime.model') ||
      (text.includes('Apple') && text.includes('iPhone')) ||
      text.includes('com.android.capture') ||
      (isPhoneCamera(boxesOf(boxesOf(buf).find((box) => box.name === 'moov')?.content ?? Buffer.alloc(0))) &&
        !isScreenRecording(text));
    if (hasCameraAtom) return { ok: true, source: 'phone-camera' };
    return {
      ok: false,
      reason: "This video doesn't look like it came from a phone camera or from bits, so it can't be shared.",
    };
  }

  const hasExif = text.includes('Exif') || text.includes('heic') || text.includes('mif1');
  const hasMake =
    (text.includes('Apple') &&
      (text.includes('iPhone') || text.includes('Back') || text.includes('Front'))) ||
    /\b(Google|Pixel|Samsung|SM-|Canon|SONY|Nikon|FUJIFILM|LEICA)\b/.test(text);

  if (hasExif && hasMake) {
    return { ok: true, source: 'phone-camera' };
  }

  return {
    ok: false,
    reason: "This photo doesn't look like it came from a phone camera or from bits, so it can't be shared.",
  };
}

interface CacheEntry {
  buffer: Buffer;
  etag: string;
}

/**
 * Hardened Async Media Storage Manager:
 * - Unpredictable random 128-bit media keys (no cross-user hash-existence oracle!)
 * - Optional hybrid ML-KEM-768 + X25519 at-rest encryption (BITS_AT_REST_PQC=1)
 * - Strictly extension-derived MIME types + nosniff + sandbox CSP (zero stored XSS!)
 * - Async disk I/O + incremental quota tracking + 32 MB LRU hot buffer cache
 * - Full RFC 9110 Range (including suffix ranges) + FD cleanup on client abort
 */
export class MediaStorageManager {
  readonly mediaDir: string;
  private activeUploads = 0;
  private maxStorageBytes: number;
  private diskUsageBytes = 0;
  private memCache = new Map<string, CacheEntry>();
  private memBytes = 0;
  private pqcAtRestKeyPair?: HybridKeyPair;

  constructor(
    dataDir: string,
    opts?: { maxStorageBytes?: number; pqcAtRestKeyPair?: HybridKeyPair }
  ) {
    this.mediaDir = path.join(dataDir, 'media');
    this.maxStorageBytes = opts?.maxStorageBytes ?? 50 * 1024 * 1024 * 1024;
    this.pqcAtRestKeyPair = opts?.pqcAtRestKeyPair;
    fs.mkdirSync(this.mediaDir, { recursive: true });
    this.diskUsageBytes = this.scanInitialDiskUsage();
  }

  private scanInitialDiskUsage(): number {
    try {
      let total = 0;
      for (const name of fs.readdirSync(this.mediaDir)) {
        const st = fs.statSync(path.join(this.mediaDir, name));
        if (st.isFile()) total += st.size;
      }
      return total;
    } catch {
      return 0;
    }
  }

  getActiveUploadCount(): number {
    return this.activeUploads;
  }

  getCacheStats() {
    return {
      cachedItems: this.memCache.size,
      cachedBytes: this.memBytes,
      maxCacheBytes: MAX_MEM_CACHE_BYTES,
      diskUsageBytes: this.diskUsageBytes,
      activeUploads: this.activeUploads,
      pqcAtRest: Boolean(this.pqcAtRestKeyPair),
    };
  }

  private extForMime(mimeType: string): string {
    switch (mimeType.toLowerCase()) {
      case 'image/jpeg':
      case 'image/jpg':
        return 'jpg';
      case 'image/webp':
        return 'webp';
      case 'image/heic':
        return 'heic';
      case 'video/mp4':
        return 'mp4';
      case 'video/quicktime':
        return 'mov';
      case 'video/webm':
        return 'webm';
      case 'audio/mp4':
      case 'audio/m4a':
        return 'm4a';
      case 'audio/webm':
        return 'weba';
      case 'audio/mpeg':
        return 'mp3';
      default:
        return 'bin';
    }
  }

  private mimeForExt(ext: string): string {
    switch (ext.toLowerCase()) {
      case '.jpg':
      case '.jpeg':
        return 'image/jpeg';
      case '.webp':
        return 'image/webp';
      case '.heic':
        return 'image/heic';
      case '.mp4':
        return 'video/mp4';
      case '.mov':
        return 'video/quicktime';
      case '.webm':
        return 'video/webm';
      case '.m4a':
        return 'audio/mp4';
      case '.weba':
        return 'audio/webm';
      case '.mp3':
        return 'audio/mpeg';
      default:
        return 'application/octet-stream';
    }
  }

  private putInCache(key: string, entry: CacheEntry) {
    if (entry.buffer.byteLength > MAX_MEM_CACHE_BYTES / 4) return;
    if (this.memCache.has(key)) {
      this.memBytes -= this.memCache.get(key)!.buffer.byteLength;
      this.memCache.delete(key);
    }
    while (this.memBytes + entry.buffer.byteLength > MAX_MEM_CACHE_BYTES && this.memCache.size > 0) {
      const oldestKey = this.memCache.keys().next().value;
      if (!oldestKey) break;
      const old = this.memCache.get(oldestKey)!;
      this.memBytes -= old.buffer.byteLength;
      this.memCache.delete(oldestKey);
    }
    this.memCache.set(key, entry);
    this.memBytes += entry.buffer.byteLength;
  }

  private getFromCache(key: string): CacheEntry | undefined {
    const found = this.memCache.get(key);
    if (!found) return undefined;
    this.memCache.delete(key);
    this.memCache.set(key, found);
    return found;
  }

  async saveVerifiedMedia(
    buf: Buffer,
    mimeType: string,
    kind: 'photo' | 'video' | 'audio'
  ): Promise<{ mediaKey: string; sizeBytes: number; etag: string; mimeType: string }> {
    const limit =
      kind === 'photo' ? MAX_PHOTO_BYTES : kind === 'video' ? MAX_VIDEO_BYTES : MAX_AUDIO_BYTES;
    if (buf.byteLength === 0 || buf.byteLength > limit) {
      const message =
        kind === 'photo' ? 'This photo is too large to share.' : `This ${kind} is too long to share. Try a shorter one.`;
      throw Object.assign(new Error(message), { statusCode: 413 });
    }

    if (this.activeUploads >= MAX_CONCURRENT_UPLOADS) {
      throw Object.assign(new Error('bits is busy right now. Try again in a moment.'), {
        statusCode: 503,
      });
    }

    this.activeUploads++;
    try {
      const ext = this.extForMime(mimeType);
      const safeMime = this.mimeForExt(`.${ext}`);
      // Unpredictable 128-bit random media key (eliminates cross-user SHA-256 existence oracle!)
      const mediaKey = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
      const diskPath = path.join(this.mediaDir, mediaKey);

      const toWrite = this.pqcAtRestKeyPair
        ? Buffer.from(JSON.stringify(encryptAtRest(this.pqcAtRestKeyPair, buf, `media:${mediaKey}`)), 'utf8')
        : buf;

      if (this.diskUsageBytes + toWrite.byteLength > this.maxStorageBytes) {
        throw Object.assign(new Error('bits has run out of storage space.'), { statusCode: 507 });
      }

      const tmpPath = `${diskPath}.tmp.${crypto.randomBytes(4).toString('hex')}`;
      try {
        await fsp.writeFile(tmpPath, toWrite);
        await fsp.rename(tmpPath, diskPath);
        this.diskUsageBytes += toWrite.byteLength;
      } catch (err) {
        await fsp.unlink(tmpPath).catch(() => {});
        throw err;
      }

      const etag = `"${mediaKey.slice(0, 20)}"`;
      this.putInCache(mediaKey, { buffer: buf, etag });
      return { mediaKey, sizeBytes: buf.byteLength, etag, mimeType: safeMime };
    } finally {
      this.activeUploads = Math.max(0, this.activeUploads - 1);
    }
  }

  /** Fails when the file is there and cannot be removed. */
  async deleteMedia(mediaKey: string) {
    if (!/^[a-f0-9]{32}\.[a-z0-9]{2,5}$/.test(mediaKey)) return;
    if (this.memCache.has(mediaKey)) {
      this.memBytes -= this.memCache.get(mediaKey)!.buffer.byteLength;
      this.memCache.delete(mediaKey);
    }
    const diskPath = path.join(this.mediaDir, mediaKey);
    try {
      const st = await fsp.stat(diskPath);
      await fsp.unlink(diskPath);
      this.diskUsageBytes = Math.max(0, this.diskUsageBytes - st.size);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; // already gone is fine
    }
  }

  /** The whole file as it was uploaded, decrypted when files are stored encrypted. */
  async readMedia(mediaKey: string): Promise<{ buffer: Buffer; mimeType: string }> {
    if (!/^[a-f0-9]{32}\.[a-z0-9]{2,5}$/.test(mediaKey)) throw new Error('Invalid media key');
    const stored = await fsp.readFile(path.join(this.mediaDir, mediaKey));
    const buffer = this.pqcAtRestKeyPair
      ? Buffer.from(decryptAtRest(this.pqcAtRestKeyPair, JSON.parse(stored.toString('utf8')), `media:${mediaKey}`))
      : stored;
    return { buffer, mimeType: this.mimeForExt(path.extname(mediaKey)) };
  }

  async serveMedia(
    mediaKey: string,
    req: Request,
    res: Response,
    cacheControl = 'private, max-age=31536000, immutable'
  ) {
    if (!/^[a-f0-9]{32}\.[a-z0-9]{2,5}$/.test(mediaKey)) {
      res.status(400).json({ error: 'Invalid media key' });
      return;
    }

    const diskPath = path.join(this.mediaDir, mediaKey);
    let cached = this.getFromCache(mediaKey);
    // ALWAYS derive Content-Type from validated extension, never client headers!
    const mimeType = this.mimeForExt(path.extname(mediaKey));
    const etag = cached?.etag ?? `"${mediaKey.slice(0, 20)}"`;

    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }

    if (!cached) {
      try {
        await fsp.access(diskPath);
      } catch {
        res.status(404).json({ error: 'Media not found' });
        return;
      }
      if (this.pqcAtRestKeyPair) {
        const envJson = JSON.parse(await fsp.readFile(diskPath, 'utf8'));
        const plain = Buffer.from(decryptAtRest(this.pqcAtRestKeyPair, envJson, `media:${mediaKey}`));
        cached = { buffer: plain, etag };
        this.putInCache(mediaKey, cached);
      }
    }

    const totalSize = cached ? cached.buffer.byteLength : (await fsp.stat(diskPath)).size;
    res.setHeader('Content-Type', mimeType);
    res.setHeader('ETag', etag);
    res.setHeader('Accept-Ranges', 'bytes');
    // Private cache only + hard nosniff/sandbox against any browser content sniffing!
    res.setHeader('Cache-Control', cacheControl);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");

    const rangeHeader = req.headers.range;
    if (rangeHeader && rangeHeader.startsWith('bytes=')) {
      const spec = rangeHeader.replace(/^bytes=/, '').split(',')[0].trim();
      const [startStr, endStr] = spec.split('-');
      let start = 0;
      let end = totalSize - 1;

      if (startStr === '' && endStr !== '') {
        // RFC 9110 suffix-byte-range-spec (e.g. bytes=-500)
        const suffixLen = Number.parseInt(endStr, 10);
        if (Number.isNaN(suffixLen) || suffixLen <= 0) {
          res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
          return;
        }
        start = Math.max(0, totalSize - suffixLen);
        end = totalSize - 1;
      } else {
        start = Number.parseInt(startStr, 10);
        end = endStr ? Math.min(totalSize - 1, Number.parseInt(endStr, 10)) : totalSize - 1;
      }

      if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start > end || start >= totalSize) {
        res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
        return;
      }

      const chunkLen = end - start + 1;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
      res.setHeader('Content-Length', String(chunkLen));

      if (cached) {
        res.end(cached.buffer.subarray(start, end + 1));
      } else {
        const stream = fs.createReadStream(diskPath, { start, end });
        res.on('close', () => stream.destroy());
        stream.on('error', () => {
          if (!res.headersSent) res.status(500).end();
          else res.destroy();
        });
        stream.pipe(res);
      }
      return;
    }

    res.setHeader('Content-Length', String(totalSize));
    if (cached) {
      res.end(cached.buffer);
    } else if (totalSize <= MAX_MEM_CACHE_BYTES / 4) {
      const buf = await fsp.readFile(diskPath);
      this.putInCache(mediaKey, { buffer: buf, etag });
      res.end(buf);
    } else {
      const stream = fs.createReadStream(diskPath);
      res.on('close', () => stream.destroy());
      stream.on('error', () => {
        if (!res.headersSent) res.status(500).end();
        else res.destroy();
      });
      stream.pipe(res);
    }
  }
}
