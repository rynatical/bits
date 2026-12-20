// Offline WebCodecs video export via mediabunny. Runs 5x-15x faster than real-time MediaRecorder
// with zero frame drops or real-time clock drift, and falls back to null whenever a browser or
// codec lacks hardware WebCodecs support so StudioEngine can seamlessly record in real time.
import { embedBitsSignatureInJpegDataUrl, stampBitsSignatureOnVideoBlob } from '../utils/mediaAuth';
import { freePart } from './freePart';
import { PictureSource } from './media';
import { Mixer } from './mixer';
import { drawFrame, LayerPicture, overlayBox, Size } from './picture';
import { SOUND_BITS_PER_SEC, videoBitsPerSec } from './recording';
import { finishedSec, mainAt, mainRange, mediaTimeAt, overlayAt, soundCues, StudioProject, StudioTrack } from './timeline';

export interface FastExportResult {
  file: Blob;
  posterUrl: string;
  durationSec: number;
}

export interface FastExportOptions {
  project: StudioProject;
  frame: Size;
  sources: Map<string, PictureSource>;
  mixer: Mixer;
  signal: AbortSignal;
  onProgress: (done: number) => void;
  /** Optional loader override for unit tests. */
  loadMediabunny?: () => Promise<typeof import('mediabunny')>;
}

const FPS = 30;
const FRAME_DURATION = 1 / FPS;

const even = (n: number) => Math.max(2, Math.ceil(n / 2) * 2);

function abortError(): DOMException {
  return new DOMException('cancelled', 'AbortError');
}

export function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name: unknown }).name === 'AbortError'
  );
}

function activePictureTracks(project: StudioProject): StudioTrack[] {
  const range = mainRange(project);
  return project.tracks.filter(
    (t) =>
      (t.kind === 'main' && !t.hidden && t.end > range.start && t.start < range.end) ||
      (t.kind === 'overlay' && !t.hidden && t.end > range.start && t.start < range.end)
  );
}

/** True when this browser and edit can take the fast offline WebCodecs export path. */
export function canFastExport(
  project: StudioProject,
  sources: Map<string, PictureSource>,
  mixer: Mixer
): boolean {
  if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined' || typeof AudioEncoder === 'undefined') {
    return false;
  }
  const range = mainRange(project);
  if (finishedSec(project) <= 0) return false;
  for (const track of activePictureTracks(project)) {
    const source = track.sourceId ? sources.get(track.sourceId) : undefined;
    if (!source) return false;
    if (!source.photo && !source.file) return false;
  }
  return mixer.canMixOffline(soundCues(project, range.start));
}

interface TrackFrameRequest {
  frameIndex: number;
  mediaSec: number;
}

interface TrackDecoder {
  iter: AsyncGenerator<{ canvas: HTMLCanvasElement | OffscreenCanvas } | null, void, unknown>;
  requests: TrackFrameRequest[];
  cursor: number;
  lastCanvas: HTMLCanvasElement | OffscreenCanvas | null;
  width: number;
  height: number;
}

/**
 * Renders the finished MP4 completely offline via WebCodecs + OfflineAudioContext.
 * Returns null if hardware decode/encode is not supported for this clip/device so the caller
 * can fall back to real-time MediaRecorder. Throws AbortError when cancelled via `signal`.
 */
