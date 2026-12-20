// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClipSound } from '../../src/studio/clipSound.ts';
import { EngineEvents, FinishedVideo, MakeError, RefusedFile, StudioEngine } from '../../src/studio/engine.ts';
import { makeSmaller } from '../../src/studio/makeSmaller.ts';
import { addTrack, mainTrack, StudioProject, trimTrack, updateTrack } from '../../src/studio/timeline.ts';
import { verifyMediaAuthenticity } from '../../src/utils/mediaAuth.ts';
import { FakeAudioContext, fakeCanvas, FakeRecorder, installStudioFakes } from './fakeStudio.ts';
import { box, bytesOf, hugeFile } from './hugeFile.ts';

// The real engine, timeline, mixer and recorder, with the videos stood in for.
const videos = vi.hoisted(() => ({ ready: true, sec: 12, hasSound: undefined as boolean | undefined, layers: [] as { name: string; disposed: boolean; paused: boolean; at: number }[] }));
vi.mock('../../src/studio/media.ts', () => ({
  openPicture: async (file: File) =>
    file.type.startsWith('image/')
      ? { width: 600, height: 800, durationSec: Infinity, photo: { name: file.name } }
      : { width: 1080, height: 1920, durationSec: videos.sec, hasSound: videos.hasSound, url: `blob:${file.name}` },
  ClipLayer: class {
    state: (typeof videos.layers)[number];
    video: { paused: boolean; currentTime: number };
    constructor(private source: { url: string }) {
      const state = { name: source.url, disposed: false, paused: true, at: 0 };
      this.state = state;
      videos.layers.push(state);
      this.video = {
        get paused() {
          return state.paused;
        },
        get currentTime() {
          return state.at;
        },
      };
    }
    picture = () => (videos.ready ? { image: { name: this.source.url }, width: 1080, height: 1920 } : undefined);
    hold = async (sec: number) => this.hush(sec);
    hush = (sec: number) => Object.assign(this.state, { paused: true, at: sec });
    start = async () => void (this.state.paused = false);
    follow = (sec: number) => Object.assign(this.state, { paused: false, at: sec });
    dispose = () => void (this.state.disposed = true);
  },
}));
const tidy = vi.hoisted(() => ({ loaded: false }));
vi.mock('../../src/studio/tidyFile.ts', () => {
  tidy.loaded = true;
  return { tidyVideoFile: async (b: Blob) => b };
});

const copier = vi.hoisted(() => ({ copy: async (_file: Blob): Promise<unknown> => undefined }));
vi.mock('../../src/studio/clipSound.ts', () => ({ copySoundOut: (file: Blob) => copier.copy(file) }));
/** The clip's sound as the copier gives it. */
const copied = (over: Partial<ClipSound> = {}): unknown => ({ kind: 'copy', file: new Blob(['sound']), startSec: 0, sec: 12, codec: 'mp4a.40.2', ...over });

const PHONE = bytesOf(box('ftyp', 'qt  ', 4), box('moov', 'com.apple.quicktime.make Apple'));
const clip = new File([PHONE as BlobPart], 'clip', { type: 'video/mp4' });
const download = new File([box('ftyp', 'isom', 4) as BlobPart], 'download', { type: 'video/mp4' });
let fakes: ReturnType<typeof installStudioFakes>;
let canvas: ReturnType<typeof fakeCanvas>;
let engine: StudioEngine;
let events: { [K in keyof EngineEvents]-?: ReturnType<typeof vi.fn> };
const audio = () => FakeAudioContext.last;

async function open(file: File = clip): Promise<StudioProject> {
  const opening = engine.open(file);
  await fakes.settle();
  return opening;
}
/** Starts making the file; the result or error is collected as it comes. */
function make() {
  const abort = new AbortController();
  const run = { abort, progress: [] as number[], video: undefined as FinishedVideo | undefined, problem: undefined as string | undefined };
  void engine
    .make({ signal: abort.signal, onProgress: (p) => run.progress.push(p) })
    .then((video) => (run.video = video))
    .catch((err) => (run.problem = err instanceof MakeError ? err.problem : String(err)));
  return run;
}

beforeEach(() => {
  fakes = installStudioFakes();
  URL.revokeObjectURL = vi.fn();
  Object.assign(videos, { ready: true, sec: 12, hasSound: undefined, layers: [] });
  copier.copy = async () => copied();
  canvas = fakeCanvas();
  events = { onTime: vi.fn(), onPlaying: vi.fn(), onInterrupted: vi.fn() };
  engine = new StudioEngine(canvas as unknown as HTMLCanvasElement, document.createElement('div'), events);
});
afterEach(() => {
  engine.dispose();
  fakes.restore();
  Reflect.deleteProperty(document, 'hidden');
  vi.restoreAllMocks();
});

