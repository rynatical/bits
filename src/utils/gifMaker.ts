// Clips a short silent looping MP4 ("GIF") from a friend's or your own video post.
// Uses fast offline WebCodecs via mediabunny when available, with a seamless real-time
// <video> + <canvas> + MediaRecorder fallback for older browsers.
import { bitsApi } from '../api/client';
import { isAbortError } from '../studio/fastExport';
import { bareType, pickType } from '../studio/recording';
import { CommentGif } from '../types';
import { embedBitsSignatureInJpegDataUrl, stampBitsSignatureOnVideoBlob } from './mediaAuth';
import { uploadLocalMediaIfNeeded } from './uploadMedia';

export const MIN_GIF_SEC = 0.5;
export const MAX_GIF_SEC = 4.0;
export const DEFAULT_GIF_SEC = 2.5;
export const GIF_MAX_SIDE = 360;
export const GIF_FPS = 15;
export const GIF_BITRATE = 550_000;

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
const toTenths = (n: number) => Math.round(n * 10) / 10;

export interface GifRange {
  start: number;
  end: number;
}

export interface RenderedGif {
  videoBlob: Blob;
  posterDataUrl: string;
  width: number;
  height: number;
  durationSec: number;
}

export interface RenderGifOptions {
  videoBlob: Blob;
  startSec: number;
  endSec: number;
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
  /** Optional loader override for unit tests. */
  loadMediabunny?: () => Promise<typeof import('mediabunny')>;
}

/** Scales video dimensions to a compact reaction-GIF size with even sides for H.264 encoders. */
export function gifDimensions(width: number, height: number): { width: number; height: number } {
  const safeW = Number.isFinite(width) && width > 0 ? width : 320;
  const safeH = Number.isFinite(height) && height > 0 ? height : 240;
  const scale = Math.min(1, GIF_MAX_SIDE / Math.max(safeW, safeH));
  return {
    width: even(safeW * scale),
    height: even(safeH * scale),
  };
}

/** Clamps a GIF trim range to [0, durationSec] with length within [MIN_GIF_SEC, MAX_GIF_SEC]. */
export function clampGifRange(
  start: number,
  end: number,
  durationSec: number,
  mode: 'start' | 'end' | 'move' = 'end'
): GifRange {
  const total = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : DEFAULT_GIF_SEC;
  const minLen = Math.min(MIN_GIF_SEC, total);
  const maxLen = Math.min(MAX_GIF_SEC, total);

  if (mode === 'move') {
    const len = Math.max(minLen, Math.min(maxLen, end - start));
    const s = Math.max(0, Math.min(total - len, toTenths(start)));
    return { start: s, end: Math.min(total, toTenths(s + len)) };
  }

  if (mode === 'start') {
    const clampedEnd = Math.max(minLen, Math.min(total, toTenths(end)));
    const earliest = Math.max(0, clampedEnd - maxLen);
    const latest = Math.max(0, clampedEnd - minLen);
    const s = Math.max(earliest, Math.min(latest, toTenths(start)));
    return { start: s, end: clampedEnd };
  }

  const clampedStart = Math.max(0, Math.min(total - minLen, toTenths(start)));
  const earliestEnd = Math.min(total, clampedStart + minLen);
  const latestEnd = Math.min(total, clampedStart + maxLen);
  const e = Math.max(earliestEnd, Math.min(latestEnd, toTenths(end)));
  return { start: clampedStart, end: e };
}

function abortError(): DOMException {
  return new DOMException('cancelled', 'AbortError');
}

