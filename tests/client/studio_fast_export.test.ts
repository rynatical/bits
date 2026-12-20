// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canFastExport, fastExport, isAbortError } from '../../src/studio/fastExport.ts';
import type { PictureSource } from '../../src/studio/media.ts';
import type { Mixer } from '../../src/studio/mixer.ts';
import { addTrack, createProject, mainTrack, StudioProject, trimTrack, updateTrack } from '../../src/studio/timeline.ts';
import { verifyMediaAuthenticity } from '../../src/utils/mediaAuth.ts';

interface MockState {
  canEncodeVideo: boolean;
  canEncodeAudio: boolean;
  canDecode: boolean;
  firstTs: number;
  inputsOpened: number;
  inputsDisposed: number;
  iteratorsClosed: number;
  requestedTimestamps: number[][];
  videoFramesAdded: Array<{ ts: number; dur?: number; keyFrame?: boolean }>;
  videoClosed: boolean;
  audioAdded: AudioBuffer[];
  audioClosed: boolean;
  outputStarted: boolean;
  outputFinalized: boolean;
  outputCanceled: boolean;
  onFrameAdded?: (index: number) => void;
  outputBytes: Uint8Array;
}

function makeMockMediabunny(state: MockState) {
  class BlobSource {
    constructor(readonly blob: Blob) {}
  }
  class BufferTarget {
    buffer: ArrayBuffer | null = null;
  }
  class Mp4OutputFormat {
    constructor(readonly options?: unknown) {}
  }
  class Input {
    constructor(readonly opts: unknown) {
      state.inputsOpened++;
    }
    dispose() {
      state.inputsDisposed++;
    }
    async getPrimaryVideoTrack() {
      return {
        canDecode: async () => state.canDecode,
        getFirstTimestampOrNull: async () => state.firstTs,
      };
    }
  }
  class CanvasSink {
    constructor(readonly track: unknown, readonly opts: unknown) {}
    canvasesAtTimestamps(timestamps: Iterable<number>) {
      const list = Array.from(timestamps);
      state.requestedTimestamps.push(list);
      const fakeFrameCanvas = document.createElement('canvas');
      fakeFrameCanvas.width = 64;
      fakeFrameCanvas.height = 64;
      let idx = 0;
      const gen: AsyncGenerator<{ canvas: HTMLCanvasElement; timestamp: number; duration: number } | null, void, unknown> = {
        async next() {
          if (idx >= list.length) return { value: undefined, done: true };
          const ts = list[idx++];
          return { value: { canvas: fakeFrameCanvas, timestamp: ts, duration: 1 / 30 }, done: false };
        },
        async return() {
          state.iteratorsClosed++;
          return { value: undefined, done: true };
        },
        async throw(err: unknown) {
          throw err;
        },
        [Symbol.asyncIterator]() {
          return this;
        },
      };
      return gen;
    }
  }
  class CanvasSource {
    constructor(readonly canvas: HTMLCanvasElement, readonly config: unknown) {}
    async add(ts: number, dur?: number, opts?: { keyFrame?: boolean }) {
      const i = state.videoFramesAdded.length;
      state.videoFramesAdded.push({ ts, dur, keyFrame: opts?.keyFrame });
      state.onFrameAdded?.(i);
    }
    close() {
      state.videoClosed = true;
    }
  }
  class AudioBufferSource {
    constructor(readonly config: unknown) {}
    async add(buffer: AudioBuffer) {
      state.audioAdded.push(buffer);
    }
    close() {
      state.audioClosed = true;
    }
  }
  class Output {
    constructor(readonly opts: { format: unknown; target: BufferTarget }) {}
    addVideoTrack() {}
    addAudioTrack() {}
    async start() {
      state.outputStarted = true;
    }
    async finalize() {
      state.outputFinalized = true;
      this.opts.target.buffer = state.outputBytes.slice().buffer;
    }
    async cancel() {
      state.outputCanceled = true;
    }
  }

  return {
    MP4: 'MP4',
    QTFF: 'QTFF',
    WEBM: 'WEBM',
    MATROSKA: 'MATROSKA',
    BlobSource,
    BufferTarget,
    Mp4OutputFormat,
    Input,
    CanvasSink,
    CanvasSource,
    AudioBufferSource,
    Output,
    canEncodeVideo: vi.fn(async () => state.canEncodeVideo),
    canEncodeAudio: vi.fn(async () => state.canEncodeAudio),
  } as unknown as typeof import('mediabunny');
}