describe('the preview', () => {
  it('loads what finishing a video needs at once, in case the connection is gone by then', async () => {
    expect(tidy.loaded).toBe(false);
    await open();
    await vi.waitFor(() => expect(tidy.loaded).toBe(true));
  });

  it("takes the clip's shape and sound", async () => {
    const project = await open();
    expect([canvas.width, canvas.height]).toEqual([720, 1280]);
    expect(project.tracks.map((t) => t.kind)).toEqual(['main', 'sound']);
  });

  it('opens a clip without sound as just the clip', async () => {
    copier.copy = async () => ({ kind: 'none' });
    expect((await open()).tracks.map((t) => t.kind)).toEqual(['main']);
    expect(engine.soundLost).toBe(false);
  });

  it('refuses a file that is neither from a phone camera nor from bits, as the clip and on top of it', async () => {
    const opening = engine.open(download).catch((err) => err);
    await fakes.settle();
    expect(await opening).toBeInstanceOf(RefusedFile);
    expect((await opening).message).toMatch(/phone camera/);
    expect(videos.layers).toHaveLength(0);

    await open();
    const screenshot = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'shot.png', { type: 'image/png' });
    for (const file of [download, screenshot]) {
      const adding = engine.addPicture(file).catch((err) => err);
      await fakes.settle();
      expect(await adding).toBeInstanceOf(RefusedFile);
    }
  });

  it('refuses a clip on top that is too long for a phone, in plain words', async () => {
    await open();
    videos.sec = 6 * 60;
    const adding = engine.addPicture(clip).catch((err) => err);
    await fakes.settle();
    expect((await adding).message).toMatch(/up to 5 minutes/);
  });

  it('keeps the sound of a very large clip, without reading the file whole', async () => {
    videos.sec = 240;
    const { file, seen } = hugeFile(450 * 1024 * 1024, PHONE, undefined, 'video/mp4');
    copier.copy = async () => copied({ sec: 240 });
    audio().decodeAudioData.mockResolvedValue({ duration: 240 });
    expect((await open(file)).tracks.map((t) => [t.kind, t.end])).toEqual([['main', 30], ['sound', 240]]);
    expect(seen.bytes).toBeLessThan(2 * 1024 * 1024);
  });

  it('keeps the sound in step when it begins later than the picture, or has a lead-in', async () => {
    copier.copy = async () => copied({ startSec: 0.5 });
    await open();
    void engine.play();
    await fakes.advance(0.1);
    const [late] = audio().played;
    expect(late).toMatchObject({ offset: 0, duration: 11.5 });
    expect(late.when).toBeCloseTo(100.5, 1);

    engine.pause();
    engine.seek(4);
    void engine.play();
    await fakes.advance(0.1);
    expect(audio().played[1]).toMatchObject({ offset: 3.5, duration: 8 });
  });

  it('notices when the browser has already left out the lead-in of the sound', async () => {
    copier.copy = async () => copied({ startSec: -0.044, sec: 12.044 });
    await open(); // unpacked to 12 s: without the lead-in
    void engine.play();
    await fakes.advance(0.1);
    expect(audio().played[0].offset).toBeCloseTo(0, 3);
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
    void engine.play();
    await fakes.advance(1);
    expect(audio().played).toEqual([expect.objectContaining({ offset: 2, duration: 3, volume: 1 })]);
    expect(events.onTime.mock.lastCall![0]).toBeCloseTo(3, 0);
    expect(videos.layers[0].at).toBeCloseTo(3, 0);
    await fakes.advance(2.5);
    expect(audio().played).toHaveLength(2);
    expect(engine.playing).toBe(true);
    expect(videos.layers[0].at).toBeLessThan(3);
  });

  it('waits with the picture when the sound is held up, so they are seen and heard together', async () => {
    await open();
    void engine.play();
    await fakes.advance(1);
    const before = videos.layers[0].at;
    await fakes.stall(0.2);
    expect(videos.layers[0].at).toBeCloseTo(before, 1);
  });

  it('is heard the moment a sound is muted, moved or turned down while it plays', async () => {
    const project = await open();
    void engine.play();
    await fakes.advance(1);
    const sound = project.tracks[1].id;
    engine.setProject(updateTrack(project, sound, { volume: 0.3 }));
    expect(audio().played).toHaveLength(1);
    engine.setProject(updateTrack(project, sound, { hidden: true }));
    expect(audio().played).toHaveLength(1);
    expect(audio().played[0].stoppedAt).toBeCloseTo(audio().currentTime, 1);
  });

  it('keeps the last picture while a video has none to show', async () => {
    await open();
    await fakes.advance(0.1);
    const before = canvas.drawn.length;
    expect(before).toBeGreaterThan(0);
    videos.ready = false;
    engine.seek(4);
    await fakes.advance(0.1);
    expect(canvas.drawn).toHaveLength(before);
    videos.ready = true;
    await fakes.advance(0.1);
    expect(canvas.drawn.length).toBeGreaterThan(before);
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
    const always = { hidden: false, sourceSec: Infinity, offset: 0 };
    edit = addTrack(edit, { ...always, id: 't', kind: 'text', label: 'Text', start: 3, end: 4, text: 'Hello', textY: 50 });
    engine.setProject(edit);
    engine.seek(5);
    canvas.drawn.length = 0;

    const run = make();
    await fakes.advance(0.5);
    expect(audio().speaker).toBe(0);
    expect(canvas.drawn).not.toContain('text:Hello');
    await fakes.advance(1);
    expect(canvas.drawn).toContain('text:Hello');
    await fakes.advance(4);

    expect(run.problem).toBeUndefined();
    expect(run.video!.durationSec).toBeCloseTo(4);
    expect(run.video!.posterUrl).toMatch(/^data:image\/jpeg/);
    expect(run.video!.file.type).toBe('video/mp4');
    expect(await verifyMediaAuthenticity(run.video!.file as File)).toMatchObject({ ok: true, source: 'bits-draft' });
    expect(FakeRecorder.all).toHaveLength(1);
    expect(FakeRecorder.all[0].stream.getTracks().map((t) => t.kind)).toEqual(['video', 'audio']);
    expect(audio().played).toEqual([expect.objectContaining({ offset: 2, duration: 4 })]);
    expect(run.progress).toEqual([...run.progress].sort((a, b) => a - b));
    expect(run.progress[run.progress.length - 1]).toBe(1);

    // afterwards the preview is as it was, and nothing keeps recording
    expect(audio().speaker).toBe(1);
    expect(events.onTime.mock.lastCall![0]).toBe(5);
    expect(canvas.video.readyState).toBe('ended');
    expect(audio().captured.tracks[0].readyState).toBe('ended');
  });

  it('begins with a real picture, not with an empty one', async () => {
    await open();
    canvas.drawn.length = 0;
    const run = make();
    await fakes.advance(0.3);
    expect(canvas.drawnBeforeStream).toBeGreaterThan(0);
    run.abort.abort();
  });

  // Recorders stamp pictures by the time of day, but count sound by samples: sound that was held up
  // leaves no gap in the file, so the pictures may not wait for it.
  it('keeps picture and sound together in the file when the phone holds the sound up', async () => {
    await open();
    const run = make();
    await fakes.advance(1);
    const before = videos.layers[0].at;
    await fakes.stall(0.2);
    expect(videos.layers[0].at - before).toBeCloseTo(0.2, 1);
    await fakes.advance(1);
    expect(videos.layers[0].at - before).toBeCloseTo(1.2, 1);
    await fakes.advance(9.9);
    expect(run.video).toBeUndefined(); // the pictures are through, the last of the sound is not
    await fakes.advance(0.3);
    expect(run.video!.durationSec).toBe(12);
  });

  it('stops everything when cancelled, and can be made again', async () => {
    await open();
    const run = make();
    await fakes.advance(2);
    run.abort.abort();
    await fakes.settle();
    expect(run.problem).toBe('cancelled');
    expect(FakeRecorder.all[0].state).toBe('inactive');
    expect(canvas.video.readyState).toBe('ended');
    expect(engine.playing).toBe(false);
    expect(audio().played[0].stoppedAt).toBeDefined();

    const again = make();
    await fakes.advance(13);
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
    expect(videos.layers.every((l) => l.disposed)).toBe(true);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:clip');
    expect(FakeRecorder.all.every((r) => r.state === 'inactive')).toBe(true);
  });
});

