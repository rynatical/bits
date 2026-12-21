// The studio's player and renderer. It owns the canvas, the videos and the sounds, and plays the
// edit on one clock. Making the finished file is the same playback, recorded.
import {
  chosenVideoProblem,
  embedBitsSignatureInJpegDataUrl,
  stampBitsSignatureOnVideoBlob,
  verifyMediaAuthenticity,
} from '../utils/mediaAuth';
import { canFastExport, fastExport, isAbortError } from './fastExport';
import { ClipLayer, openPicture, PictureSource, releaseSource } from './media';
import { ClipSoundState, Mixer } from './mixer';
import { drawFrame, frameSize, LayerPicture, Size } from './picture';
import { record, Recording, videoBitsPerSec } from './recording';
import {
  BrokenPart,
  clampToFinished,
  createProject,
  finishedSec,
  mainAt,
  mainRange,
  mainTrack,
  mediaTimeAt,
  newId,
  overlayAt,
  reachesBreak,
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

/**
 * Why making the video stopped. 'cancelled' is the person's own choice, 'broken' a damaged file in the edit,
 * and 'incomplete' a finished file that lacks a part of the picture or the sound.
 */
export type MakeProblem = 'cancelled' | 'left' | 'sound' | 'broken' | 'incomplete' | 'failed';

export class MakeError extends Error {
  constructor(
    readonly problem: MakeProblem,
    /** Where, for 'broken'. */
    readonly broken?: BrokenPart
  ) {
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
  /** A file in the edit is damaged. Playback has stopped before that. */
  onBroken?: (broken: BrokenPart) => void;
}

/** A layer is cued up this long before it appears, so its first frame is ready. */
const CUE_AHEAD_SEC = 1;
const TIME_EVENT_MS = 66;
/** Recorders lose the last moment of sound, so they run on for this long, which is cut off again. */
const RECORD_ON_SEC = 0.3;
/** Nothing new to draw for this long means that a picture is missing. */
const NO_PICTURE_MS = 3000;

/** Even a quiet room is louder than this; a microphone that is switched off is not. */
const NOTHING = 0.0001;

function isSilent(buffer: AudioBuffer, skipSec = 0): boolean {
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const data = buffer.getChannelData(channel);
    const start =
      skipSec > 0 && buffer.duration > 0
        ? Math.min(data.length, Math.max(0, Math.floor((skipSec / buffer.duration) * data.length)))
        : 0;
    for (let i = start; i < data.length; i++) {
      if (Math.abs(data[i]) > NOTHING) return false;
    }
  }
  return true;
}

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
  private lastDrawn = 0;
  private making: {
    stop: (problem: MakeProblem, broken?: BrokenPart) => void;
    finish: () => void;
    inDoubt: boolean;
    awake: boolean;
  } | null = null;
  private disposed = false;
  /** The clip has sound, but this phone cannot play it. */
  soundLost = false;
  /** The clip turned out to be damaged while it was opened. */
  broken: BrokenPart | null = null;

  constructor(
    private canvas: HTMLCanvasElement,
    private stage: HTMLElement,
    private events: EngineEvents
  ) {
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    this.mixer = new Mixer(stage, (soundTrackId, clip, verdict) => {
      const soundStillActive = this.project?.tracks.some((t) => t.id === soundTrackId && !t.hidden);
      if (!soundStillActive) return;
      const track = this.project?.tracks.find((t) => t.kind !== 'sound' && t.sourceId && this.sources.get(t.sourceId) === clip);
      if (track) void this.onDoubt(track.id, verdict);
    });
    this.mixer.ctx.addEventListener('statechange', this.onAudioState);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.scheduleTick();
  }

  private scheduleTick() {
    if (this.disposed || this.raf) return;
    this.raf = requestAnimationFrame(this.tick);
  }

  // --- media -----------------------------------------------------------------------------------

  /** Phones only let sound run from a tap. Anything slow before the first sound needs this first. */
  wake(): Promise<boolean> {
    return this.mixer.wake();
  }

  /** Opens the person's clip or photo and returns the untouched edit. Rejects with a RefusedFile if it may not be shared. */
  async open(file: Blob, isReply = false): Promise<StudioProject> {
    void import('./tidyFile').catch(() => {}); // needed at the end, when the connection may be gone
    const sourceId = newId('source');
    const source = await this.keep(sourceId, file);
    const sound: ClipSoundState = source.photo ? { is: 'none' } : await this.mixer.addClipSound(sourceId, source, file);
    if (this.disposed) throw new Error('closed');
    this.soundLost = sound.is === 'lost';
    this.frame = frameSize(source);
    this.canvas.width = this.frame.width;
    this.canvas.height = this.frame.height;
    const soundSec = sound.is === 'kept' ? (sound.endsSec ?? source.durationSec) : 0;
    const project = { ...createProject({ sourceId, durationSec: source.durationSec, soundSec }), isReply };
    this.setProject(project);
    if (sound.is === 'kept' && sound.endsSec !== undefined) await this.findFirstBreak(project, sound.endsSec);
    if (this.disposed) throw new Error('closed');
    return project;
  }

  /** The sound breaks off. Often the pictures do too: then the whole clip ends there. */
  private async findFirstBreak(project: StudioProject, soundEndsSec: number) {
    const main = mainTrack(project);
    const goodSec = await this.layers.get(main.id)?.breaksNear(soundEndsSec);
    const sound = project.tracks.find((t) => t.kind === 'sound');
    if (typeof goodSec === 'number') this.broken = { trackId: main.id, goodSec };
    else if (sound) this.broken = { trackId: sound.id, goodSec: soundEndsSec };
  }

  /** Opens a clip or photo to lay on top. */
  async addPicture(file: Blob): Promise<{ sourceId: string; sourceSec: number }> {
    const sourceId = newId('source');
    const source = await this.keep(sourceId, file);
    return { sourceId, sourceSec: source.durationSec };
  }

  /** Opens a clip or photo to append to the end of the main video layer (including its audio if present). */
  async addMainClip(file: Blob): Promise<{ sourceId: string; durationSec: number; soundSec: number; soundLost: boolean }> {
    const sourceId = newId('source');
    const source = await this.keep(sourceId, file);
    const sound: ClipSoundState = source.photo ? { is: 'none' } : await this.mixer.addClipSound(sourceId, source, file);
    if (this.disposed) throw new Error('closed');
    const soundSec = sound.is === 'kept' ? (sound.endsSec ?? source.durationSec) : 0;
    return { sourceId, durationSec: source.durationSec, soundSec, soundLost: sound.is === 'lost' };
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
      releaseSource(source);
      throw problem ? new RefusedFile(problem) : new Error('closed');
    }
    this.sources.set(sourceId, source);
    return source;
  }

  /** Turns a recorded voice into a sound that tracks can use. Silent when there is no voice in it, nor anything else. */
  async addVoice(recorded: Blob, skipSec = 0): Promise<{ sourceId: string; sourceSec: number; isSilent: boolean }> {
    const buffer = await this.mixer.ctx.decodeAudioData(await recorded.arrayBuffer());
    const sourceId = newId('source');
    this.mixer.addBuffer(sourceId, buffer);
    return { sourceId, sourceSec: buffer.duration, isSilent: isSilent(buffer, skipSec) };
  }

  /** Normalized waveform bars sampled from already-decoded sound buffers (zero extra decode). */
  getWaveformPeaks(sourceId: string, bars?: number): number[] | null {
    return this.mixer.getWaveformPeaks(sourceId, bars);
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
        const onDoubt = (verdict: Promise<number | null>) => void this.onDoubt(track.id, verdict);
        this.layers.set(
          track.id,
          new ClipLayer(
            source,
            this.stage,
            () => {
              this.dirty = true;
              this.scheduleTick();
            },
            onDoubt
          )
        );
      }
    }
    this.mixer.pruneTracks(new Set(project.tracks.filter((t) => t.kind === 'sound' && !t.hidden).map((t) => t.id)));
    const prevPosition = this.position;
    this.position = clampToFinished(project, this.position);
    if (Math.abs(this.position - prevPosition) > 0.0005) this.events.onTime(this.position);
    this.dirty = true;
    this.scheduleTick();
    if (this.origin === null || !before) return;
    // While playing, only a change in what is heard when needs the sounds to be set up again.
    const now = this.now();
    const shape = (p: StudioProject) => JSON.stringify(soundCues(p, now).map((c) => ({ ...c, volume: 0 })));
    if (shape(before) !== shape(project)) this.startSounds();
    for (const track of project.tracks) {
      if (track.kind === 'sound') this.mixer.setVolume(track.id, track.volume ?? 1);
    }
  }

  /** A clip does not show what it should. The finished file waits for the verdict, and is not made if it had a hole. */
  private async onDoubt(trackId: string, verdict: Promise<number | null>) {
    const { making } = this;
    if (making) making.inDoubt = true;
    const goodSec = await verdict;
    if (this.disposed || making !== this.making) return;
    if (making) {
      if (goodSec === null) making.stop('failed');
      else making.stop('broken', { trackId, goodSec });
      return;
    }
    this.dirty = true;
    this.scheduleTick();
    const track = this.project?.tracks.find((t) => t.id === trackId);
    if (goodSec === null || !track) return;
    this.pause();
    this.seek(Math.max(track.start, track.start + goodSec - track.offset - 0.1));
    this.events.onBroken?.({ trackId, goodSec });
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
    const main = mainAt(this.project, t);
    if (!this.pictureOf(main)) return false;
    // What was cut off is never shown, not even for a moment.
    if (this.origin !== null && this.layers.get(main.id)?.isPast(mediaTimeAt(main, main.end))) return false;
    if (overlay && !this.pictureOf(overlay)) return false;
    drawFrame(this.ctx, this.frame, this.project, t, this.pictureOf);
    this.lastDrawn = performance.now();
    return true;
  }

  private tick = () => {
    this.raf = 0;
    const { project } = this;
    if (!project || this.startingTurn === this.turn) return;
    try {
      const playing = this.origin !== null;
      const range = mainRange(project);
      const end = range.end;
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
      if (playing && this.mixer.hasFileVoices) {
        this.mixer.follow(soundCues(project, clampToFinished(project, heard)));
      }
      if (playing || this.dirty) {
        this.dirty = !this.draw(t);
      }
      if (playing && performance.now() - this.lastTimeEvent > TIME_EVENT_MS) {
        this.lastTimeEvent = performance.now();
        this.events.onTime(t);
      }
      if (!ended) return;
      if (this.making) {
        if (this.making.inDoubt || Math.min(heard, shown) < end + RECORD_ON_SEC) return;
        this.halt();
        this.making.finish();
      } else if (this.loops) {
        this.halt();
        this.position = range.start;
        void this.play();
      } else {
        this.pause();
      }
    } finally {
      if (this.origin !== null || this.dirty) this.scheduleTick();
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
    const main = mainAt(project, t);
    const mainLayer = this.layers.get(main.id);
    const onNow = project.tracks.filter((track) => this.layers.has(track.id) && !track.hidden && t >= track.start && t < track.end);
    await Promise.all(onNow.map((track) => this.layers.get(track.id)!.hold(mediaTimeAt(track, t))));
    if (turn !== this.turn || this.disposed) return false;
    this.draw(t);
    // A video takes a moment to get going, so the clock starts when it does.
    if (mainLayer) await Promise.race([mainLayer.start(), new Promise((r) => window.setTimeout(r, 1500))]);
    if (turn !== this.turn || this.disposed) return false;
    const running = mainLayer && !mainLayer.video.paused ? mainLayer.video.currentTime - mediaTimeAt(main, t) : 0;
    const from = t + (running > 0 && running < 0.2 ? running : 0);
    this.origin = this.mixer.ctx.currentTime - from;
    if (this.making) this.recordingOrigin = performance.now() / 1000 - from;
    this.startingTurn = -1;
    onStart?.();
    this.startSounds();
    this.scheduleTick();
    return true;
  }

  private halt() {
    this.position = this.now();
    this.origin = null;
    this.recordingOrigin = null;
    this.mixer.stop();
    this.dirty = true;
    this.scheduleTick();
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
    const range = mainRange(this.project);
    if (this.position >= range.end - 0.1) this.position = range.start;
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
    // Start video seeks immediately instead of waiting for the next animation frame.
    for (const track of this.project.tracks) {
      const layer = this.layers.get(track.id);
      if (!layer) continue;
      const on = this.position >= track.start && this.position < track.end && !track.hidden;
      if (on) layer.hush(mediaTimeAt(track, this.position));
      else if (this.position < track.start && this.position > track.start - CUE_AHEAD_SEC) layer.hush(track.offset);
      else if (!layer.video.paused) layer.hush(track.offset);
    }
    this.dirty = true;
    this.scheduleTick();
    this.events.onTime(this.position);
    if (wasPlaying) this.events.onPlaying(false);
  }

  // --- the finished file -------------------------------------------------------------------------

  /** Makes the finished video: uses fast offline WebCodecs when supported, otherwise records real-time playback. */
  async make(options: { signal: AbortSignal; onProgress: (done: number) => void }): Promise<FinishedVideo> {
    const project = this.project;
    if (!project || this.making) throw new MakeError('failed');
    const tryFast = canFastExport(project, this.sources, this.mixer);
    const canRecord = typeof MediaRecorder !== 'undefined' && Boolean(this.canvas.captureStream);
    if (!tryFast && !canRecord) throw new MakeError('failed');
    this.pause();
    const returnTo = this.position;
    const range = mainRange(project);
    const length = finishedSec(project);
    const turn = ++this.turn;
    this.mixer.prepare(soundCues(project, range.start));

    let settle!: { resolve: () => void; reject: (err: MakeError) => void };
    const played = new Promise<void>((resolve, reject) => (settle = { resolve, reject }));
    played.catch(() => {});
    const fastAbort = new AbortController();
    let stoppedError: MakeError | null = null;
    const stopMaking = (problem: MakeProblem, broken?: BrokenPart) => {
      const err = new MakeError(problem, broken);
      stoppedError ??= err;
      fastAbort.abort();
      settle.reject(err);
    };
    this.making = {
      stop: stopMaking,
      finish: settle.resolve,
      inDoubt: false,
      awake: false,
    };
    const onAbort = () => stopMaking('cancelled');
    options.signal.addEventListener('abort', onAbort);

    const wakeLock = navigator.wakeLock?.request('screen').catch(() => undefined);
    let capture: { track: MediaStreamTrack; stop: () => void } | undefined;
    const take: { picture?: MediaStream; recording?: Recording } = {};
    let watch = 0;
    try {
      if (options.signal.aborted) throw new MakeError('cancelled');
      const broken = this.knownBreak(project);
      if (broken) throw new MakeError('broken', broken);

      if (tryFast) {
        try {
          const fast = await fastExport({
            project,
            frame: this.frame,
            sources: this.sources,
            mixer: this.mixer,
            signal: fastAbort.signal,
            onProgress: options.onProgress,
          });
          if (stoppedError) throw stoppedError;
          if (options.signal.aborted) throw new MakeError('cancelled');
          if (fast) return fast;
        } catch (err) {
          if (stoppedError) throw stoppedError;
          if (options.signal.aborted || isAbortError(err)) throw new MakeError('cancelled');
          // Hardware encode/decode failed for this clip; fall through to MediaRecorder when available.
        }
        if (!canRecord) throw new MakeError('failed');
      }

      capture = this.mixer.startCapture();
      if (!(await this.mixer.wake())) throw new MakeError('sound');
      if (this.making) this.making.awake = true;
      this.mixer.setSpeaker(false);
      // Needed at the end; without it there is no way to tell whether the file turned out whole.
      const { isWhole, tidyVideoFile } = await import('./tidyFile');
      const posterUrl = await Promise.race([this.posterAt(range.start), played.then(() => '')]);
      // Only now: whatever the canvas showed when its stream began would be the file's first frame.
      take.picture = this.canvas.captureStream(30);
      const stream = new MediaStream([...take.picture.getVideoTracks(), capture.track]);
      const begun = await Promise.race([
        this.begin(turn, () => {
          take.recording = record(stream, 'video', videoBitsPerSec(length, this.frame));
          void take.recording.broke.then(() => settle.reject(new MakeError('failed')));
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
        const hasNoPicture = performance.now() - this.lastDrawn > NO_PICTURE_MS && !this.making?.inDoubt;
        if (stuckFor > 12 || hasNoPicture) settle.reject(new MakeError('failed'));
        options.onProgress(Math.min(1, Math.max(0, (t - range.start) / length)));
      }, 250);
      await played;
      window.clearInterval(watch);
      const recorded = await take.recording!.stop().catch(() => {
        throw new MakeError('incomplete');
      });
      options.onProgress(1);
      const expectSound = soundCues(project, range.start).length > 0;
      const tidied = await tidyVideoFile(recorded, length, { expectSound }).catch(() => null);
      if (!tidied || !(await isWhole(tidied, length, { expectSound }).catch(() => false))) throw new MakeError('incomplete');
      const file = stampBitsSignatureOnVideoBlob(tidied);
      if (options.signal.aborted) throw new MakeError('cancelled');
      return { file, posterUrl, durationSec: length };
    } catch (err) {
      take.recording?.discard();
      throw err instanceof MakeError ? err : new MakeError('failed');
    } finally {
      window.clearInterval(watch);
      options.signal.removeEventListener('abort', onAbort);
      capture?.stop();
      take.picture?.getTracks().forEach((track) => track.stop());
      void wakeLock?.then((lock) => lock?.release()).catch(() => {});
      this.turn++;
      if (this.origin !== null) this.halt();
      this.making = null;
      this.mixer.setSpeaker(true);
      if (!this.disposed) this.seek(returnTo);
    }
  }

  /** A file that has already turned out to be damaged, in a part the finished video needs. */
  private knownBreak(project: StudioProject): BrokenPart | undefined {
    for (const track of project.tracks) {
      const goodSec = track.sourceId && track.kind !== 'sound' ? this.sources.get(track.sourceId)?.goodSec : undefined;
      if (goodSec !== undefined && reachesBreak(project, track, goodSec)) return { trackId: track.id, goodSec };
    }
  }

  private async posterAt(t: number): Promise<string> {
    const project = this.project!;
    this.position = t;
    await Promise.all(
      project.tracks.map((track) =>
        !track.hidden && t >= track.start && t < track.end ? this.layers.get(track.id)?.holdForSure(mediaTimeAt(track, t)) : undefined
      )
    );
    if (!this.draw(t)) throw new MakeError('failed');
    return embedBitsSignatureInJpegDataUrl(this.canvas.toDataURL('image/jpeg', 0.8), 'poster=video');
  }

  // --- leaving -----------------------------------------------------------------------------------

  private onVisibility = () => {
    if (!document.hidden) {
      for (const layer of this.layers.values()) layer.onVisible();
      this.dirty = true;
      this.scheduleTick();
      return;
    }
    if (this.making) this.making.stop('left');
    else if (this.origin !== null) this.interrupt();
  };

  private onAudioState = () => {
    if (this.mixer.ctx.state === 'running') return;
    if (this.making?.awake) this.making.stop('left');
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
    this.raf = 0;
    this.making?.stop('cancelled');
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.mixer.ctx.removeEventListener('statechange', this.onAudioState);
    for (const layer of this.layers.values()) layer.dispose();
    this.layers.clear();
    this.mixer.dispose();
    for (const source of this.sources.values()) releaseSource(source);
    this.sources.clear();
  }
}