function createState(over: Partial<MockState> = {}): MockState {
  // Minimal valid ftyp box bytes so Blob is non-empty and Bits signature can be appended cleanly.
  const ftyp = new Uint8Array([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 1]);
  return {
    canEncodeVideo: true,
    canEncodeAudio: true,
    canDecode: true,
    firstTs: 0,
    inputsOpened: 0,
    inputsDisposed: 0,
    iteratorsClosed: 0,
    requestedTimestamps: [],
    videoFramesAdded: [],
    videoClosed: false,
    audioAdded: [],
    audioClosed: false,
    outputStarted: false,
    outputFinalized: false,
    outputCanceled: false,
    outputBytes: ftyp,
    ...over,
  };
}

function stubCanvas2D() {
  const ctxMock = {
    drawImage: vi.fn(),
    fillRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    arcTo: vi.fn(),
    closePath: vi.fn(),
    clip: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn((s: string) => ({ width: s.length * 10 })),
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    fillStyle: '#000',
    strokeStyle: '#fff',
    lineWidth: 1,
    font: '',
    textAlign: 'center',
    textBaseline: 'middle',
  };
  const createdCanvases: HTMLCanvasElement[] = [];
  const origCreate = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    const el = origCreate(tag);
    if (tag === 'canvas') {
      const c = el as HTMLCanvasElement;
      createdCanvases.push(c);
      vi.spyOn(c, 'getContext').mockReturnValue(ctxMock as unknown as CanvasRenderingContext2D);
      vi.spyOn(c, 'toDataURL').mockReturnValue('data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==');
    }
    return el;
  }) as typeof document.createElement);
  return { ctxMock, createdCanvases };
}

function fakeMixer(canOffline = true): Mixer {
  const mixed = {
    duration: 2,
    sampleRate: 48_000,
    numberOfChannels: 2,
    length: 96_000,
    getChannelData: () => new Float32Array(96_000),
  } as unknown as AudioBuffer;
  return {
    ctx: { sampleRate: 48_000 } as AudioContext,
    canMixOffline: vi.fn(() => canOffline),
    mixOffline: vi.fn(async () => mixed),
  } as unknown as Mixer;
}

