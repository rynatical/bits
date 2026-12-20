// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClipSound } from '../../src/studio/clipSound.ts';
import { EngineEvents, FinishedVideo, MakeError, RefusedFile, StudioEngine } from '../../src/studio/engine.ts';
import { ClipLayer } from '../../src/studio/media.ts';
import { makeSmaller } from '../../src/studio/makeSmaller.ts';
import { addTrack, cutAtBreak, mainTrack, StudioProject, trimTrack, updateTrack } from '../../src/studio/timeline.ts';
import { verifyMediaAuthenticity } from '../../src/utils/mediaAuth.ts';
import { FakeAudioContext, fakeBuffer, FakeRecorder, installStudioFakes, paintingOf, VideoFile } from './fakeStudio.ts';
import { box, bytesOf, hugeFile } from './hugeFile.ts';
import { measure } from './recordedFile.ts';

// Everything here is the real studio. Only the phone is stood in for: its videos, sound, canvas and recorder.
const tidy = vi.hoisted(() => ({ loaded: false }));
vi.mock('../../src/studio/tidyFile.ts', async (original) => {
  tidy.loaded = true;
  return original();
});
const copier = vi.hoisted(() => ({ copy: null as null | ((file: Blob) => Promise<unknown>) }));
vi.mock('../../src/studio/clipSound.ts', async (original) => {
  const real = await original<typeof import('../../src/studio/clipSound.ts')>();
  return { ...real, copySoundOut: (file: Blob) => (copier.copy ?? real.copySoundOut)(file) };
});
/** The clip's sound as the copier gives it. */
const copied = (over: Partial<ClipSound> = {}): unknown => ({ kind: 'copy', file: new Blob(['sound']), startSec: 0, sec: 12, packedSec: 12, codec: 'mp4a.40.2', ...over });

const PHONE = bytesOf(box('ftyp', 'qt  ', 4), box('moov', 'com.apple.quicktime.make Apple'));
const download = new File([box('ftyp', 'isom', 4) as BlobPart], 'download', { type: 'video/mp4' });
let fakes: ReturnType<typeof installStudioFakes>;
let clip: File;
let canvas: HTMLCanvasElement;
let engine: StudioEngine;
let events: { [K in keyof EngineEvents]-?: ReturnType<typeof vi.fn> };
const audio = () => FakeAudioContext.last;
const last = <T,>(list: T[]): T => list[list.length - 1];
/** The second of the clip that the preview shows. */
const clipShown = (name = 'clip') => Number(paintingOf(canvas).frame.shows.find((s) => s.startsWith(`${name}@`))?.split('@')[1]);
const player = () => last(fakes.playersOf('clip')) as HTMLVideoElement;
/** How loud the last sound that was started is at the speaker. */
const loudness = (n = audio().played.length - 1) => audio().played[n].node.loudnessAt(audio().destination);
type Content = Parameters<typeof FakeRecorder.spoil>[0];
const ALWAYS = { hidden: false, sourceSec: Infinity, offset: 0 };

/** Waits for something that reads or writes files, and gives its result or its error. */
async function settled<T>(work: Promise<T>): Promise<T | Error> {
  let result: { is: T | Error } | undefined;
  work.then((is) => (result = { is }), (is) => (result = { is }));
  await fakes.until(() => result);
  return result!.is;
}
async function open(file: File = clip): Promise<StudioProject> {
  const opened = await settled(engine.open(file));
  if (opened instanceof Error) throw opened;
  await fakes.advance(0.1);
  return opened;
}
/** A clip of another kind than usual. */
const openKind = async (kind: Partial<VideoFile>) => open((clip = await fakes.file('clip', kind)));

/** Starts making the file; the result or error is collected as it comes. */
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
/** Runs until the file is there, or why it is not. */
async function finish<T extends { video?: FinishedVideo; problem?: string }>(run: T) {
  await fakes.until(() => run.video || run.problem);
  return run;
}
/** What really is in the finished file. */
const measured = async (video: FinishedVideo) => measure(new Uint8Array(await video.file.arrayBuffer()));
/** What was recorded, from the first second to the last. */
const recorded = () => last(FakeRecorder.all).take;
const recordedAt = (sec: number) => recorded().frames.filter((f) => f.at <= sec + 0.001).at(-1)!;