export async function fastExport(options: FastExportOptions): Promise<FastExportResult | null> {
  const { project, frame, sources, mixer, signal, onProgress } = options;
  if (signal.aborted) throw abortError();

  const range = mainRange(project);
  const length = finishedSec(project);
  if (length <= 0) return null;

  const mb = await (options.loadMediabunny ? options.loadMediabunny() : import('mediabunny'));
  if (signal.aborted) throw abortError();

  const totalFrames = Math.max(1, Math.ceil(length * FPS));
  const videoBitrate = videoBitsPerSec(length, frame);
  const sampleRate = mixer.ctx.sampleRate && Number.isFinite(mixer.ctx.sampleRate) ? mixer.ctx.sampleRate : 48_000;

  const [videoSupported, audioSupported] = await Promise.all([
    mb
      .canEncodeVideo('avc', { width: frame.width, height: frame.height, bitrate: videoBitrate, frameRate: FPS })
      .catch(() => false),
    mb
      .canEncodeAudio('aac', { numberOfChannels: 2, sampleRate, bitrate: SOUND_BITS_PER_SEC })
      .catch(() => false),
  ]);
  if (signal.aborted) throw abortError();
  if (!videoSupported || !audioSupported) return null;

  const timelineAt = (index: number) =>
    index === 0 ? range.start : Math.min(range.end - 1e-4, range.start + index / FPS);

  const inputs: Array<{ dispose: () => void }> = [];
  const iterators: Array<AsyncGenerator<unknown, void, unknown>> = [];
  const decoders = new Map<string, TrackDecoder>();

  const canvas = document.createElement('canvas');
  canvas.width = frame.width;
  canvas.height = frame.height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return null;

  let output: InstanceType<typeof mb.Output> | null = null;
  let outputStarted = false;
  let finalized = false;

  try {
    const free = freePart(frame, Boolean(project.isReply));
    const pictures = activePictureTracks(project);

    // Pre-compute the exact monotonic timestamps each video track needs so CanvasSink decodes every packet at most once.
    const requestMap = new Map<string, TrackFrameRequest[]>();
    for (const track of pictures) {
      const source = sources.get(track.sourceId!);
      if (!source || source.photo) continue;
      requestMap.set(track.id, []);
    }

    for (let i = 0; i < totalFrames; i++) {
      const t = timelineAt(i);
      const activeMain = mainAt(project, t);
      const mainReqs = requestMap.get(activeMain.id);
      if (mainReqs) mainReqs.push({ frameIndex: i, mediaSec: mediaTimeAt(activeMain, t) });
      const activeOverlay = overlayAt(project, t);
      if (activeOverlay) {
        const ovReqs = requestMap.get(activeOverlay.id);
        if (ovReqs) ovReqs.push({ frameIndex: i, mediaSec: mediaTimeAt(activeOverlay, t) });
      }
    }

    for (const [trackId, requests] of requestMap) {
      if (requests.length === 0) continue;
      const track = pictures.find((t) => t.id === trackId)!;
      const source = sources.get(track.sourceId!)!;
      const input = new mb.Input({
        source: new mb.BlobSource(source.file!),
        formats: [mb.MP4, mb.QTFF, mb.WEBM, mb.MATROSKA],
      });
      inputs.push(input);
      const videoTrack = await input.getPrimaryVideoTrack();
      if (signal.aborted) throw abortError();
      if (!videoTrack || !(await videoTrack.canDecode().catch(() => false))) return null;

      const firstTs = (await videoTrack.getFirstTimestampOrNull().catch(() => null)) ?? 0;
      const maxTs = Math.max(firstTs, source.durationSec - 0.001);
      for (const req of requests) {
        req.mediaSec = Math.max(firstTs, Math.min(maxTs, req.mediaSec));
      }

      let sinkWidth = frame.width;
      let sinkHeight = frame.height;
      if (track.kind === 'main') {
        const scale = Math.min(frame.width / source.width, frame.height / source.height);
        sinkWidth = even(source.width * scale);
        sinkHeight = even(source.height * scale);
      } else {
        const box = overlayBox(frame, source, free);
        sinkWidth = even(box.width);
        sinkHeight = even(box.height);
      }

      const sink = new mb.CanvasSink(videoTrack, {
        width: sinkWidth,
        height: sinkHeight,
        fit: 'fill',
        poolSize: 2,
      });
      const iter = sink.canvasesAtTimestamps(requests.map((r) => r.mediaSec));
      iterators.push(iter);
      decoders.set(trackId, {
        iter,
        requests,
        cursor: 0,
        lastCanvas: null,
        width: source.width,
        height: source.height,
      });
    }

    if (signal.aborted) throw abortError();
    onProgress(0.02);

    // Mix all audio cues offline in milliseconds (identical soft-limiter & edge fades to live playback).
    const cues = soundCues(project, range.start);
    const mixedAudio = await mixer.mixOffline(cues, length);
    if (signal.aborted) throw abortError();

    const target = new mb.BufferTarget();
    output = new mb.Output({
      format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }),
      target,
    });
    const videoSource = new mb.CanvasSource(canvas, {
      codec: 'avc',
      bitrate: videoBitrate,
      keyFrameInterval: 2,
    });
    const audioSource = new mb.AudioBufferSource({
      codec: 'aac',
      bitrate: SOUND_BITS_PER_SEC,
    });
    output.addVideoTrack(videoSource, { frameRate: FPS });
    output.addAudioTrack(audioSource);
    await output.start();
    outputStarted = true;

    // Encode mixed audio upfront so all muxer tracks are immediately known before video encoding begins.
    await audioSource.add(mixedAudio);
    audioSource.close();
    if (signal.aborted) throw abortError();
    onProgress(0.06);

    const pictureOf = (track: StudioTrack): LayerPicture | undefined => {
      const source = track.sourceId ? sources.get(track.sourceId) : undefined;
      if (source?.photo) return { image: source.photo, width: source.width, height: source.height };
      const decoder = decoders.get(track.id);
      if (decoder?.lastCanvas) return { image: decoder.lastCanvas, width: decoder.width, height: decoder.height };
      return undefined;
    };

    let posterUrl = '';
    for (let i = 0; i < totalFrames; i++) {
      if (signal.aborted) throw abortError();
      const outSec = i / FPS;
      const t = timelineAt(i);
      const dur = Math.min(FRAME_DURATION, Math.max(0.001, length - outSec));

      // Advance every video decoder scheduled for this frame.
      for (const decoder of decoders.values()) {
        if (decoder.cursor < decoder.requests.length && decoder.requests[decoder.cursor].frameIndex === i) {
          const next = await decoder.iter.next();
          if (signal.aborted) throw abortError();
          decoder.cursor++;
          if (!next.done && next.value?.canvas) {
            decoder.lastCanvas = next.value.canvas;
          }
        }
      }

      drawFrame(ctx, frame, project, t, pictureOf);
      if (i === 0) {
        posterUrl = embedBitsSignatureInJpegDataUrl(canvas.toDataURL('image/jpeg', 0.8), 'poster=video');
      }

      await videoSource.add(outSec, dur, i === 0 ? { keyFrame: true } : undefined);
      onProgress(Math.min(0.95, 0.06 + ((i + 1) / totalFrames) * 0.89));
    }

    videoSource.close();
    if (signal.aborted) throw abortError();

    await output.finalize();
    finalized = true;
    if (signal.aborted) throw abortError();

    if (!target.buffer || target.buffer.byteLength === 0 || !posterUrl) return null;
    const file = stampBitsSignatureOnVideoBlob(new Blob([target.buffer], { type: 'video/mp4' }));
    onProgress(1);
    return { file, posterUrl, durationSec: length };
  } finally {
    await Promise.all(iterators.map((it) => it.return?.(undefined).catch(() => {})));
    for (const input of inputs) input.dispose();
    if (output && outputStarted && !finalized) {
      await output.cancel().catch(() => {});
    }
    canvas.width = 0;
    canvas.height = 0;
  }
}
