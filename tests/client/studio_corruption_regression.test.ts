// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EngineEvents, FinishedVideo, MakeError, StudioEngine } from '../../src/studio/engine.ts';
import { ClipLayer } from '../../src/studio/media.ts';
import {
  addTrack,
  appendMainClip,
  finishedSec,
  laneSec,
  mainRange,
  mainTrack,
  mainTracks,
  removeTrack,
  soundCues,
  StudioProject,
  trimTrack,
  updateTrack,
} from '../../src/studio/timeline.ts';
import { startVoiceover } from '../../src/studio/voiceover.ts';
import {
  FakeAudioContext,
  fakeBuffer,
  FakeRecorder,
  FakeStream,
  FakeTrack,
  installStudioFakes,
} from './fakeStudio.ts';
import { measure } from './recordedFile.ts';

let fakes: ReturnType<typeof installStudioFakes>;
let clip: File;
let canvas: HTMLCanvasElement;
let stage: HTMLDivElement;
let engine: StudioEngine;
let events: { [K in keyof EngineEvents]-?: ReturnType<typeof vi.fn> };

const audio = () => FakeAudioContext.last;
const last = <T,>(list: T[]): T => list[list.length - 1];

async function settled<T>(work: Promise<T>): Promise<T | Error> {
  let result: { is: T | Error } | undefined;
  work.then(
    (is) => (result = { is }),
    (is) => (result = { is })
  );
  await fakes.until(() => result);
  return result!.is;
}

async function open(file: File = clip): Promise<StudioProject> {
  const opened = await settled(engine.open(file));
  if (opened instanceof Error) throw opened;
  await fakes.advance(0.1);
  return opened;
}

function make() {
  const abort = new AbortController();
  const run = {
    abort,
    progress: [] as number[],
    video: undefined as FinishedVideo | undefined,
    problem: undefined as string | undefined,
    broken: undefined as MakeError['broken'],
  };
  void engine
    .make({ signal: abort.signal, onProgress: (p) => run.progress.push(p) })
    .then((video) => (run.video = video))
    .catch((err) => {
      run.problem = err instanceof MakeError ? err.problem : String(err);
      run.broken = err.broken;
    });
  return run;
}

async function finish<T extends { video?: FinishedVideo; problem?: string }>(run: T) {
  await fakes.until(() => run.video || run.problem);
  return run;
}

beforeEach(async () => {
  fakes = installStudioFakes();
  ClipLayer.tellsPictures = false;
  clip = await fakes.file('clip', { sec: 6, soundSec: 6 });
  canvas = document.createElement('canvas');
  stage = document.body.appendChild(document.createElement('div'));
  events = { onTime: vi.fn(), onPlaying: vi.fn(), onInterrupted: vi.fn(), onBroken: vi.fn() };
  engine = new StudioEngine(canvas, stage, events);
});

afterEach(() => {
  engine.dispose();
  fakes.restore();
  document.body.innerHTML = '';
  Reflect.deleteProperty(document, 'hidden');
  Reflect.deleteProperty(navigator, 'mediaDevices');
  Reflect.deleteProperty(navigator, 'audioSession');
  vi.restoreAllMocks();
});