beforeEach(async () => {
  fakes = installStudioFakes();
  copier.copy = null;
  clip = await fakes.file('clip');
  canvas = document.createElement('canvas');
  events = { onTime: vi.fn(), onPlaying: vi.fn(), onInterrupted: vi.fn(), onBroken: vi.fn() };
  engine = new StudioEngine(canvas, document.body.appendChild(document.createElement('div')), events);
});
afterEach(() => {
  engine.dispose();
  fakes.restore();
  document.body.innerHTML = '';
  Reflect.deleteProperty(document, 'hidden');
  vi.restoreAllMocks();
});

describe('the preview', () => {
  it('loads what finishing a video needs at once, in case the connection is gone by then', async () => {
    expect(tidy.loaded).toBe(false);
    await open();
    await fakes.until(() => tidy.loaded);
  });

  it("takes the clip's shape and sound", async () => {
    const project = await open();
    expect([canvas.width, canvas.height]).toEqual([720, 1280]);
    expect(project.tracks.map((t) => [t.kind, t.end])).toEqual([['main', 12], ['sound', 12]]);
    expect(paintingOf(canvas).frame.shows).toEqual(['clip@0.00']);
  });

  it('opens a clip without sound as just the clip', async () => {
    expect((await openKind({ soundSec: 0 })).tracks.map((t) => t.kind)).toEqual(['main']);
    expect(engine.soundLost).toBe(false);
  });

  it('refuses a file that is neither from a phone camera nor from bits, as the clip and on top of it', async () => {
    const opening = await settled(engine.open(download));
    expect(opening).toBeInstanceOf(RefusedFile);
    expect((opening as Error).message).toMatch(/phone camera/);

    await open();
    const screenshot = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'shot.png', { type: 'image/png' });
    for (const file of [download, screenshot]) expect(await settled(engine.addPicture(file))).toBeInstanceOf(RefusedFile);
  });

  it('refuses a clip on top that is too long for a phone, in plain words', async () => {
    await open();
    const long = await settled(engine.addPicture(await fakes.file('long', { sec: 6 * 60, fps: 1, soundSec: 0 })));
    expect((long as Error).message).toMatch(/up to 5 minutes/);
  });

  it('keeps the sound of a very large clip, without reading the file whole', async () => {
    await fakes.file('IMG_0001.MOV', { sec: 240, fps: 1, soundSec: 0 });
    const { file, seen } = hugeFile(450 * 1024 * 1024, PHONE, undefined, 'video/mp4');
    copier.copy = async () => copied({ sec: 240, packedSec: 240 });
    audio().decodeAudioData.mockResolvedValue(fakeBuffer(240));
    expect((await open(file)).tracks.map((t) => [t.kind, t.end])).toEqual([['main', 30], ['sound', 240]]);
    expect(seen.bytes).toBeLessThan(2 * 1024 * 1024);
  });

  it('keeps the sound in step when it begins later than the picture, or has a lead-in', async () => {
    copier.copy = async () => copied({ startSec: 0.5 });
    audio().decodeAudioData.mockResolvedValue(fakeBuffer(12));
    await open();
    void engine.play();
    await fakes.advance(0.2);
    const [late] = audio().played;
    expect(late).toMatchObject({ offset: 0, duration: 11.5 });
    expect(late.when - audio().currentTime).toBeCloseTo(0.5 - clipShown(), 1);

    engine.pause();
    engine.seek(4);
    void engine.play();
    await fakes.advance(0.2);
    expect(audio().played[1].offset).toBeCloseTo(3.5, 1);
    expect(audio().played[1].duration).toBeCloseTo(8, 1);
  });

  it('notices when the browser has already left out the lead-in of the sound', async () => {
    copier.copy = async () => copied({ startSec: -0.044, sec: 12.044 });
    audio().decodeAudioData.mockResolvedValue(fakeBuffer(12)); // without the lead-in
    await open();
    void engine.play();
    await fakes.advance(0.2);
    expect(audio().played[0].offset).toBeLessThan(0.03);
  });

  it('plays the sound from the file when it cannot be unpacked but can be played', async () => {
    audio().decodeAudioData.mockRejectedValue(new Error('no'));
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe');
    expect((await open()).tracks.map((t) => t.kind)).toEqual(['main', 'sound']);
    expect(engine.soundLost).toBe(false);
  });

  it('says so when a clip has sound this phone cannot play, instead of dropping it silently', async () => {
    copier.copy = async () => ({ kind: 'other', codec: 'dtsc' });
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('');
    expect((await open()).tracks.map((t) => t.kind)).toEqual(['main']);
    expect(engine.soundLost).toBe(true);
  });

  it('still opens a small clip with its sound when the copier is not there', async () => {
    copier.copy = async () => Promise.reject(new Error('offline'));
    expect((await open()).tracks.map((t) => t.kind)).toEqual(['main', 'sound']);
    expect(audio().decodeAudioData).toHaveBeenCalledTimes(1);
  });

  it('runs picture, sound and position on one clock, and starts over at the end', async () => {
    const project = await open();
    engine.setProject(trimTrack(trimTrack(project, mainTrack(project).id, 'start', 2), mainTrack(project).id, 'end', 5));
    engine.seek(2);
    await fakes.advance(0.1);
    void engine.play();
    await fakes.advance(1);
    expect(audio().played).toHaveLength(1);
    expect(audio().played[0].offset).toBeCloseTo(2, 1);
    expect(audio().played[0].duration).toBeCloseTo(3, 1);
    expect(loudness()).toBe(1);
    expect(events.onTime.mock.lastCall![0]).toBeCloseTo(3, 0);
    expect(clipShown()).toBeCloseTo(3, 0);
    await fakes.advance(2.5);
    expect(audio().played).toHaveLength(2);
    expect(engine.playing).toBe(true);
    expect(clipShown()).toBeLessThan(3);
  });

  it('waits with the picture when the sound is held up, so they are seen and heard together', async () => {
    await open();
    void engine.play();
    await fakes.advance(2);
    await fakes.stall(0.3);
    await fakes.advance(5); // a video is brought back gently, it does not jump
    expect(clipShown()).toBeCloseTo(audio().currentTime - audio().played[0].when, 1);
  });

  it('brings a video that runs a little too fast or too slow back into step', async () => {
    for (const speed of [1.02, 0.98]) {
      const project = await openKind({ sec: 30, speed });
      engine.setProject(trimTrack(project, mainTrack(project).id, 'end', 30));
      void engine.play();
      await fakes.advance(12);
      const off: number[] = [];
      for (let i = 0; i < 20; i++) {
        await fakes.advance(0.1);
        off.push(clipShown() - (audio().currentTime - last(audio().played).when + last(audio().played).offset));
      }
      expect(Math.max(...off.map(Math.abs))).toBeLessThan(0.08);
      engine.pause();
    }
  });

  it('is heard the moment a sound is muted, moved or turned down while it plays', async () => {
    const project = await open();
    void engine.play();
    await fakes.advance(1);
    const sound = project.tracks[1].id;
    engine.setProject(updateTrack(project, sound, { volume: 0.3 }));
    expect(audio().played).toHaveLength(1);
    expect(loudness()).toBeCloseTo(0.3);
    engine.setProject(updateTrack(project, sound, { hidden: true }));
    expect(audio().played).toHaveLength(1);
    expect(audio().played[0].stoppedAt).toBeCloseTo(audio().currentTime, 1);
  });

  it('plays a sound that was turned down before, at that volume', async () => {
    const project = await open();
    engine.setProject(updateTrack(project, project.tracks[1].id, { volume: 0.3 }));
    void engine.play();
    await fakes.advance(0.5);
    expect(loudness()).toBeCloseTo(0.3);
  });

  it('shows the light that was chosen, on the clip and what lies on it', async () => {
    const project = await open();
    const before = paintingOf(canvas).frame.light;
    for (const [light, shown] of [[{ brightness: 40 }, before * 1.4], [{ brightness: -40 }, before * 0.6], [{ brightness: 20, contrast: 40 }, (before * 1.2 - 0.5) * 1.4 + 0.5]] as const) {
      engine.setProject({ ...project, contrast: 0, ...light });
      await fakes.advance(0.1);
      expect(paintingOf(canvas).frame.light).toBeCloseTo(shown, 2);
    }
  });

  it('keeps the last picture while a video has none to show', async () => {
    await openKind({ jumpMs: 200 });
    await fakes.advance(0.5);
    const { all } = paintingOf(canvas);
    const before = all.length;
    expect(before).toBeGreaterThan(0);
    engine.seek(4);
    await fakes.advance(0.1);
    expect(all).toHaveLength(before);
    await fakes.advance(0.3);
    expect(clipShown()).toBeCloseTo(4, 1);
  });

  it('stops when the phone takes the sound away', async () => {
    await open();
    void engine.play();
    await fakes.advance(0.5);
    audio().interrupt();
    expect(engine.playing).toBe(false);
    expect(events.onInterrupted).toHaveBeenCalled();
  });
});

