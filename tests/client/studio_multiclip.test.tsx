// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoStudioPage } from '../../src/components/VideoStudioPage.tsx';
import { fastExport } from '../../src/studio/fastExport.ts';
import type { PictureSource } from '../../src/studio/media.ts';
import type { Mixer } from '../../src/studio/mixer.ts';
import {
  appendMainClip,
  createProject,
  finishedSec,
  laneSec,
  mainAt,
  mainRange,
  mainTracks,
  MAX_FINISHED_SEC,
  PHOTO_SEC,
  removeTrack,
  soundCues,
  StudioProject,
  trackName,
  trimTrack,
} from '../../src/studio/timeline.ts';

const engineMock = vi.hoisted(() => ({
  project: null as StudioProject | null,
  open: vi.fn(),
  addPicture: vi.fn(),
  addMainClip: vi.fn(),
  make: vi.fn(),
  play: vi.fn(),
  pause: vi.fn(),
  seek: vi.fn(),
  dispose: vi.fn(),
}));

vi.mock('../../src/studio/engine.ts', () => {
  class MakeError extends Error {
    constructor(readonly problem: string) {
      super(problem);
    }
  }
  class RefusedFile extends Error {}
  class StudioEngine {
    soundLost = false;
    broken = null;
    setProject = (p: StudioProject) => {
      engineMock.project = p;
    };
    open = async (...args: unknown[]) => {
      const p = await engineMock.open(...args);
      engineMock.project = p;
      return p;
    };
    addPicture = engineMock.addPicture;
    addMainClip = engineMock.addMainClip;
    make = engineMock.make;
    play = engineMock.play;
    pause = engineMock.pause;
    seek = engineMock.seek;
    dispose = engineMock.dispose;
  }
  return { MakeError, RefusedFile, StudioEngine };
});

vi.mock('../../src/studio/voiceover.ts', () => ({
  startVoiceover: vi.fn(),
  VoiceError: class extends Error {},
}));

vi.mock('../../src/studio/saveVideo.ts', () => ({ saveVideo: vi.fn(), usesShareSheet: () => false }));