describe('fastExport (offline WebCodecs pipeline)', () => {
  beforeEach(() => {
    vi.stubGlobal('VideoEncoder', class {});
    vi.stubGlobal('VideoDecoder', class {});
    vi.stubGlobal('AudioEncoder', class {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('canFastExport capability guard', () => {
    it('requires WebCodecs globals, OfflineAudioContext support, and source blobs for active video tracks', () => {
      const project = createProject({ sourceId: 'main', durationSec: 4, soundSec: 4 });
      const sources = new Map<string, PictureSource>([
        ['main', { width: 720, height: 1280, durationSec: 4, url: 'blob:m', file: new Blob(['v'], { type: 'video/mp4' }) }],
      ]);
      const mixer = fakeMixer(true);
      expect(canFastExport(project, sources, mixer)).toBe(true);

      // Missing offline audio mixing (e.g., <video> fallback sound) disables fastExport
      expect(canFastExport(project, sources, fakeMixer(false))).toBe(false);

      // Missing source.file for video disables fastExport
      const noBlob = new Map<string, PictureSource>([['main', { width: 720, height: 1280, durationSec: 4, url: 'blob:m' }]]);
      expect(canFastExport(project, noBlob, mixer)).toBe(false);

      // Photo main needs no source.file
      const photoProj = createProject({ sourceId: 'photo', durationSec: Infinity, soundSec: 0 });
      const photoSources = new Map<string, PictureSource>([
        ['photo', { width: 720, height: 1280, durationSec: Infinity, photo: document.createElement('canvas') }],
      ]);
      expect(canFastExport(photoProj, photoSources, mixer)).toBe(true);

      // Hidden or out-of-range overlay missing a file does not block fastExport
      const hiddenOv = addTrack(project, {
        id: 'ov1',
        kind: 'overlay',
        label: 'Clip',
        sourceId: 'missing',
        sourceSec: 5,
        offset: 0,
        start: 0,
        end: 2,
        hidden: true,
      });
      expect(canFastExport(hiddenOv, sources, mixer)).toBe(true);

      // Missing VideoEncoder disables fastExport
      vi.stubGlobal('VideoEncoder', undefined);
      expect(canFastExport(project, sources, mixer)).toBe(false);
    });
  });

  it('exports trimmed video + overlay + text + light + audio offline with Bits signature and full cleanup', async () => {
    const { createdCanvases } = stubCanvas2D();
    const state = createState({ firstTs: 0.04 });
    const mb = makeMockMediabunny(state);
    const mixer = fakeMixer(true);

    let project: StudioProject = createProject({ sourceId: 'main', durationSec: 10, soundSec: 10 });
    project = trimTrack(project, mainTrack(project).id, 'start', 1);
    project = trimTrack(project, mainTrack(project).id, 'end', 3); // 2.0s finished
    project = addTrack(project, {
      id: 'ov',
      kind: 'overlay',
      label: 'Clip',
      sourceId: 'ovSrc',
      sourceSec: 6,
      offset: 0.5,
      start: 1.5,
      end: 2.5,
      hidden: false,
    });
    project = addTrack(project, {
      id: 'txt',
      kind: 'text',
      label: 'Text',
      start: 1,
      end: 3,
      hidden: false,
      sourceSec: Infinity,
      offset: 0,
      text: 'Hello fast',
      textY: 50,
    });
    project = { ...project, brightness: 15, contrast: -10 };

    const sources = new Map<string, PictureSource>([
      ['main', { width: 720, height: 1280, durationSec: 10, url: 'blob:m', file: new Blob(['m'], { type: 'video/mp4' }) }],
      ['ovSrc', { width: 480, height: 640, durationSec: 6, url: 'blob:o', file: new Blob(['o'], { type: 'video/mp4' }) }],
    ]);

    const progress: number[] = [];
    const result = await fastExport({
      project,
      frame: { width: 720, height: 1280 },
      sources,
      mixer,
      signal: new AbortController().signal,
      onProgress: (p) => progress.push(p),
      loadMediabunny: async () => mb,
    });

    expect(result).not.toBeNull();
    expect(result!.durationSec).toBeCloseTo(2);
    expect(result!.file.type).toBe('video/mp4');
    expect(result!.posterUrl).toContain('data:image/jpeg;base64,');
    expect(await verifyMediaAuthenticity(result!.file as File)).toMatchObject({ ok: true, source: 'bits-draft' });

    // 2.0s at 30fps = 60 frames; frame 0 is a keyframe; monotonic timestamps
    expect(state.videoFramesAdded).toHaveLength(60);
    expect(state.videoFramesAdded[0].keyFrame).toBe(true);
    expect(state.videoFramesAdded[1].keyFrame).toBeUndefined();
    expect(state.videoClosed).toBe(true);
    expect(state.audioAdded).toHaveLength(1);
    expect(state.audioClosed).toBe(true);
    expect(state.outputFinalized).toBe(true);
    expect(state.outputCanceled).toBe(false);

    // 2 video decoders opened (main + active overlay), both disposed and iterators closed
    expect(state.inputsOpened).toBe(2);
    expect(state.inputsDisposed).toBe(2);
    expect(state.iteratorsClosed).toBe(2);

    // Timestamps are monotonic and clamped >= firstTs
    for (const list of state.requestedTimestamps) {
      expect(list.length).toBeGreaterThan(0);
      for (let i = 0; i < list.length; i++) {
        expect(list[i]).toBeGreaterThanOrEqual(state.firstTs);
        if (i > 0) expect(list[i]).toBeGreaterThanOrEqual(list[i - 1]);
      }
    }

    // Progress is strictly non-decreasing and ends at 1
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(progress.at(-1)).toBe(1);

    // Export canvas VRAM released in finally
    expect(createdCanvases[0].width).toBe(0);
    expect(createdCanvases[0].height).toBe(0);
  });

  it('exports a photo-only edit with zero video decoders opened', async () => {
    stubCanvas2D();
    const state = createState();
    const mb = makeMockMediabunny(state);
    const mixer = fakeMixer(true);

    let project = createProject({ sourceId: 'p', durationSec: Infinity, soundSec: 0 });
    project = trimTrack(project, mainTrack(project).id, 'end', 1); // 1.0s photo video
    const photoCanvas = document.createElement('canvas');
    photoCanvas.width = 720;
    photoCanvas.height = 1280;
    const sources = new Map<string, PictureSource>([
      ['p', { width: 720, height: 1280, durationSec: Infinity, photo: photoCanvas }],
    ]);

    const result = await fastExport({
      project,
      frame: { width: 720, height: 1280 },
      sources,
      mixer,
      signal: new AbortController().signal,
      onProgress: vi.fn(),
      loadMediabunny: async () => mb,
    });

    expect(result).not.toBeNull();
    expect(state.inputsOpened).toBe(0);
    expect(state.videoFramesAdded).toHaveLength(30);
    expect(state.outputFinalized).toBe(true);
  });

  it('skips decoding an overlay that is completely occluded by a higher overlay', async () => {
    stubCanvas2D();
    const state = createState();
    const mb = makeMockMediabunny(state);
    const mixer = fakeMixer(true);

    let project = createProject({ sourceId: 'm', durationSec: 2, soundSec: 0 });
    project = addTrack(project, {
      id: 'ov-bottom',
      kind: 'overlay',
      label: 'Clip',
      sourceId: 's1',
      sourceSec: 5,
      offset: 0,
      start: 0,
      end: 2,
      hidden: false,
    });
    project = addTrack(project, {
      id: 'ov-top',
      kind: 'overlay',
      label: 'Clip',
      sourceId: 's2',
      sourceSec: 5,
      offset: 0,
      start: 0,
      end: 2,
      hidden: false,
    });

    const blob = new Blob(['v'], { type: 'video/mp4' });
    const sources = new Map<string, PictureSource>([
      ['m', { width: 720, height: 1280, durationSec: 2, url: 'blob:m', file: blob }],
      ['s1', { width: 360, height: 640, durationSec: 5, url: 'blob:1', file: blob }],
      ['s2', { width: 360, height: 640, durationSec: 5, url: 'blob:2', file: blob }],
    ]);

    await fastExport({
      project,
      frame: { width: 720, height: 1280 },
      sources,
      mixer,
      signal: new AbortController().signal,
      onProgress: vi.fn(),
      loadMediabunny: async () => mb,
    });

    // Only main + ov-top should have been opened (ov-bottom had 0 visible frames!)
    expect(state.inputsOpened).toBe(2);
    expect(state.inputsDisposed).toBe(2);
  });

  it.each([
    ['video encoder unsupported', { canEncodeVideo: false }],
    ['audio encoder unsupported', { canEncodeAudio: false }],
    ['video decoder unsupported', { canDecode: false }],
  ])('returns null for seamless MediaRecorder fallback when %s, cleaning up resources', async (_why, overrides) => {
    const { createdCanvases } = stubCanvas2D();
    const state = createState(overrides);
    const mb = makeMockMediabunny(state);
    const mixer = fakeMixer(true);

    const project = createProject({ sourceId: 'm', durationSec: 2, soundSec: 2 });
    const sources = new Map<string, PictureSource>([
      ['m', { width: 720, height: 1280, durationSec: 2, url: 'blob:m', file: new Blob(['m'], { type: 'video/mp4' }) }],
    ]);

    const result = await fastExport({
      project,
      frame: { width: 720, height: 1280 },
      sources,
      mixer,
      signal: new AbortController().signal,
      onProgress: vi.fn(),
      loadMediabunny: async () => mb,
    });

    expect(result).toBeNull();
    expect(state.inputsDisposed).toBe(state.inputsOpened);
    expect(state.outputFinalized).toBe(false);
    if (createdCanvases[0]) {
      expect(createdCanvases[0].width).toBe(0);
      expect(createdCanvases[0].height).toBe(0);
    }
  });

  it('aborts immediately mid-export, cancels Output, closes iterators, and disposes every Input', async () => {
    const { createdCanvases } = stubCanvas2D();
    const abort = new AbortController();
    const state = createState({
      onFrameAdded: (i) => {
        if (i === 10) abort.abort();
      },
    });
    const mb = makeMockMediabunny(state);
    const mixer = fakeMixer(true);

    const project = createProject({ sourceId: 'm', durationSec: 3, soundSec: 3 });
    const sources = new Map<string, PictureSource>([
      ['m', { width: 720, height: 1280, durationSec: 3, url: 'blob:m', file: new Blob(['m'], { type: 'video/mp4' }) }],
    ]);

    let caught: unknown;
    try {
      await fastExport({
        project,
        frame: { width: 720, height: 1280 },
        sources,
        mixer,
        signal: abort.signal,
        onProgress: vi.fn(),
        loadMediabunny: async () => mb,
      });
    } catch (err) {
      caught = err;
    }

    expect(isAbortError(caught)).toBe(true);
    expect(state.videoFramesAdded.length).toBeLessThan(20);
    expect(state.outputCanceled).toBe(true);
    expect(state.outputFinalized).toBe(false);
    expect(state.inputsDisposed).toBe(state.inputsOpened);
    expect(state.iteratorsClosed).toBe(1);
    expect(createdCanvases[0].width).toBe(0);
  });

  it('rejects immediately on a pre-aborted signal without loading mediabunny', async () => {
    const abort = new AbortController();
    abort.abort();
    const loadMediabunny = vi.fn();
    const project = updateTrack(createProject({ sourceId: 'm', durationSec: 2, soundSec: 0 }), 'none', {});

    await expect(
      fastExport({
        project,
        frame: { width: 720, height: 1280 },
        sources: new Map(),
        mixer: fakeMixer(true),
        signal: abort.signal,
        onProgress: vi.fn(),
        loadMediabunny,
      })
    ).rejects.toSatisfy(isAbortError);
    expect(loadMediabunny).not.toHaveBeenCalled();
  });
});