describe('the finished file', () => {
  it('records exactly the kept part, once, with a poster and the bits signature', async () => {
    const project = await open();
    let edit = trimTrack(project, mainTrack(project).id, 'start', 2);
    edit = trimTrack(edit, mainTrack(project).id, 'end', 6);
    edit = addTrack(edit, { ...ALWAYS, id: 't', kind: 'text', label: 'Text', start: 3, end: 4, text: 'Hello', textY: 50 });
    engine.setProject(edit);
    engine.seek(5);
    await fakes.advance(0.1);

    const run = make();
    await fakes.advance(0.5);
    expect(audio().speaker).toBe(0);
    await finish(run);

    expect(run.problem).toBeUndefined();
    expect(run.video!.durationSec).toBeCloseTo(4);
    expect(atob(run.video!.posterUrl.split(',')[1])).toContain('clip@2.00');
    expect(run.video!.file.type).toBe('video/mp4');
    expect(await verifyMediaAuthenticity(run.video!.file as File)).toMatchObject({ ok: true, source: 'bits-draft' });
    const { picture, sound } = await measured(run.video!);
    expect([picture!.from, sound!.from]).toEqual([0, 0]);
    expect(Math.abs(picture!.to - 4)).toBeLessThan(0.2);
    expect(Math.abs(sound!.to - 4)).toBeLessThan(0.2);

    // What is in it, when, and how loud
    expect(FakeRecorder.all).toHaveLength(1);
    for (const at of [0.2, 1.8, 3.8]) expect(Number(/clip@([\d.]+)/.exec(recordedAt(at).shows.join())![1])).toBeCloseTo(2 + at, 0);
    expect([0.8, 1.2, 1.8, 2.2].map((at) => recordedAt(at).shows.includes('text:Hello'))).toEqual([false, true, true, false]);
    expect(recorded().sounds).toHaveLength(1);
    expect(recorded().sounds[0]).toMatchObject({ offset: expect.closeTo(2, 1), duration: expect.closeTo(4, 1), volume: 1 });
    expect(run.progress).toEqual([...run.progress].sort((a, b) => a - b));
    expect(last(run.progress)).toBe(1);

    // afterwards the preview is as it was, and nothing keeps recording
    expect(audio().speaker).toBe(1);
    expect(events.onTime.mock.lastCall![0]).toBe(5);
    const { stream } = FakeRecorder.all[0];
    expect((stream.getTracks() as { readyState: string }[]).map((t) => t.readyState)).toEqual(['ended', 'ended']);
  });

  it('has the light and the volume that were chosen', async () => {
    const project = await open();
    const edit = trimTrack(project, mainTrack(project).id, 'end', 2);
    engine.setProject({ ...updateTrack(edit, project.tracks[1].id, { volume: 0.25 }), brightness: -40 });
    expect((await finish(make())).problem).toBeUndefined();
    expect(recordedAt(1).light).toBeCloseTo(0.3, 2);
    expect(recorded().sounds.map((s) => s.volume)).toEqual([0.25]);
  });

  it('begins with a real picture, not with an empty one', async () => {
    await open();
    await finish(make());
    expect(recorded().frames[0].shows).toEqual(['clip@0.00']);
  });

  // Recorders stamp pictures by the time of day, but count sound by samples: sound that was held up
  // leaves no gap in the file, so the pictures may not wait for it.
  it('keeps picture and sound together in the file when the phone holds the sound up', async () => {
    await open();
    const run = make();
    await fakes.advance(1);
    await fakes.stall(0.2);
    expect(run.video).toBeUndefined();
    await finish(run);
    expect(run.video!.durationSec).toBe(12);
    for (const at of [6, 11]) expect(Number(recordedAt(at).shows[0].split('@')[1])).toBeCloseTo(at, 0);
    const { picture, sound } = await measured(run.video!);
    expect(Math.abs(picture!.to - sound!.to)).toBeLessThan(0.2);
  });

  it('stops everything when cancelled, and can be made again', async () => {
    await open();
    const run = make();
    await fakes.advance(2);
    run.abort.abort();
    await fakes.settle();
    expect(run.problem).toBe('cancelled');
    expect(FakeRecorder.all[0].state).toBe('inactive');
    expect(engine.playing).toBe(false);
    expect(audio().played[0].stoppedAt).toBeDefined();

    const again = await finish(make());
    expect(again.video!.durationSec).toBe(12);
  });

  it('gives up rather than keep a torn file when bits leaves the screen or loses the sound', async () => {
    await open();
    const left = make();
    await fakes.advance(1);
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await fakes.settle();
    expect(left.problem).toBe('left');
    expect(left.video).toBeUndefined();

    const call = make();
    await fakes.advance(1);
    audio().interrupt();
    await fakes.settle();
    expect(call.problem).toBe('left');

    const silent = make(); // the sound does not come back
    await fakes.advance(2);
    expect(silent.problem).toBe('sound');
  });

  it('lets go of everything when the studio closes, also in the middle', async () => {
    await open();
    const run = make();
    await fakes.advance(1);
    engine.dispose();
    await fakes.settle();
    expect(run.problem).toBe('cancelled');
    expect(audio().close).toHaveBeenCalled();
    expect(fakes.playersOf('clip')).toEqual([]);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:clip');
    expect(FakeRecorder.all.every((r) => r.state === 'inactive')).toBe(true);
  });
});