beforeAll(() => void (MotionGlobalConfig.skipAnimations = true));
afterAll(() => void (MotionGlobalConfig.skipAnimations = false));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Multi-clip Studio timeline math', () => {
  it('appends clips to extend total length beyond the initial clip and syncs clip sound cleanly', () => {
    let p = createProject({ sourceId: 'a', durationSec: 6, soundSec: 6 });
    expect(finishedSec(p)).toBe(6);

    const res1 = appendMainClip(p, { sourceId: 'b', durationSec: 8, soundSec: 8 });
    expect(res1.track).not.toBeNull();
    p = res1.project;

    expect(mainTracks(p)).toHaveLength(2);
    expect(mainRange(p)).toEqual({ start: 0, end: 14 });
    expect(finishedSec(p)).toBe(14);
    expect(laneSec(p)).toBe(14);
    expect(mainAt(p, 2).sourceId).toBe('a');
    expect(mainAt(p, 6).sourceId).toBe('b');
    expect(mainAt(p, 13.5).sourceId).toBe('b');

    // Both clips' sounds play strictly during their own segments
    const cues = soundCues(p, 0);
    expect(cues).toHaveLength(2);
    expect(cues[0]).toMatchObject({ sourceId: 'a', at: 0, duration: 6 });
    expect(cues[1]).toMatchObject({ sourceId: 'b', at: 6, duration: 8 });

    // Track names number cleanly
    expect(mainTracks(p).map((m) => trackName(p, m))).toEqual(['Clip 1', 'Clip 2']);
    const sounds = p.tracks.filter((t) => t.kind === 'sound');
    expect(sounds.map((s) => trackName(p, s))).toEqual(['Sound 1', 'Sound 2']);
  });

  it('clamps Clip 1 trailing sound before appending Clip 2 when Clip 1 was trimmed shorter', () => {
    let p = createProject({ sourceId: 'a', durationSec: 20, soundSec: 20 });
    const firstId = mainTracks(p)[0].id;
    p = trimTrack(p, firstId, 'end', 5);
    p = appendMainClip(p, { sourceId: 'b', durationSec: 4, soundSec: 4 }).project;

    expect(finishedSec(p)).toBe(9);
    const cues = soundCues(p, 0);
    expect(cues[0]).toMatchObject({ sourceId: 'a', at: 0, duration: 5 });
    expect(cues[1]).toMatchObject({ sourceId: 'b', at: 5, duration: 4 });
  });

  it('appends photos for PHOTO_SEC and caps total video length at MAX_FINISHED_SEC (30s)', () => {
    let p = createProject({ sourceId: 'a', durationSec: 26, soundSec: 0 });
    const resPhoto = appendMainClip(p, { sourceId: 'photo1', durationSec: Infinity, soundSec: 0 });
    expect(resPhoto.track).not.toBeNull();
    p = resPhoto.project;
    // Only 4s room left under 30s cap (less than PHOTO_SEC=5)
    expect(finishedSec(p)).toBe(MAX_FINISHED_SEC);
    expect(resPhoto.track!.end - resPhoto.track!.start).toBe(4);
    expect(PHOTO_SEC).toBe(5);

    // At 30s, appending another clip refuses gracefully
    const resFull = appendMainClip(p, { sourceId: 'c', durationSec: 5, soundSec: 0 });
    expect(resFull.track).toBeNull();
    expect(resFull.project).toBe(p);
  });

  it('trims individual clips in a multi-clip project and ripples subsequent clips + sounds without gaps', () => {
    let p = createProject({ sourceId: 'a', durationSec: 6, soundSec: 6 });
    p = appendMainClip(p, { sourceId: 'b', durationSec: 5, soundSec: 5 }).project;
    p = appendMainClip(p, { sourceId: 'c', durationSec: 4, soundSec: 4 }).project;
    expect(finishedSec(p)).toBe(15);

    // Shorten Clip 1 from 6s -> 4s: Clip 2 ripples to [4..9], Clip 3 to [9..13]
    const [m1, m2] = mainTracks(p);
    p = trimTrack(p, m1.id, 'end', 4);
    expect(mainTracks(p).map((m) => [m.start, m.end, m.offset])).toEqual([
      [0, 4, 0],
      [4, 9, 0],
      [9, 13, 0],
    ]);
    expect(soundCues(p, 0).map((c) => [c.sourceId, c.at, c.duration])).toEqual([
      ['a', 0, 4],
      ['b', 4, 5],
      ['c', 9, 4],
    ]);

    // Trim Clip 2's start by +1.5s -> offset advances to 1.5, duration shrinks to 3.5, Clip 3 ripples to [7.5..11.5]
    p = trimTrack(p, m2.id, 'start', 5.5);
    expect(mainTracks(p).map((m) => [m.start, m.end, m.offset])).toEqual([
      [0, 4, 0],
      [4, 7.5, 1.5],
      [7.5, 11.5, 0],
    ]);

    // Remove Clip 2 -> Clip 2 & Sound 2 vanish, Clip 3 packs right after Clip 1 at [4..8]
    p = removeTrack(p, m2.id);
    expect(mainTracks(p).map((m) => [m.sourceId, m.start, m.end])).toEqual([
      ['a', 0, 4],
      ['c', 4, 8],
    ]);
    expect(soundCues(p, 0).map((c) => [c.sourceId, c.at, c.duration])).toEqual([
      ['a', 0, 4],
      ['c', 4, 4],
    ]);

    // Cannot remove the last remaining main clip
    const onlyLeft = removeTrack(p, mainTracks(p)[1].id);
    expect(mainTracks(onlyLeft)).toHaveLength(1);
    expect(removeTrack(onlyLeft, mainTracks(onlyLeft)[0].id)).toBe(onlyLeft);
  });

  it('rebases Clip 2 (including trimmed offset) and non-main tracks cleanly when Clip 1 is removed', () => {
    let p = createProject({ sourceId: 'a', durationSec: 6, soundSec: 6 });
    p = appendMainClip(p, { sourceId: 'b', durationSec: 5, soundSec: 5 }).project;
    // Trim Clip 2's start by +1.5s -> offset 1.5, duration 3.5, occupies [6..9.5]
    const [m1, m2] = mainTracks(p);
    p = trimTrack(p, m2.id, 'start', 7.5);
    expect(mainTracks(p)[1]).toMatchObject({ start: 6, end: 9.5, offset: 1.5 });

    // Remove Clip 1 -> Clip 2 rebases to [1.5..5] (matching its offset!) so single-clip trimming stays valid
    const after = removeTrack(p, m1.id);
    expect(mainTracks(after)).toHaveLength(1);
    expect(mainTracks(after)[0]).toMatchObject({ start: 1.5, end: 5, offset: 1.5 });
    expect(laneSec(after)).toBe(5);
    expect(soundCues(after, 1.5)).toHaveLength(1);
    expect(soundCues(after, 1.5)[0]).toMatchObject({ sourceId: 'b', at: 0, offset: 1.5, duration: 3.5 });

    // Can now drag Clip 2's left trim handle back to 0 cleanly
    const expanded = trimTrack(after, mainTracks(after)[0].id, 'start', 0);
    expect(mainTracks(expanded)[0]).toMatchObject({ start: 0, end: 5, offset: 0 });
  });
});

