// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EngineEvents, FinishedVideo, MakeError, StudioEngine } from '../../src/studio/engine.ts';
import { addTrack, mainTrack, StudioProject, trimTrack, updateTrack } from '../../src/studio/timeline.ts';
import { verifyMediaAuthenticity } from '../../src/utils/mediaAuth.ts';
import { FakeAudioContext, fakeCanvas, FakeRecorder, installStudioFakes } from './fakeStudio.ts';

// The real engine, timeline, mixer and recorder, with the videos stood in for.
const videos = vi.hoisted(() => ({ ready: true, layers: [] as { name: string; disposed: boolean; paused: boolean; at: number }[] }));
vi.mock('../../src/studio/media.ts', () => ({
  openPicture: async (file: File) =>
    file.type.startsWith('image/')
      ? { width: 600, height: 800, durationSec: Infinity, photo: { name: file.name } }
      : { width: 1080, height: 1920, durationSec: 12, url: `blob:${file.name}` },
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

const clip = new File(['clip'], 'clip', { type: 'video/mp4' });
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
  videos.ready = true;
  videos.layers = [];
  canvas = fakeCanvas();
  events = { onTime: vi.fn(), onPlaying: vi.fn(), onInterrupted: vi.fn() };
  engine = new StudioEngine(canvas as unknown as HTMLCanvasElement, document.createElement('div'), events);
});
afterEach(() => {
  engine.dispose();
  fakes.restore();
  Reflect.deleteProperty(document, 'hidden');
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
    audio().decodeAudioData.mockRejectedValue(new Error('no audio'));
    expect((await open()).tracks.map((t) => t.kind)).toEqual(['main']);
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