describe('a clip that is damaged from its fifth second on', () => {
  const damaged = (breaksHow: VideoFile['breaksHow']) => openKind({ breaksAt: 5, breaksHow });
  const said = () => events.onBroken.mock.calls.map(([part]) => part);
  const spotted = async () => {
    await fakes.until(() => said().length);
    expect(said()).toHaveLength(1);
    expect(said()[0].goodSec).toBeGreaterThan(4.6);
    expect(said()[0].goodSec).toBeLessThanOrEqual(5);
    return said()[0];
  };

  // Damaged sound makes Chrome report an error. Damaged pictures do not: it plays on with the last good one.
  describe.each(['error', 'freeze', 'hang'] as const)('where the browser meets it with: %s', (how) => {
    it('stops playing there and says where, and what came before still works', async () => {
      const project = await damaged(how);
      void engine.play();
      expect(await spotted()).toMatchObject({ trackId: mainTrack(project).id });
      expect(engine.playing).toBe(false);
      engine.seek(2);
      await fakes.advance(1);
      expect(clipShown()).toBeCloseTo(2, 1);
      await fakes.advance(5);
      expect(said()).toHaveLength(1);
    });

    it('says where when the damaged part is scrubbed to', async () => {
      await damaged(how);
      engine.seek(2);
      await fakes.advance(0.5);
      engine.seek(9);
      await spotted();
      await fakes.advance(1);
      expect(clipShown()).toBeGreaterThan(4);
      expect(clipShown()).toBeLessThan(5);
    });

    it('makes no video of it, whatever was done before, and a whole one once it is cut there', async () => {
      const project = await damaged(how);
      const run = await finish(make());
      expect(run.video).toBeUndefined();
      expect(run.problem).toBe('broken');
      expect(run.broken!.goodSec).toBeCloseTo(4.9, 0);

      const again = await finish(make()); // known by now, so it takes no time
      expect(again.problem).toBe('broken');
      expect(FakeRecorder.all).toHaveLength(1);

      engine.setProject(cutAtBreak(project, run.broken!));
      const cut = await finish(make());
      expect(cut.problem).toBeUndefined();
      const { picture, sound } = await measured(cut.video!);
      expect(cut.video!.durationSec).toBeGreaterThan(4.5);
      expect(Math.abs(picture!.to - cut.video!.durationSec)).toBeLessThan(0.2);
      expect(Math.abs(sound!.to - cut.video!.durationSec)).toBeLessThan(0.2);
    });
  });

  it('is fine as long as only the good part is used', async () => {
    const project = await damaged('error');
    engine.setProject(trimTrack(project, mainTrack(project).id, 'end', 4));
    expect((await finish(make())).video?.durationSec).toBe(4);
    expect(said()).toHaveLength(0);
  });

  it.each(['error', 'freeze'] as const)('is noticed on top of another clip as well (%s)', async (breaksHow) => {
    const project = await open();
    const layer = (await settled(engine.addPicture(await fakes.file('layer', { breaksAt: 5, breaksHow })))) as { sourceId: string; sourceSec: number };
    engine.setProject(addTrack(project, { ...ALWAYS, ...layer, id: 'top', kind: 'overlay', label: 'Clip', start: 1, end: 9 }));
    const run = await finish(make());
    expect(run).toMatchObject({ problem: 'broken', video: undefined, broken: { trackId: 'top' } });
    expect(run.broken!.goodSec).toBeCloseTo(4.9, 0);
  });

  it('is told from a decoder that only stumbled', async () => {
    await openKind({ glitchesAt: 5 });
    void engine.play();
    await fakes.advance(8);
    expect(engine.playing).toBe(true);
    expect(clipShown()).toBeGreaterThan(7);
    expect(said()).toHaveLength(0);

    engine.dispose();
    engine = new StudioEngine(canvas, document.body.appendChild(document.createElement('div')), events);
    await openKind({ glitchesAt: 5 });
    const run = await finish(make()); // but the file would have a hole there
    expect(run).toMatchObject({ problem: 'failed', video: undefined });
  });

  it('is told from a clip with few pictures', async () => {
    await openKind({ fps: 0.25 });
    void engine.play();
    await fakes.advance(11);
    engine.seek(7);
    await fakes.advance(3);
    expect(said()).toHaveLength(0);
    expect((await finish(make())).video).toBeDefined();
  });

  it('is not suspected in browsers that never say which picture they show', async () => {
    fakes.neverReportsFrames();
    ClipLayer.tellsPictures = false;
    await open();
    void engine.play();
    await fakes.advance(6);
    engine.seek(9);
    await fakes.advance(3);
    expect(said()).toHaveLength(0);
    expect((await finish(make())).video).toBeDefined();
  });

  it('says when nothing of it can be read any more', async () => {
    await open();
    const gone = await settled(openKind({ breaksAt: 0, breaksHow: 'error' }));
    expect(gone).toBeInstanceOf(Error);
  });
});

