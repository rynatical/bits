// The studio's player and renderer. It owns the canvas, the videos and the sounds, and plays the
// edit on one clock. Making the finished file is the same playback, recorded.
import {
  chosenVideoProblem,
  embedBitsSignatureInJpegDataUrl,
  stampBitsSignatureOnVideoBlob,
  verifyMediaAuthenticity,
} from '../utils/mediaAuth';
import { ClipLayer, openPicture, PictureSource } from './media';
import { Mixer } from './mixer';
import { drawFrame, frameSize, LayerPicture, Size } from './picture';
import { record, Recording, videoBitsPerSec } from './recording';
import {
  clampToFinished,
  createProject,
  finishedSec,
  mainTrack,
  mediaTimeAt,
  newId,
  overlayAt,
  soundCues,
  StudioProject,
  StudioTrack,
} from './timeline';

export interface FinishedVideo {
  file: Blob;
  /** The first visible frame, as a signed picture. */
  posterUrl: string;
  durationSec: number;
}

/** Why making the video stopped. 'cancelled' is the person's own choice. */
export type MakeProblem = 'cancelled' | 'left' | 'sound' | 'failed';

export class MakeError extends Error {
  constructor(readonly problem: MakeProblem) {
    super(problem);
  }
}

/** A file that may not be shared here. The message is for the person who chose it. */
export class RefusedFile extends Error {}

export interface EngineEvents {
  onTime: (t: number) => void;
  onPlaying: (playing: boolean) => void;
  /** Playback was stopped by the phone, not by the person. */
  onInterrupted?: () => void;
}

/** A layer is cued up this long before it appears, so its first frame is ready. */
const CUE_AHEAD_SEC = 1;
const TIME_EVENT_MS = 66;

export class StudioEngine {
  private ctx: CanvasRenderingContext2D;
  private mixer: Mixer;
  private project: StudioProject | null = null;
  private frame: Size = { width: 2, height: 2 };
  private sources = new Map<string, PictureSource>();
  private layers = new Map<string, ClipLayer>();
  private position = 0;
  /** Set while playing: the audio clock's reading when the timeline stood at second 0. */
  private origin: number | null = null;
  /** The same for the time of day, in seconds; set only while the finished file is recorded. */
  private recordingOrigin: number | null = null;
  private loops = true;
  /** Counts play, pause and seek, so a slow start knows when it has been overtaken. */
  private turn = 0;
  /** The turn whose videos are being started right now. */
  private startingTurn = -1;
  private dirty = true;
  private raf = 0;
  private lastTimeEvent = 0;
  private making: { stop: (problem: MakeProblem) => void; finish: () => void } | null = null;
  private disposed = false;
  /** The clip has sound, but this phone cannot play it. */
  soundLost = false;

  constructor(
    private canvas: HTMLCanvasElement,
    private stage: HTMLElement,
    private events: EngineEvents
  ) {
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    this.mixer = new Mixer(stage);
    this.mixer.ctx.addEventListener('statechange', this.onAudioState);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.raf = requestAnimationFrame(this.tick);
  }

  // --- media -----------------------------------------------------------------------------------

  /** Phones only let sound run from a tap. Anything slow before the first sound needs this first. */
  wake(): Promise<boolean> {
    return this.mixer.wake();
  }

  /** Opens the person's clip or photo and returns the untouched edit. Rejects with a RefusedFile if it may not be shared. */
  async open(file: Blob): Promise<StudioProject> {
    void import('./tidyFile').catch(() => {}); // needed at the end, when the connection may be gone
    const sourceId = newId('source');
    const source = await this.keep(sourceId, file);
    const sound = source.photo ? 'none' : await this.mixer.addClipSound(sourceId, source, file);
    if (this.disposed) throw new Error('closed');
    this.soundLost = sound === 'lost';
    this.frame = frameSize(source);
    this.canvas.width = this.frame.width;
    this.canvas.height = this.frame.height;
    const project = createProject({ sourceId, durationSec: source.durationSec, hasSound: sound === 'kept' });
    this.setProject(project);
    return project;
  }

  /** Opens a clip or photo to lay on top. */
  async addPicture(file: Blob): Promise<{ sourceId: string; sourceSec: number }> {
    const sourceId = newId('source');
    const source = await this.keep(sourceId, file);
    return { sourceId, sourceSec: source.durationSec };
  }