describe('Video Studio regression: false corruption & missing-video errors', () => {
  it('recording two consecutive voiceovers (with iOS audioSession glitches at t=0) never flags the clip damaged', async () => {
    const session = { type: 'playback' };
    Object.defineProperty(navigator, 'audioSession', { configurable: true, value: session });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => new FakeStream([new FakeTrack('audio')])),
      },
    });

    let project = await open();
    const decodeSpy = audio().decodeAudioData;
    decodeSpy.mockResolvedValueOnce(fakeBuffer(2.5)).mockResolvedValueOnce(fakeBuffer(2.0));

    // Voiceover #1: plays from 0 -> 2s, stops, adds voiceover, seeks back to 0 (sets ClipLayer.tellsPictures = true)
    const take1Promise = startVoiceover(engine, () => false);
    await fakes.advance(0.1);
    const take1 = (await take1Promise)!;
    await fakes.advance(2.0);
    engine.pause();
    const v1 = await take1.finish();
    project = addTrack(project, {
      id: 'voice-1',
      kind: 'sound',
      label: 'Voiceover',
      sourceId: v1.sourceId,
      sourceSec: v1.sourceSec,
      offset: v1.skipSec,
      start: take1.startSec,
      end: Math.min(mainRange(project).end, take1.startSec + v1.sourceSec - v1.skipSec),
      hidden: false,
      volume: 1,
    });
    engine.setProject(project);
    engine.seek(take1.startSec);
    await fakes.advance(0.8);
    expect(ClipLayer.tellsPictures).toBe(true);
    expect(events.onBroken).not.toHaveBeenCalled();

    // Simulate two transient iOS decoder errors at t=0 while switching audioSession between voiceovers
    const videoEl = last(fakes.playersOf('clip')) as HTMLVideoElement;
    // Simulate spec-compliant browser where assigning currentTime = 0 when already at 0 does NOT fire 'seeked'
    const desc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!;
    Object.defineProperty(videoEl, 'currentTime', {
      configurable: true,
      get: () => desc.get!.call(videoEl),
      set: (val: number) => {
        if (Math.abs(val - (desc.get!.call(videoEl) as number)) < 0.005 && videoEl.readyState >= 2) return;
        desc.set!.call(videoEl, val);
      },
    });

    // Voiceover #2: start, play, finish, seek back to 0
    const take2Promise = startVoiceover(engine, () => false);
    await fakes.advance(0.1);
    const take2 = (await take2Promise)!;
    // Simulate iOS momentarily pausing <video> during audioSession play-and-record switch
    videoEl.pause();
    await fakes.advance(1.8);
    engine.pause();
    const v2 = await take2.finish();
    project = addTrack(project, {
      id: 'voice-2',
      kind: 'sound',
      label: 'Voiceover',
      sourceId: v2.sourceId,
      sourceSec: v2.sourceSec,
      offset: v2.skipSec,
      start: take2.startSec,
      end: Math.min(mainRange(project).end, take2.startSec + v2.sourceSec - v2.skipSec),
      hidden: false,
      volume: 1,
    });
    engine.setProject(project);
    engine.seek(take2.startSec);
    await fakes.advance(1.0);

    expect(events.onBroken).not.toHaveBeenCalled();

    // Export succeeds cleanly with both voiceovers included
    const run = await finish(make());
    expect(run.problem).toBeUndefined();
    expect(run.video).toBeDefined();
    expect(run.video!.durationSec).toBeCloseTo(6);
    expect(events.onBroken).not.toHaveBeenCalled();
  });

  it('recording an overlay video (backgrounding for native camera + occluded inactive overlay) never flags either clip damaged', async () => {
    const project = await open();
    // Play and seek back so ClipLayer.tellsPictures is true (realistic mid-edit state)
    void engine.play();
    await fakes.advance(1.5);
    engine.seek(0);
    await fakes.advance(0.2);
    expect(ClipLayer.tellsPictures).toBe(true);

    // User taps "Photo or clip on top" -> iOS opens native camera (page goes hidden for 7 seconds)
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));

    // Simulate iOS evicting the backgrounded main <video> decoder while native camera holds hardware
    const mainVideo = last(fakes.playersOf('clip')) as HTMLVideoElement;
    Object.defineProperty(mainVideo, 'error', { configurable: true, get: () => ({ code: 3 }) });
    mainVideo.dispatchEvent(new Event('error'));

    // Wait 7 seconds (> LAND_MS=5s) while in native camera
    await fakes.advance(7);
    expect(events.onBroken).not.toHaveBeenCalled();

    // User taps "Use Video" -> returns to Bits Studio, decoder recovers cleanly
    Reflect.deleteProperty(mainVideo, 'error');
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new Event('visibilitychange'));
    await fakes.advance(0.2);

    // Add the newly recorded overlay clip later on the timeline (inactive at t=0)
    const overlayFile = await fakes.file('overlay', { sec: 4, soundSec: 4 });
    const added = (await settled(engine.addPicture(overlayFile))) as { sourceId: string; sourceSec: number };
    const withOverlay = addTrack(project, {
      id: 'ov-1',
      kind: 'overlay',
      label: 'Clip',
      sourceId: added.sourceId,
      sourceSec: added.sourceSec,
      offset: 0,
      start: 2,
      end: 6,
      hidden: false,
    });
    engine.setProject(withOverlay);

    // Wait 6 seconds paused at t=0: inactive overlay must NOT time out and report damaged
    await fakes.advance(6);
    expect(events.onBroken).not.toHaveBeenCalled();

    // Export finishes cleanly with the overlay included
    const run = await finish(make());
    expect(run.problem).toBeUndefined();
    expect(run.video).toBeDefined();
    expect(events.onBroken).not.toHaveBeenCalled();
  });

  it('deleting all audio tracks exports cleanly even when the browser records no audio packets', async () => {
    const project = await open();
    const sound = project.tracks.find((t) => t.kind === 'sound')!;
    const silentProject = removeTrack(project, sound.id);
    expect(soundCues(silentProject, 0)).toEqual([]);
    engine.setProject(silentProject);
    await fakes.advance(0.5);

    // Simulate iOS Safari MediaRecorder omitting the silent audio track when no sound is playing
    FakeRecorder.spoil = (c) => ({ ...c, soundSec: 0 });
    const run = await finish(make());
    expect(run.problem).toBeUndefined();
    expect(run.video).toBeDefined();
    expect(run.video!.durationSec).toBeCloseTo(6);
    const inside = await measure(new Uint8Array(await run.video!.file.arrayBuffer()));
    expect(inside.picture!.to).toBeCloseTo(6, 0);
    expect(events.onBroken).not.toHaveBeenCalled();

    // Still catches genuinely missing video frames even in a silent edit!
    FakeRecorder.spoil = () => ({ frames: [], soundSec: 0 });
    const brokenRun = await finish(make());
    expect(brokenRun.problem).toBe('incomplete');
  });

  it('deleting a file-backed sound track immediately disposes its decoder so it can never blame the main clip', async () => {
    audio().decodeAudioData.mockRejectedValue(new Error('no'));
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe');

    const project = await open();
    void engine.play();
    await fakes.advance(0.5);
    // Main video + FileVoice video = 2 elements for 'clip'
    expect(fakes.playersOf('clip')).toHaveLength(2);

    const sound = project.tracks.find((t) => t.kind === 'sound')!;
    engine.setProject(removeTrack(project, sound.id));
    await fakes.advance(0.2);

    // Deleted audio track's FileVoice must be disposed (only the main <video> remains)
    expect(fakes.playersOf('clip')).toHaveLength(1);
    expect(events.onBroken).not.toHaveBeenCalled();
  });

  it('deleting an overlay video or hiding it never breaks preview or export', async () => {
    const project = await open();
    const overlayFile = await fakes.file('overlay', { sec: 4, soundSec: 4 });
    const added = (await settled(engine.addPicture(overlayFile))) as { sourceId: string; sourceSec: number };
    const withOverlay = addTrack(project, {
      id: 'ov-del',
      kind: 'overlay',
      label: 'Clip',
      sourceId: added.sourceId,
      sourceSec: added.sourceSec,
      offset: 0,
      start: 0,
      end: 4,
      hidden: false,
    });
    engine.setProject(withOverlay);
    await fakes.advance(0.3);
    expect(fakes.playersOf('overlay')).toHaveLength(1);

    // Hiding overlay does not block export
    engine.setProject(updateTrack(withOverlay, 'ov-del', { hidden: true }));
    const hiddenRun = await finish(make());
    expect(hiddenRun.problem).toBeUndefined();
    expect(hiddenRun.video).toBeDefined();

    // Deleting overlay disposes its <video> and exports cleanly
    engine.setProject(removeTrack(withOverlay, 'ov-del'));
    await fakes.advance(0.2);
    expect(fakes.playersOf('overlay')).toHaveLength(0);
    const delRun = await finish(make());
    expect(delRun.problem).toBeUndefined();
    expect(delRun.video).toBeDefined();
    expect(events.onBroken).not.toHaveBeenCalled();
  });

  it('deleting Clip 1 of a 2-clip edit rebases Clip 2, its sound, and voiceovers cleanly to 0 and exports', async () => {
    let project = await open();
    const clip2File = await fakes.file('clip2', { sec: 5, soundSec: 5 });
    const added = (await settled(engine.addMainClip(clip2File))) as {
      sourceId: string;
      durationSec: number;
      soundSec: number;
      soundLost: boolean;
    };
    project = appendMainClip(project, added).project;
    // Add a voiceover over Clip 2 (at 7..10s)
    audio().decodeAudioData.mockResolvedValueOnce(fakeBuffer(3));
    const voice = await engine.addVoice(new Blob(['v'], { type: 'audio/mp4' }));
    project = addTrack(project, {
      id: 'vo-clip2',
      kind: 'sound',
      label: 'Voiceover',
      sourceId: voice.sourceId,
      sourceSec: voice.sourceSec,
      offset: 0,
      start: 7,
      end: 10,
      hidden: false,
      volume: 1,
    });
    engine.setProject(project);
    await fakes.advance(0.2);

    // Delete Clip 1 (leaving Clip 2 as the sole main clip)
    const clip1Id = mainTracks(project)[0].id;
    const afterDelete = removeTrack(project, clip1Id);

    expect(mainTracks(afterDelete)).toHaveLength(1);
    expect(mainTrack(afterDelete)).toMatchObject({ start: 0, end: 5, offset: 0 });
    expect(mainRange(afterDelete)).toEqual({ start: 0, end: 5 });
    expect(laneSec(afterDelete)).toBe(5);
    expect(finishedSec(afterDelete)).toBe(5);
    // Linked Sound 2 and Voiceover both shifted cleanly into [0..5]
    const cues = soundCues(afterDelete, 0);
    expect(cues).toHaveLength(2);
    expect(cues[0]).toMatchObject({ sourceId: added.sourceId, at: 0, duration: 5 });
    expect(cues[1]).toMatchObject({ sourceId: voice.sourceId, at: 1, duration: 3 });

    // Trimming the remaining clip still works cleanly
    const trimmed = trimTrack(afterDelete, mainTrack(afterDelete).id, 'end', 3);
    expect(finishedSec(trimmed)).toBe(3);

    engine.setProject(afterDelete);
    await fakes.advance(0.2);
    expect(fakes.playersOf('clip')).toHaveLength(0);
    expect(fakes.playersOf('clip2')).toHaveLength(1);

    const run = await finish(make());
    expect(run.problem).toBeUndefined();
    expect(run.video).toBeDefined();
    expect(run.video!.durationSec).toBeCloseTo(5);
    expect(events.onBroken).not.toHaveBeenCalled();
  });

  it('does not falsely flag a healthy clip as damaged when Safari stops firing rVFC on paused seeks', async () => {
    await open();
    // Trigger ClipLayer.tellsPictures = true on a normal seek
    engine.seek(3);
    await fakes.advance(0.2);
    expect(ClipLayer.tellsPictures).toBe(true);

    // Now simulate Safari stopping requestVideoFrameCallback on occluded paused seeks
    fakes.neverReportsFrames();
    engine.seek(0);
    await fakes.advance(2);

    expect(events.onBroken).not.toHaveBeenCalled();
    const run = await finish(make());
    expect(run.problem).toBeUndefined();
    expect(run.video).toBeDefined();
  });
});