describe('a file that has no more after its seventh second, though its index promises twelve', () => {
  const said = () => events.onBroken.mock.calls.map(([part]) => part);
  const isAboutSeven = (sec: number) => {
    expect(sec).toBeGreaterThan(6.5);
    expect(sec).toBeLessThanOrEqual(7);
  };

  it('stops the preview there and says where, instead of beginning again', async () => {
    const project = await openKind({ stopsAt: 7 });
    void engine.play();
    await fakes.until(() => said().length);
    expect(said()[0].trackId).toBe(mainTrack(project).id);
    isAboutSeven(said()[0].goodSec);
    expect(engine.playing).toBe(false);
    expect(paintingOf(canvas).all.slice(-60)).not.toContain('clip@0.00');
  });

  it('says where when the part that is missing is scrubbed to', async () => {
    await openKind({ stopsAt: 7 });
    engine.seek(10);
    await fakes.until(() => said().length);
    isAboutSeven(said()[0].goodSec);
  });

  it('makes no video of it, and a whole one once it is cut there', async () => {
    const project = await openKind({ stopsAt: 7 });
    const run = await finish(make());
    expect(run).toMatchObject({ problem: 'broken', video: undefined });
    isAboutSeven(run.broken!.goodSec);
    engine.setProject(cutAtBreak(project, run.broken!));
    const cut = await finish(make());
    const { picture, sound } = await measured(cut.video!);
    expect(picture!.to).toBeCloseTo(cut.video!.durationSec, 0);
    expect(sound!.to).toBeCloseTo(cut.video!.durationSec, 0);
  });

  it('is noticed on top of another clip too', async () => {
    const project = await open();
    const layer = (await settled(engine.addPicture(await fakes.file('layer', { stopsAt: 5 })))) as { sourceId: string; sourceSec: number };
    engine.setProject(addTrack(project, { ...ALWAYS, ...layer, id: 'top', kind: 'overlay', label: 'Clip', start: 1, end: 11 }));
    const run = await finish(make());
    expect(run).toMatchObject({ problem: 'broken', video: undefined, broken: { trackId: 'top' } });
    expect(run.broken!.goodSec).toBeGreaterThan(4.5);
    expect(run.broken!.goodSec).toBeLessThanOrEqual(5);
  });

  it('stops without beginning again when played from the missing part', async () => {
    const project = await openKind({ stopsAt: 7 });
    engine.seek(3);
    await fakes.advance(0.2);
    const before = paintingOf(canvas).all.length;
    engine.seek(10);
    void engine.play();
    await fakes.until(() => said().length);
    expect(said()[0].trackId).toBe(mainTrack(project).id);
    isAboutSeven(said()[0].goodSec);
    expect(engine.playing).toBe(false);
    expect(paintingOf(canvas).all.slice(before)).not.toContain('clip@0.00');
  });

  it('is not suspected when only the last moment is missing, and the last picture stays', async () => {
    await openKind({ stopsAt: 11.7 });
    const run = await finish(make());
    expect(run.video).toBeDefined();
    const seconds = recorded().frames.filter((f) => f.at > 11.5).map((f) => Number(f.shows[0].split('@')[1]));
    expect(Math.min(...seconds)).toBeGreaterThan(11);
    expect(said()).toHaveLength(0);
  });

  it('is not suspected when scrubbed to the missing last moment, and does not begin again if played there', async () => {
    await openKind({ stopsAt: 11.7 });
    engine.seek(5);
    await fakes.advance(0.5);
    engine.seek(11.8);
    await fakes.advance(2);
    expect(said()).toHaveLength(0);
    const before = paintingOf(canvas).all.length;
    void engine.play();
    await fakes.advance(0.15);
    expect(paintingOf(canvas).all.slice(before)).not.toContain('clip@0.00');
    expect(said()).toHaveLength(0);
  });
});