  /**
   * The one way for a file into an edit. The finished video is signed as made in bits, so nothing gets
   * in here that could not be shared by itself.
   */
  private async keep(sourceId: string, file: Blob): Promise<PictureSource> {
    const check = await verifyMediaAuthenticity(file as File);
    if (!check.ok) throw new RefusedFile(check.reason);
    const source = await openPicture(file);
    const problem = source.photo ? null : chosenVideoProblem(file, source.durationSec);
    if (this.disposed || problem) {
      if (source.url) URL.revokeObjectURL(source.url);
      throw problem ? new RefusedFile(problem) : new Error('closed');
    }
    this.sources.set(sourceId, source);
    return source;
  }

  /** Turns a recorded voice into a sound that tracks can use. */
  async addVoice(recorded: Blob): Promise<{ sourceId: string; sourceSec: number }> {
    const buffer = await this.mixer.ctx.decodeAudioData(await recorded.arrayBuffer());
    const sourceId = newId('source');
    this.mixer.addBuffer(sourceId, buffer);
    return { sourceId, sourceSec: buffer.duration };
  }

  setProject(project: StudioProject) {
    const before = this.project;
    this.project = project;
    const wanted = project.tracks.filter((t) => t.kind !== 'sound' && t.sourceId && this.sources.get(t.sourceId)?.url);
    for (const [id, layer] of this.layers) {
      if (!wanted.some((t) => t.id === id)) {
        layer.dispose();
        this.layers.delete(id);
      }
    }
    for (const track of wanted) {
      if (!this.layers.has(track.id)) {
        const source = this.sources.get(track.sourceId!)!;
        this.layers.set(track.id, new ClipLayer(source, this.stage, () => (this.dirty = true)));
      }
    }
    this.position = clampToFinished(project, this.position);
    this.dirty = true;
    if (this.origin === null || !before) return;
    // While playing, only a change in what is heard when needs the sounds to be set up again.
    const now = this.now();
    const shape = (p: StudioProject) => JSON.stringify(soundCues(p, now).map((c) => ({ ...c, volume: 0 })));
    if (shape(before) !== shape(project)) this.startSounds();
    for (const track of project.tracks) {
      if (track.kind === 'sound') this.mixer.setVolume(track.id, track.volume ?? 1);
    }
  }

  // --- clock -----------------------------------------------------------------------------------

  private now(): number {
    return this.origin === null ? this.position : this.mixer.ctx.currentTime - this.origin;
  }

  /**
   * The second the picture shows. Recorders stamp pictures by the time of day but count sound by
   * samples. When a busy phone holds the sound up, it leaves no gap in the file, so there the
   * pictures go by the time of day; waiting for the sound would put them behind it.
   */
  private shownNow(): number {
    return this.recordingOrigin === null ? this.now() : performance.now() / 1000 - this.recordingOrigin;
  }

  private pictureOf = (track: StudioTrack): LayerPicture | undefined => {
    const source = track.sourceId ? this.sources.get(track.sourceId) : undefined;
    if (source?.photo) return { image: source.photo, width: source.width, height: source.height };
    return this.layers.get(track.id)?.picture();
  };

  /** A video has nothing to draw while it jumps; until it does, the last picture stays. */
  private draw(t: number): boolean {
    if (!this.project) return false;
    const overlay = overlayAt(this.project, t);
    if (!this.pictureOf(mainTrack(this.project))) return false;
    if (this.origin === null && overlay && !this.pictureOf(overlay)) return false;
    drawFrame(this.ctx, this.frame, this.project, t, this.pictureOf);
    return true;
  }

  private tick = () => {
    this.raf = requestAnimationFrame(this.tick);
    const { project } = this;
    if (!project) return;
    if (this.startingTurn === this.turn) return;
    const playing = this.origin !== null;
    const end = mainTrack(project).end;
    const heard = this.now();
    const shown = this.shownNow();
    const ended = playing && Math.min(heard, shown) >= end;
    const t = clampToFinished(project, shown);
    for (const track of project.tracks) {
      const layer = this.layers.get(track.id);
      if (!layer) continue;
      const on = t >= track.start && t < track.end && !track.hidden;
      if (on && playing && !ended) layer.follow(mediaTimeAt(track, t));
      else if (on) layer.hush(mediaTimeAt(track, t));
      else if (t < track.start && t > track.start - CUE_AHEAD_SEC) layer.hush(track.offset);
      else if (!layer.video.paused) layer.hush(track.offset);
    }
    if (playing) this.mixer.follow(soundCues(project, clampToFinished(project, heard)));
    if (playing || this.dirty) {
      this.dirty = !this.draw(t);
    }
    if (playing && performance.now() - this.lastTimeEvent > TIME_EVENT_MS) {
      this.lastTimeEvent = performance.now();
      this.events.onTime(t);
    }
    if (!ended) return;
    if (this.making) {
      this.halt();
      this.making.finish();
    } else if (this.loops) {
      this.halt();
      this.position = mainTrack(project).start;
      void this.play();
    } else {
      this.pause();
    }
  };