describe('making a large video smaller', () => {
  beforeEach(() => {
    const { getContext, captureStream, toDataURL } = canvas;
    for (const [name, value] of Object.entries({ getContext, captureStream, toDataURL })) {
      Object.defineProperty(HTMLCanvasElement.prototype, name, { configurable: true, writable: true, value });
    }
  });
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
    await fakes.advance(13);
    expect(run.video).toMatchObject({ durationSec: 12, file: { type: 'video/mp4' } });
    expect(audio().played).toEqual([expect.objectContaining({ offset: 0, duration: 12 })]);
    expect(run.progress[run.progress.length - 1]).toBe(1);
    expect(audio().close).toHaveBeenCalled();
    expect(leftovers()).toBe(before);
    expect(run.goOnWithoutSound).not.toHaveBeenCalled();
  });

  it.each([
    ['while the file opens', 0],
    ['halfway', 5],
  ])('stops at once when cancelled %s', async (_when, sec) => {
    const before = leftovers();
    const run = start();
    await fakes.advance(sec);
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
    const no = start(vi.fn().mockResolvedValue(false));
    await fakes.advance(1);
    expect(no.goOnWithoutSound).toHaveBeenCalledTimes(1);
    expect(no.problem).toBe('cancelled');
    expect(FakeRecorder.all).toHaveLength(0);

    const yes = start();
    await fakes.advance(13);
    expect(yes.video).toBeDefined();
  });
});