describe('a recorded voice', () => {
  const voice = new Blob(['voice'], { type: 'audio/mp4' });
  it('is told from a microphone that gave nothing', async () => {
    await open();
    audio().decodeAudioData.mockResolvedValueOnce(fakeBuffer(3)).mockResolvedValueOnce(fakeBuffer(3, 0));
    expect(await engine.addVoice(voice)).toMatchObject({ sourceSec: 3, isSilent: false });
    expect(await engine.addVoice(voice)).toMatchObject({ isSilent: true });
  });
});

describe('a clip whose sound breaks off', () => {
  const playsFromFile = () => {
    audio().decodeAudioData.mockRejectedValue(new Error('no'));
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe');
  };

  it('is said at once when the rest could not be unpacked, and the sound ends there', async () => {
    audio().decodeAudioData.mockResolvedValue(fakeBuffer(6));
    const project = await open();
    const [main, sound] = project.tracks;
    expect(engine.broken).toEqual({ trackId: sound.id, goodSec: expect.closeTo(6, 1) });
    expect([main.end, sound.end]).toEqual([12, expect.closeTo(6, 1)]);
  });

  it('is said as a break of the whole clip when its pictures end there too', async () => {
    audio().decodeAudioData.mockResolvedValue(fakeBuffer(6));
    const project = await openKind({ breaksAt: 6 });
    expect(engine.broken!.trackId).toBe(mainTrack(project).id);
    expect(engine.broken!.goodSec).toBeGreaterThan(5.3);
    expect(engine.broken!.goodSec).toBeLessThan(6);
  });

  it('is not suspected because a lead-in is missing', async () => {
    await open();
    expect(engine.broken).toBeNull();
  });

  it('is noticed when it is played from the file, in the preview and while the video is made', async () => {
    playsFromFile();
    const project = await openKind({ breaksAt: 5 });
    void engine.play();
    await fakes.until(() => events.onBroken.mock.calls.length);
    expect(events.onBroken.mock.calls[0][0].trackId).toBe(mainTrack(project).id);
    expect(engine.playing).toBe(false);
    expect((await finish(make())).problem).toBe('broken');
  });

  it('does not keep a sound that plays from its file out of the finished video', async () => {
    playsFromFile();
    const project = await open();
    engine.setProject(updateTrack(project, project.tracks[1].id, { volume: 0.5 }));
    expect((await finish(make())).video).toBeDefined();
    expect(recorded().files).toEqual({ clip: 0.5 });
  });
});