describe('Multi-clip offline WebCodecs fastExport', () => {
  it('decodes frames across multiple sequential main clips and exports combined duration', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      fillRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      arcTo: vi.fn(),
      closePath: vi.fn(),
      clip: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      fillText: vi.fn(),
      measureText: () => ({ width: 20 }),
      fillStyle: '#000',
      strokeStyle: '#fff',
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,/9j/4AAQ==');

    let project = createProject({ sourceId: 'a', durationSec: 2, soundSec: 0 });
    project = appendMainClip(project, { sourceId: 'b', durationSec: 2, soundSec: 0 }).project;

    const ftyp = new Uint8Array([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 1]);
    const sources = new Map<string, PictureSource>([
      ['a', { width: 720, height: 1280, durationSec: 2, file: new Blob([ftyp], { type: 'video/mp4' }) }],
      ['b', { width: 720, height: 1280, durationSec: 2, file: new Blob([ftyp], { type: 'video/mp4' }) }],
    ]);
    const fakeAudio = { duration: 4, sampleRate: 48000, numberOfChannels: 2 } as AudioBuffer;
    const mixer = {
      ctx: { sampleRate: 48000 },
      canMixOffline: () => true,
      mixOffline: vi.fn(async () => fakeAudio),
    } as unknown as Mixer;

    const requested: number[][] = [];
    let inputsOpened = 0;
    let inputsDisposed = 0;
    let videoFrames = 0;

    const mockMb = {
      MP4: 'MP4',
      QTFF: 'QTFF',
      WEBM: 'WEBM',
      MATROSKA: 'MATROSKA',
      BlobSource: class {
        constructor(readonly b: Blob) {}
      },
      BufferTarget: class {
        buffer: ArrayBuffer | null = null;
      },
      Mp4OutputFormat: class {},
      Input: class {
        constructor() {
          inputsOpened++;
        }
        dispose() {
          inputsDisposed++;
        }
        async getPrimaryVideoTrack() {
          return { canDecode: async () => true, getFirstTimestampOrNull: async () => 0 };
        }
      },
      CanvasSink: class {
        canvasesAtTimestamps(ts: Iterable<number>) {
          const list = Array.from(ts);
          requested.push(list);
          const fc = document.createElement('canvas');
          let i = 0;
          return {
            async next() {
              if (i >= list.length) return { value: undefined, done: true };
              i++;
              return { value: { canvas: fc }, done: false };
            },
            async return() {
              return { value: undefined, done: true };
            },
          };
        }
      },
      CanvasSource: class {
        async add() {
          videoFrames++;
        }
        close() {}
      },
      AudioBufferSource: class {
        async add() {}
        close() {}
      },
      Output: class {
        constructor(readonly opts: { target: { buffer: ArrayBuffer | null } }) {}
        addVideoTrack() {}
        addAudioTrack() {}
        async start() {}
        async finalize() {
          this.opts.target.buffer = ftyp.slice().buffer;
        }
        async cancel() {}
      },
      canEncodeVideo: async () => true,
      canEncodeAudio: async () => true,
    } as unknown as typeof import('mediabunny');

    const out = await fastExport({
      project,
      frame: { width: 720, height: 1280 },
      sources,
      mixer,
      signal: new AbortController().signal,
      onProgress: vi.fn(),
      loadMediabunny: async () => mockMb,
    });

    expect(out).not.toBeNull();
    expect(out!.durationSec).toBe(4);
    expect(videoFrames).toBe(120); // 4.0s @ 30fps
    expect(inputsOpened).toBe(2);
    expect(inputsDisposed).toBe(2);
    expect(requested).toHaveLength(2);
    expect(requested[0]).toHaveLength(60); // Clip 1: 0..2s
    expect(requested[1]).toHaveLength(60); // Clip 2: 2..4s
  });
});