/** Offline WebCodecs GIF render (video-only silent MP4). Returns null if browser lacks WebCodecs AVC. */
async function renderFastGif(opts: RenderGifOptions): Promise<RenderedGif | null> {
  const { videoBlob, startSec, endSec, signal, onProgress } = opts;
  if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined') return null;
  if (signal?.aborted) throw abortError();

  const mb = await (opts.loadMediabunny ? opts.loadMediabunny() : import('mediabunny'));
  if (signal?.aborted) throw abortError();

  const input = new mb.Input({
    source: new mb.BlobSource(videoBlob),
    formats: [mb.MP4, mb.QTFF, mb.WEBM, mb.MATROSKA],
  });

  let iter: AsyncGenerator<{ canvas: HTMLCanvasElement | OffscreenCanvas } | null, void, unknown> | null = null;
  let output: InstanceType<typeof mb.Output> | null = null;
  let outputStarted = false;
  let finalized = false;

  const canvas = document.createElement('canvas');
  try {
    const videoTrack = await input.getPrimaryVideoTrack();
    if (signal?.aborted) throw abortError();
    if (!videoTrack || !(await videoTrack.canDecode().catch(() => false))) return null;

    const trackDur = (await videoTrack.computeDuration().catch(() => endSec)) || endSec;
    const range = clampGifRange(startSec, endSec, Math.max(trackDur, endSec));
    const length = Math.max(MIN_GIF_SEC, range.end - range.start);
    const rawW = (videoTrack as { displayWidth?: number; codedWidth?: number }).displayWidth ??
      (videoTrack as { codedWidth?: number }).codedWidth ??
      320;
    const rawH = (videoTrack as { displayHeight?: number; codedHeight?: number }).displayHeight ??
      (videoTrack as { codedHeight?: number }).codedHeight ??
      240;
    const dims = gifDimensions(rawW, rawH);

    const canEncode = await mb
      .canEncodeVideo('avc', { width: dims.width, height: dims.height, bitrate: GIF_BITRATE, frameRate: GIF_FPS })
      .catch(() => false);
    if (signal?.aborted) throw abortError();
    if (!canEncode) return null;

    canvas.width = dims.width;
    canvas.height = dims.height;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return null;

    const firstTs = (await videoTrack.getFirstTimestampOrNull().catch(() => null)) ?? 0;
    const maxTs = Math.max(firstTs, trackDur - 0.001);
    const totalFrames = Math.max(2, Math.ceil(length * GIF_FPS));
    const timestamps = Array.from({ length: totalFrames }, (_, i) => {
      const t = range.start + i / GIF_FPS;
      return Math.max(firstTs, Math.min(maxTs, t));
    });

    const sink = new mb.CanvasSink(videoTrack, {
      width: dims.width,
      height: dims.height,
      fit: 'fill',
      poolSize: 2,
    });
    iter = sink.canvasesAtTimestamps(timestamps);

    const target = new mb.BufferTarget();
    output = new mb.Output({
      format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }),
      target,
    });
    const videoSource = new mb.CanvasSource(canvas, {
      codec: 'avc',
      bitrate: GIF_BITRATE,
      keyFrameInterval: 1,
    });
    output.addVideoTrack(videoSource, { frameRate: GIF_FPS });
    await output.start();
    outputStarted = true;

    let posterDataUrl = '';
    const frameDur = 1 / GIF_FPS;
    let lastFrame: HTMLCanvasElement | OffscreenCanvas | null = null;

    for (let i = 0; i < totalFrames; i++) {
      if (signal?.aborted) throw abortError();
      const next = await iter.next();
      if (signal?.aborted) throw abortError();
      if (!next.done && next.value?.canvas) {
        lastFrame = next.value.canvas;
      }
      if (lastFrame) {
        ctx.drawImage(lastFrame, 0, 0, dims.width, dims.height);
      } else {
        ctx.fillStyle = '#1b1a17';
        ctx.fillRect(0, 0, dims.width, dims.height);
      }
      if (i === 0) {
        posterDataUrl = embedBitsSignatureInJpegDataUrl(canvas.toDataURL('image/jpeg', 0.78), 'poster=gif');
      }
      const outSec = i / GIF_FPS;
      const dur = Math.min(frameDur, Math.max(0.001, length - outSec));
      await videoSource.add(outSec, dur, i === 0 ? { keyFrame: true } : undefined);
      onProgress?.(Math.min(0.95, ((i + 1) / totalFrames) * 0.95));
    }

    videoSource.close();
    if (signal?.aborted) throw abortError();
    await output.finalize();
    finalized = true;
    if (signal?.aborted) throw abortError();
    if (!target.buffer || target.buffer.byteLength === 0 || !posterDataUrl) return null;

    const stamped = stampBitsSignatureOnVideoBlob(new Blob([target.buffer], { type: 'video/mp4' }));
    onProgress?.(1);
    return {
      videoBlob: stamped,
      posterDataUrl,
      width: dims.width,
      height: dims.height,
      durationSec: length,
    };
  } finally {
    await iter?.return?.(undefined).catch(() => {});
    input.dispose();
    if (output && outputStarted && !finalized) {
      await output.cancel().catch(() => {});
    }
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** Real-time fallback using muted <video> + <canvas> + MediaRecorder when WebCodecs isn't supported. */
async function renderRealtimeGif(opts: RenderGifOptions): Promise<RenderedGif> {
  const { videoBlob, startSec, endSec, signal, onProgress } = opts;
  if (signal?.aborted) throw abortError();
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('This browser cannot make a GIF right now.');
  }

  const url = URL.createObjectURL(videoBlob);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.preload = 'auto';
  video.src = url;

  const canvas = document.createElement('canvas');
  let raf = 0;
  let stream: MediaStream | null = null;
  let recorder: MediaRecorder | null = null;

  try {
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        video.removeEventListener('loadedmetadata', onMeta);
        video.removeEventListener('error', onErr);
      };
      const onMeta = () => {
        cleanup();
        resolve();
      };
      const onErr = () => {
        cleanup();
        reject(new Error('Could not read that video.'));
      };
      if (video.readyState >= 1) resolve();
      else {
        video.addEventListener('loadedmetadata', onMeta);
        video.addEventListener('error', onErr);
      }
    });
    if (signal?.aborted) throw abortError();

    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : endSec;
    const range = clampGifRange(startSec, endSec, duration);
    const length = Math.max(MIN_GIF_SEC, range.end - range.start);
    const dims = gifDimensions(video.videoWidth || 320, video.videoHeight || 240);

    canvas.width = dims.width;
    canvas.height = dims.height;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Could not create canvas.');

    // Seek to exact start frame
    await new Promise<void>((resolve) => {
      const onSeeked = () => {
        video.removeEventListener('seeked', onSeeked);
        resolve();
      };
      video.addEventListener('seeked', onSeeked);
      video.currentTime = range.start;
      window.setTimeout(resolve, 1200);
    });
    if (signal?.aborted) throw abortError();

    ctx.drawImage(video, 0, 0, dims.width, dims.height);
    const posterDataUrl = embedBitsSignatureInJpegDataUrl(canvas.toDataURL('image/jpeg', 0.78), 'poster=gif');

    stream = canvas.captureStream(GIF_FPS);
    const mime = pickType('video');
    recorder = new MediaRecorder(stream, {
      ...(mime ? { mimeType: mime } : {}),
      videoBitsPerSecond: GIF_BITRATE,
    });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };

    const finished = new Promise<Blob>((resolve, reject) => {
      recorder!.onstop = () => {
        const blob = new Blob(chunks, { type: bareType(recorder!.mimeType || mime || 'video/mp4') });
        if (blob.size === 0) reject(new Error('GIF recording was empty.'));
        else resolve(blob);
      };
      recorder!.onerror = () => reject(new Error('GIF recording failed.'));
    });

    const onAbort = () => {
      if (recorder && recorder.state !== 'inactive') recorder.stop();
    };
    signal?.addEventListener('abort', onAbort);

    try {
      recorder.start(250);
      await video.play().catch(() => {});
      const startedAt = performance.now();

      await new Promise<void>((resolve) => {
        const step = () => {
          if (signal?.aborted) {
            resolve();
            return;
          }
          ctx.drawImage(video, 0, 0, dims.width, dims.height);
          const elapsed = (performance.now() - startedAt) / 1000;
          const videoProgress = Math.max(0, video.currentTime - range.start);
          const progressed = Math.max(elapsed, videoProgress);
          onProgress?.(Math.min(0.95, (progressed / length) * 0.95));
          if (video.currentTime >= range.end - 0.03 || elapsed >= length + 0.12 || video.ended) {
            resolve();
            return;
          }
          raf = requestAnimationFrame(step);
        };
        raf = requestAnimationFrame(step);
      });

      video.pause();
      if (recorder.state !== 'inactive') recorder.stop();
      const rawBlob = await finished;
      if (signal?.aborted) throw abortError();
      const stamped = stampBitsSignatureOnVideoBlob(rawBlob);
      onProgress?.(1);
      return {
        videoBlob: stamped,
        posterDataUrl,
        width: dims.width,
        height: dims.height,
        durationSec: length,
      };
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  } finally {
    cancelAnimationFrame(raf);
    stream?.getTracks().forEach((t) => t.stop());
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** Renders a short silent looping MP4 clip from `videoBlob` between `startSec` and `endSec`. */
export async function renderVideoClipToGif(opts: RenderGifOptions): Promise<RenderedGif> {
  try {
    const fast = await renderFastGif(opts);
    if (fast) return fast;
  } catch (err) {
    if (opts.signal?.aborted || isAbortError(err)) throw err;
    // Fall back cleanly to real-time capture if WebCodecs fails for this clip
  }
  return renderRealtimeGif(opts);
}

/** Uploads a rendered GIF clip + poster to Bits and saves it in the caller's personal My GIFs tray. */
export async function uploadAndSaveGif(opts: {
  sourcePostId: string;
  rendered: RenderedGif;
  title?: string;
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
}): Promise<CommentGif> {
  const { sourcePostId, rendered, title, signal, onProgress } = opts;
  const blobUrl = URL.createObjectURL(rendered.videoBlob);
  try {
    const [videoUp, posterUp] = await Promise.all([
      uploadLocalMediaIfNeeded(
        blobUrl,
        'video',
        undefined,
        (f) => onProgress?.(f * 0.8),
        signal
      ),
      rendered.posterDataUrl
        ? uploadLocalMediaIfNeeded(rendered.posterDataUrl, 'photo', undefined, undefined, signal).catch(() => ({
            mediaKey: undefined,
          }))
        : Promise.resolve({ mediaKey: undefined }),
    ]);

    if (!videoUp.mediaKey) {
      throw new Error('Could not upload GIF.');
    }
    onProgress?.(0.92);
    const { gif } = await bitsApi.createSavedGif({
      sourcePostId,
      mediaKey: videoUp.mediaKey,
      posterKey: posterUp.mediaKey,
      width: rendered.width,
      height: rendered.height,
      title: title?.trim() || undefined,
    });
    onProgress?.(1);
    return gif;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}