describe('a file that did not turn out whole', () => {
  it.each([
    ['has no picture', (c: Content) => ({ ...c, frames: [] })],
    ['has no sound', (c: Content) => ({ ...c, soundSec: 0 })],
    ['loses its picture halfway', (c: Content) => ({ ...c, frames: c.frames.filter((t) => t < 5) })],
    ['loses its sound halfway', (c: Content) => ({ ...c, soundSec: 5 })],
    ['begins without a picture', (c: Content) => ({ ...c, frames: c.frames.filter((t) => t > 1) })],
    ['is empty', () => ({ frames: [], soundSec: 0 })],
  ])('is never handed over when it %s', async (_what, spoil) => {
    await open();
    FakeRecorder.spoil = spoil;
    const run = await finish(make());
    expect(run).toMatchObject({ video: undefined, problem: 'incomplete' });
    FakeRecorder.spoil = (c) => c;
    expect((await finish(make())).video).toBeDefined(); // the edit is still there
  });

  it('is not waited for when the recorder has given up long before the end', async () => {
    await open();
    const run = make();
    await fakes.advance(2);
    FakeRecorder.all[0].fail();
    await fakes.advance(0.2);
    expect(run).toMatchObject({ video: undefined, problem: 'failed' });
  });

  it('ends exactly where the edit ends', async () => {
    const project = await open();
    engine.setProject(trimTrack(project, mainTrack(project).id, 'end', 3));
    const { picture, sound } = await measured((await finish(make())).video!);
    expect(picture!.to).toBeLessThanOrEqual(3.001);
    expect(sound!.to).toBeLessThanOrEqual(3.001);
    expect(Math.min(picture!.to, sound!.to)).toBeGreaterThan(2.95);
  });

  it('shows nothing of what was cut off, though a video can be a moment ahead', async () => {
    const project = await openKind({ speed: 1.03 });
    for (const end of [2, 2.5, 3]) {
      engine.setProject(trimTrack(project, mainTrack(project).id, 'end', end));
      await finish(make());
      const seconds = recorded().frames.map((f) => Number(f.shows[0].split('@')[1]));
      expect(Math.max(...seconds)).toBeLessThan(end);
      expect(Math.max(...seconds)).toBeGreaterThan(end - 0.1);
    }
  });
});