describe('VideoStudioPage per-layer + buttons & multi-clip UI', () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:http://localhost/out');
    URL.revokeObjectURL = vi.fn();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ blob: async () => new Blob(['clip'], { type: 'video/mp4' }) }));
    engineMock.project = null;
    engineMock.open.mockResolvedValue(createProject({ sourceId: 'a', durationSec: 6, soundSec: 6 }));
    engineMock.addMainClip.mockResolvedValue({ sourceId: 'b', durationSec: 5, soundSec: 5, soundLost: false });
    engineMock.addPicture.mockResolvedValue({ sourceId: 'ov', sourceSec: Infinity });
  });

  it('shows per-layer + buttons, appends a clip to extend duration beyond initial clip, and supports removing & undoing', async () => {
    const onShowToast = vi.fn();
    render(
      <VideoStudioPage
        videoUrl="blob:http://localhost/clip"
        onBack={vi.fn()}
        onPublish={vi.fn().mockResolvedValue(true)}
        onShowToast={onShowToast}
      />
    );

    await screen.findByRole('button', { name: 'Add clip to end' });
    expect(screen.getByRole('button', { name: 'Record another voiceover' })).toBeInTheDocument();
    expect(screen.getByTestId('studio-total-duration')).toHaveTextContent('6.0s');
    expect(screen.getAllByLabelText('Trim start').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByLabelText('Trim end').length).toBeGreaterThanOrEqual(1);

    // Append a 5s clip to the end of the main layer -> total extends from 6.0s to 11.0s!
    const endInput = screen.getByLabelText('Video or photo to add to the end');
    fireEvent.change(endInput, { target: { files: [new File(['b'], 'b.mp4', { type: 'video/mp4' })] } });

    await waitFor(() => expect(screen.getByTestId('studio-total-duration')).toHaveTextContent('11.0s'));
    expect(engineMock.addMainClip).toHaveBeenCalledTimes(1);
    expect(mainTracks(engineMock.project!)).toHaveLength(2);
    expect(finishedSec(engineMock.project!)).toBe(11);
    expect(onShowToast).toHaveBeenCalledWith('Added to the end.');

    // Tapping Clip 2 options opens its Remove action; removing brings total back to 6.0s
    fireEvent.click(screen.getByRole('button', { name: 'Clip 2 options' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.getByTestId('studio-total-duration')).toHaveTextContent('6.0s'));
    expect(mainTracks(engineMock.project!)).toHaveLength(1);

    // Undo restores Clip 2 and its sound (11.0s)
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(screen.getByTestId('studio-total-duration')).toHaveTextContent('11.0s'));
    expect(mainTracks(engineMock.project!)).toHaveLength(2);
  });
});