  private startSounds() {
    if (!this.project || this.origin === null) return;
    const t = this.now();
    this.mixer.play(soundCues(this.project, t), this.mixer.ctx.currentTime);
  }

  /** Gets every picture for this moment ready, then starts videos, clock and sounds together. */
  private async begin(turn: number, onStart?: () => void): Promise<boolean> {
    this.startingTurn = turn;
    const project = this.project!;
    const t = this.position;
    const main = mainTrack(project);
    const mainLayer = this.layers.get(main.id);
    const onNow = project.tracks.filter((track) => this.layers.has(track.id) && t >= track.start && t < track.end);
    await Promise.all(onNow.map((track) => this.layers.get(track.id)!.hold(mediaTimeAt(track, t))));
    if (turn !== this.turn || this.disposed) return false;
    this.draw(t);
    // A video takes a moment to get going, so the clock starts when it does.
    if (mainLayer) await Promise.race([mainLayer.start(), new Promise((r) => window.setTimeout(r, 1500))]);
    if (turn !== this.turn || this.disposed) return false;
    const running = mainLayer ? mainLayer.video.currentTime - mediaTimeAt(main, t) : 0;
    const from = t + (running > 0 && running < 0.2 ? running : 0);
    this.origin = this.mixer.ctx.currentTime - from;
    if (this.making) this.recordingOrigin = performance.now() / 1000 - from;
    this.startingTurn = -1;
    onStart?.();
    this.startSounds();
    return true;
  }

  private halt() {
    this.position = this.now();
    this.origin = null;
    this.recordingOrigin = null;
    this.mixer.stop();
    this.dirty = true;
  }

  get playing() {
    return this.origin !== null;
  }

  /**
   * Plays from where the timeline stands, starting over when it stands at the end. Resolves to the
   * second it started from once it really runs, or null when it did not start.
   */
  async play(options: { silent?: boolean; loop?: boolean } = {}): Promise<number | null> {
    if (!this.project || this.making) return null;
    const turn = ++this.turn;
    const main = mainTrack(this.project);
    if (this.position >= main.end - 0.1) this.position = main.start;
    this.loops = options.loop ?? true;
    this.mixer.prepare(soundCues(this.project, this.position));
    this.events.onPlaying(true);
    const awake = await this.mixer.wake();
    if (turn !== this.turn) return null;
    if (!awake) {
      this.events.onPlaying(false);
      this.events.onInterrupted?.();
      return null;
    }
    this.mixer.setSpeaker(!options.silent);
    const from = this.position;
    return (await this.begin(turn)) ? from : null;
  }

  pause() {
    if (this.making) return;
    this.turn++;
    if (this.origin !== null) this.halt();
    if (this.project) this.position = clampToFinished(this.project, this.position);
    this.events.onPlaying(false);
    this.events.onTime(this.position);
  }

  /** Moves the preview to a timeline second and shows it. */
  seek(t: number) {
    if (!this.project || this.making) return;
    const wasPlaying = this.origin !== null;
    this.turn++;
    if (wasPlaying) this.halt();
    this.position = clampToFinished(this.project, t);
    this.dirty = true;
    this.events.onTime(this.position);
    if (wasPlaying) this.events.onPlaying(false);
  }

  // --- the finished file -------------------------------------------------------------------------