describe('making a large video smaller', () => {
  const start = (goOnWithoutSound = vi.fn().mockResolvedValue(true)) => {
    const abort = new AbortController();
    const run = { abort, goOnWithoutSound, progress: [] as number[], video: undefined as FinishedVideo | undefined, problem: undefined as string | undefined };
    makeSmaller(clip, { signal: abort.signal, onProgress: (p) => run.progress.push(p), goOnWithoutSound })
      .then((video) => (run.video = video))
      .catch((err) => (run.problem = err instanceof MakeError ? err.problem : String(err)));
    return run;
  };
  const leftovers = () => document.body.childElementCount;

  it('makes the same video again, small enough, and cleans up', async () => {
    const before = leftovers();
    const run = start();
    expect(leftovers()).toBe(before + 1);
    await finish(run);
    expect(run.video).toMatchObject({ durationSec: 12, file: { type: 'video/mp4' } });
    expect(recorded().sounds).toEqual([expect.objectContaining({ duration: expect.closeTo(12, 1), volume: 1 })]);
    expect(last(run.progress)).toBe(1);
    expect(audio().close).toHaveBeenCalled();
    expect(leftovers()).toBe(before);
    expect(run.goOnWithoutSound).not.toHaveBeenCalled();
  });

  it.each([
    ['while the file opens', false],
    ['halfway', true],
  ])('stops at once when cancelled %s', async (_when, halfway) => {
    const before = leftovers();
    const run = start();
    if (halfway) await fakes.until(() => (last(run.progress) ?? 0) > 0.4);
    run.abort.abort();
    await fakes.settle();
    expect(run.problem).toBe('cancelled');
    expect(audio().close).toHaveBeenCalled();
    expect(FakeRecorder.all.every((r) => r.state === 'inactive')).toBe(true);
    expect(leftovers()).toBe(before);
  });

  it('asks before making a video without its sound', async () => {
    copier.copy = async () => ({ kind: 'other', codec: 'dtsc' });
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('');
    const no = await finish(start(vi.fn().mockResolvedValue(false)));
    expect(no.goOnWithoutSound).toHaveBeenCalledTimes(1);
    expect(no.problem).toBe('cancelled');
    expect(FakeRecorder.all).toHaveLength(0);

    expect((await finish(start())).video).toBeDefined();
  });
});