  /** Plays the whole edit once and records it. Takes as long as the video. Call from a tap. */
  async make(options: { signal: AbortSignal; onProgress: (done: number) => void }): Promise<FinishedVideo> {
    const project = this.project;
    if (!project || this.making) throw new MakeError('failed');
    if (typeof MediaRecorder === 'undefined' || !this.canvas.captureStream) throw new MakeError('failed');
    this.pause();
    const returnTo = this.position;
    const main = mainTrack(project);
    const length = finishedSec(project);
    const turn = ++this.turn;
    this.mixer.prepare(soundCues(project, main.start));

    let settle!: { resolve: () => void; reject: (err: MakeError) => void };
    const played = new Promise<void>((resolve, reject) => (settle = { resolve, reject }));
    played.catch(() => {});
    this.making = { stop: (problem) => settle.reject(new MakeError(problem)), finish: settle.resolve };
    const onAbort = () => settle.reject(new MakeError('cancelled'));
    options.signal.addEventListener('abort', onAbort);

    const wakeLock = navigator.wakeLock?.request('screen').catch(() => undefined);
    const capture = this.mixer.startCapture();
    const take: { picture?: MediaStream; recording?: Recording } = {};
    let watch = 0;
    try {
      if (options.signal.aborted) throw new MakeError('cancelled');
      if (!(await this.mixer.wake())) throw new MakeError('sound');
      this.mixer.setSpeaker(false);
      const posterUrl = await this.posterAt(main.start);
      // Only now: whatever the canvas showed when its stream began would be the file's first frame.
      take.picture = this.canvas.captureStream(30);
      const stream = new MediaStream([...take.picture.getVideoTracks(), capture.track]);
      const begun = await Promise.race([
        this.begin(turn, () => {
          take.recording = record(stream, 'video', videoBitsPerSec(length, this.frame));
        }),
        played.then(() => false),
      ]);
      if (!begun) throw new MakeError('failed');

      let lastT = -1;
      let stuckFor = 0;
      watch = window.setInterval(() => {
        const t = this.now();
        stuckFor = t > lastT ? 0 : stuckFor + 1;
        lastT = t;
        if (stuckFor > 12) settle.reject(new MakeError('failed'));
        options.onProgress(Math.min(1, Math.max(0, (t - main.start) / length)));
      }, 250);
      await played;
      window.clearInterval(watch);
      const recorded = await take.recording!.stop();
      options.onProgress(1);
      const file = stampBitsSignatureOnVideoBlob(await this.tidy(recorded));
      if (options.signal.aborted) throw new MakeError('cancelled');
      return { file, posterUrl, durationSec: length };
    } catch (err) {
      take.recording?.discard();
      throw err instanceof MakeError ? err : new MakeError('failed');
    } finally {
      window.clearInterval(watch);
      options.signal.removeEventListener('abort', onAbort);
      capture.stop();
      take.picture?.getTracks().forEach((track) => track.stop());
      void wakeLock?.then((lock) => lock?.release()).catch(() => {});
      this.turn++;
      if (this.origin !== null) this.halt();
      this.making = null;
      this.mixer.setSpeaker(true);
      if (!this.disposed) this.seek(returnTo);
    }
  }

  private async tidy(recorded: Blob): Promise<Blob> {
    try {
      const { tidyVideoFile } = await import('./tidyFile');
      return await tidyVideoFile(recorded);
    } catch {
      return recorded; // still a complete video, just not as neatly packed
    }
  }

  private async posterAt(t: number): Promise<string> {
    const project = this.project!;
    this.position = t;
    await Promise.all(
      project.tracks.map((track) =>
        t >= track.start && t < track.end ? this.layers.get(track.id)?.hold(mediaTimeAt(track, t)) : undefined
      )
    );
    this.draw(t);
    return embedBitsSignatureInJpegDataUrl(this.canvas.toDataURL('image/jpeg', 0.8), 'poster=video');
  }

  // --- leaving -----------------------------------------------------------------------------------

  private onVisibility = () => {
    if (!document.hidden) return;
    if (this.making) this.making.stop('left');
    else if (this.origin !== null) this.interrupt();
  };

  private onAudioState = () => {
    if (this.mixer.ctx.state === 'running') return;
    if (this.making && this.origin !== null) this.making.stop('left');
    else if (this.origin !== null) this.interrupt();
  };

  private interrupt() {
    this.pause();
    this.events.onInterrupted?.();
  }

  dispose() {
    this.disposed = true;
    this.turn++;
    cancelAnimationFrame(this.raf);
    this.making?.stop('cancelled');
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.mixer.ctx.removeEventListener('statechange', this.onAudioState);
    for (const layer of this.layers.values()) layer.dispose();
    this.layers.clear();
    this.mixer.dispose();
    for (const source of this.sources.values()) if (source.url) URL.revokeObjectURL(source.url);
    this.sources.clear();
  }
}
