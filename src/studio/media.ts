// Opens clips and photos, and keeps <video> elements in step with the studio's clock.
import { LayerPicture } from './picture';

/** An opened clip or photo. Clips are played from `url`; photos are kept as a canvas. */
export interface PictureSource {
  width: number;
  height: number;
  /** Infinity for a photo. */
  durationSec: number;
  url?: string;
  /** Original video blob kept for fast WebCodecs offline export. */
  file?: Blob;
  photo?: HTMLCanvasElement;
  /** Whether a clip carries sound, where the browser says. */
  hasSound?: boolean;
  /** When the picture for a second of the clip begins, by the file's own list. Null when that cannot be read. */
  pictureAt?: (sec: number) => Promise<number | null>;
  /** Set once the file turned out to be damaged: everything before this second can be shown. */
  goodSec?: number;
}

/** Releases object URLs and canvas backing memory (important on iOS Safari VRAM limits). */
export function releaseSource(source: PictureSource) {
  if (source.url) URL.revokeObjectURL(source.url);
  if (source.photo) {
    source.photo.width = 0;
    source.photo.height = 0;
  }
}

const PHOTO_LONG_SIDE = 1280;

function once(target: EventTarget, event: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const finish = (happened: boolean) => {
      window.clearTimeout(timer);
      target.removeEventListener(event, onEvent);
      resolve(happened);
    };
    const onEvent = () => finish(true);
    const timer = window.setTimeout(() => finish(false), timeoutMs);
    target.addEventListener(event, onEvent);
  });
}

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/** Waits for a jump to arrive. */
function landing(video: HTMLVideoElement, timeoutMs: number): Promise<'landed' | 'error' | 'timeout'> {
  return Promise.race([
    once(video, 'seeked', timeoutMs).then((landed) => (landed ? 'landed' : 'timeout')),
    once(video, 'error', timeoutMs).then((failed) => (failed ? 'error' : 'timeout')),
  ]);
}

function createVideo(url: string): HTMLVideoElement {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.preload = 'auto';
  video.src = url;
  return video;
}

function releaseVideo(video: HTMLVideoElement) {
  video.pause();
  video.removeAttribute('src');
  video.load();
  video.remove();
}

async function openPhoto(blob: Blob): Promise<PictureSource> {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, PHOTO_LONG_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const photo = document.createElement('canvas');
    photo.width = Math.max(1, Math.round(img.naturalWidth * scale));
    photo.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = photo.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, photo.width, photo.height);
    return { width: photo.width, height: photo.height, durationSec: Infinity, photo };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function openClip(blob: Blob): Promise<PictureSource> {
  const url = URL.createObjectURL(blob);
  const video = createVideo(url);
  try {
    const ready = video.readyState >= 1 || (await once(video, 'loadedmetadata', 10000));
    if (!ready || !video.videoWidth) throw new Error('clip');
    if (!Number.isFinite(video.duration)) {
      // Some browsers record files without writing their length; seeking past the end reveals it.
      video.currentTime = 1e7;
      for (let i = 0; i < 20 && !Number.isFinite(video.duration); i++) await once(video, 'durationchange', 250);
    }
    if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error('clip');
    const hasSound = await clipHasSound(video);
    const { videoWidth: width, videoHeight: height, duration: durationSec } = video;
    if (video.error) throw new Error('clip');
    if (video.readyState < 2 || Math.abs(video.currentTime) > 0.005) {
      const arrival = landing(video, 2000);
      video.currentTime = 0;
      if (video.error || (await arrival) === 'error') throw new Error('clip'); // not even its beginning
    }
    return { width, height, durationSec, url, file: blob, hasSound, pictureAt: pictureList(blob) };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  } finally {
    releaseVideo(video);
  }
}

/** Read only when a clip gives reason to ask. */
function pictureList(blob: Blob): (sec: number) => Promise<number | null> {
  let list: Promise<((sec: number) => Promise<number | null>) | null> | undefined;
  return async (sec) => {
    list ??= import('./clipSound').then(({ listPictures }) => listPictures(blob)).catch(() => null);
    return (await list)?.(sec).catch(() => null) ?? null;
  };
}

async function clipHasSound(video: HTMLVideoElement): Promise<boolean | undefined> {
  const v = video as HTMLVideoElement & { audioTracks?: { length: number }; mozHasAudio?: boolean };
  if (v.audioTracks) {
    if (!v.audioTracks.length && v.readyState < 2) await once(v, 'loadeddata', 1000);
    return v.audioTracks.length > 0;
  }
  return v.mozHasAudio;
}

/** Opens a clip or photo. Rejects when this phone cannot show it. */
export function openPicture(blob: Blob): Promise<PictureSource> {
  return blob.type.startsWith('image/') ? openPhoto(blob) : openClip(blob);
}

/** Far enough off to jump, but not again before the last jump has had time to settle. */
const JUMP_SEC = 0.35;
const JUMP_EVERY_MS = 1200;
/** Off by this much is corrected with a small change of speed, until it is this close again. */
const NUDGE_SEC = 0.03;
const CLOSE_SEC = 0.008;

/** A playing video that shows nothing new for this long is asked whether it should have. */
const QUIET_MS = 1500;
/** A still picture is looked at this long after it was asked for. */
const LOOK_AFTER_MS = 600;
/** Large files on slow phones take their time to jump. */
const LAND_MS = 5000;
/** Browsers report a picture a moment after the jump has landed. */
const REPORT_MS = 500;
const SAME_PICTURE_SEC = 0.25;
/** Clips can end a moment before the length they give. More than this is missing. */
const ENDS_EARLY_SEC = 0.5;
/** Browsers read ahead, so playing already fails this long before the damage. */
const READ_AHEAD_SEC = 0.3;

/**
 * One <video> that follows the studio's clock. Browsers do not play a video on an exact clock, so
 * while playing it is nudged back with tiny speed changes, and only jumps if it falls far behind.
 *
 * It also finds out when the file is damaged. Browsers report an error for damaged sound, but for damaged
 * pictures most say nothing: the video plays on and jumps as if all were well, with an old picture on it.
 * So the pictures that were really shown are compared with the list in the file.
 */
export class ClipLayer {
  /** Whether this browser has ever reported the picture after a jump. Before, its silence means nothing. */
  static tellsPictures = false;

  readonly video: HTMLVideoElement;
  private wantedSec: number | null = null;
  private lastJump = 0;
  private starting = false;
  /** The frame it was last stopped on, until it plays again. */
  private heldAt: number | null = null;
  /** The second of the picture that is on it, as the browser reports it. */
  private shownSec: number | null = null;
  private lastNews = 0;
  private reportId = 0;
  private lookTimer = 0;
  private examining = false;
  private activeVerdict: Promise<number | null> | null = null;
  private lastErrorAt: number | null = null;
  private evictedWhileHidden = false;
  private nudgedAt0 = false;
  /** False once a clip proves its browser is not updating requestVideoFrameCallback on paused seeks. */
  private trustFrameReport = true;
  /** Container edit-list offset between raw packet timestamps and browser mediaTime, calibrated at t=0. */
  private clockOffset: number | null = null;
  private disposed = false;

  constructor(
    private source: PictureSource,
    stage: HTMLElement,
    private onNewFrame: () => void,
    /**
     * Called when the video does not show what it should. The verdict is the second up to which the clip is
     * good, or null when it only stumbled and goes on.
     */
    private onDoubt?: (verdict: Promise<number | null>) => void
  ) {
    this.video = createVideo(source.url!);
    this.video.addEventListener('seeked', this.onSeeked);
    this.video.addEventListener('loadeddata', this.onLoaded);
    this.video.addEventListener('error', this.onError);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.awaitReport();
    // Browsers may stop decoding videos that are not on the page.
    stage.appendChild(this.video);
  }

  picture(): LayerPicture | undefined {
    if (this.video.readyState < 2 || this.video.error || this.examining) return undefined;
    return { image: this.video, width: this.source.width, height: this.source.height };
  }

  /** Whether it already shows something from this second on; playing, it can be a moment ahead. */
  isPast(sec: number): boolean {
    return this.shownSec !== null && this.shownSec >= sec - 0.001;
  }

  // --- what it really shows ----------------------------------------------------------------------

  private awaitReport() {
    if (!this.video.requestVideoFrameCallback) return;
    this.video.cancelVideoFrameCallback(this.reportId);
    this.reportId = this.video.requestVideoFrameCallback((_now, { mediaTime }) => {
      if (this.disposed) return;
      const hasJumped = this.video.paused && this.shownSec !== null && Math.abs(mediaTime - this.shownSec) > SAME_PICTURE_SEC;
      if (hasJumped) ClipLayer.tellsPictures = true;
      if (this.shownSec !== null && Math.abs(mediaTime - this.shownSec) > 0.5) this.lastErrorAt = null;
      this.shownSec = mediaTime;
      this.lastNews = performance.now();
      this.onNewFrame(); // Safari can report a jump a moment before its picture can be drawn
      this.awaitReport();
    });
  }

  /**
   * The file breaks off, though its index promises more. Chrome then says that the clip has ended, at its full
   * length, and would begin again when told to play on.
   */
  private endedBefore(sec: number): boolean {
    return this.video.ended && this.source.durationSec - sec > ENDS_EARLY_SEC;
  }

  /** Whether the picture on it is the one the file has for this second; undefined when that cannot be told. */
  private async isRight(sec: number): Promise<boolean | undefined> {
    if (this.endedBefore(sec)) return false;
    if (this.video.ended) return true;
    const due = await this.source.pictureAt?.(sec);
    if (due === null || due === undefined) return undefined;
    const matches = () => {
      if (this.shownSec === null) return false;
      if (
        this.clockOffset === null &&
        sec < 0.08 &&
        Math.abs(this.video.currentTime - sec) < 0.08 &&
        !this.video.ended
      ) {
        const diff = due - this.shownSec;
        this.clockOffset = Math.abs(diff) > 0.15 && Math.abs(diff) < 2 ? diff : 0;
      }
      return Math.abs(this.shownSec + (this.clockOffset ?? 0) - due) < SAME_PICTURE_SEC;
    };
    for (let waited = 0; waited < REPORT_MS && !matches(); waited += 50) await sleep(50);
    if (matches()) return true;
    return this.trustFrameReport && ClipLayer.tellsPictures && this.shownSec !== null && !document.hidden ? false : undefined;
  }

  /** Goes to a second and sees whether its picture comes. 'mismatch' means decoded ok, only rVFC disagreed. */
  private async probe(sec: number): Promise<'ok' | 'mismatch' | 'failed'> {
    const { video } = this;
    if (this.disposed) return 'failed';
    if (video.error) video.load(); // after an error, nothing else brings it back
    if (video.readyState < 1) await Promise.race([once(video, 'loadedmetadata', LAND_MS), once(video, 'error', LAND_MS)]);
    if (video.error || this.disposed) return 'failed';
    // Assigning currentTime to its existing value when already decoded may not fire 'seeked' in Safari/Chrome.
    const atTarget = Math.abs(video.currentTime - sec) < 0.005;
    if (atTarget && !video.seeking && video.readyState >= 2) {
      if (this.endedBefore(sec)) return 'failed';
      return (await this.isRight(sec)) === false ? 'mismatch' : 'ok';
    }
    const arrival = landing(video, LAND_MS);
    video.currentTime = sec;
    // On iOS Safari, setting currentTime = 0 on a freshly loaded paused video may not trigger a seek or decode.
    if (atTarget && !video.seeking && video.readyState < 2 && this.source.durationSec > 0.05) {
      video.currentTime = Math.min(0.001, Math.max(0, this.source.durationSec - 0.04));
    }
    if ((await arrival) !== 'landed' || video.error || video.readyState < 2 || this.disposed) return 'failed';
    if (this.endedBefore(sec)) return 'failed';
    return (await this.isRight(sec)) === false ? 'mismatch' : 'ok';
  }

  /** The second up to which the clip is good, when the picture for `sec` did not come; null when it comes after all. */
  private async findBreak(sec: number, wasPlaying: boolean, wasError: boolean): Promise<number | null> {
    const end = this.source.durationSec - 0.04;
    const asked = Math.min(Math.max(sec, 0), end);
    let good = this.shownSec !== null && this.shownSec < asked - 0.05 ? this.shownSec : 0;
    let lastPicture = good;
    const tryAt = async (at: number): Promise<'ok' | 'mismatch' | 'failed'> => {
      const outcome = await this.probe(at);
      if (outcome !== 'ok') return outcome;
      good = at;
      lastPicture = this.shownSec ?? at;
      return 'ok';
    };

    // Playing stops a little before the damage, so the place itself may be fine.
    let bad = -1;
    let badProbe: 'ok' | 'mismatch' | 'failed' = 'ok';
    for (const by of wasPlaying ? [0, 0.4, 0.8, 1.2] : [0]) {
      const at = Math.min(end, asked + by);
      const outcome = await tryAt(at);
      if (outcome === 'ok') continue;
      bad = at;
      badProbe = outcome;
      break;
    }
    if (bad < 0) {
      // Never mark a healthy clip whose beginning just decoded cleanly as unreadable (goodSec = 0)
      // after repeated transient iOS audioSession transitions at t = 0 (e.g., recording two voiceovers).
      const isSamePlace =
        wasError && sec > READ_AHEAD_SEC + 0.5 && this.lastErrorAt !== null && Math.abs(this.lastErrorAt - sec) < 1;
      this.lastErrorAt = wasError ? sec : null;
      return isSamePlace ? Math.max(0, sec - READ_AHEAD_SEC) : null;
    }
    const goodOutcome = await tryAt(good);
    if (goodOutcome !== 'ok') {
      const zeroOutcome = good === 0 ? goodOutcome : await tryAt(0);
      if (zeroOutcome !== 'ok') {
        // If both probes decoded cleanly (readyState >= 2, no error, not ended early) and only rVFC
        // mediaTime disagreed even at t=0, Safari simply stopped reporting paused seeks for this occluded <video>.
        if (!wasError && badProbe === 'mismatch' && zeroOutcome === 'mismatch' && this.shownSec !== null) {
          this.trustFrameReport = false;
          return null;
        }
        return 0;
      }
    }
    while (bad - good > 0.1 && !this.disposed) {
      const middle: number = (good + bad) / 2;
      if ((await tryAt(middle)) !== 'ok') bad = middle;
    }
    return Math.max(0, wasError ? good - READ_AHEAD_SEC : Math.min(good, lastPicture));
  }

  /** Finds out whether the clip is damaged here, when there is another sign that it is. */
  async breaksNear(sec: number): Promise<number | null> {
    this.heldAt = null; // as when playing, which fails a little before the damage
    return this.examine(sec, true) ?? null;
  }

  private examine(sec: number, wasError = false): Promise<number | null> | undefined {
    if (this.examining || this.disposed || !this.onDoubt) return;
    const wasPlaying = this.heldAt === null;
    this.examining = true;
    this.video.pause();
    const verdict = this.findBreak(sec, wasPlaying, wasError)
      .catch(() => null)
      .then((goodSec) => {
        this.examining = false;
        this.activeVerdict = null;
        if (this.disposed) return null;
        if (this.video.error || this.video.seeking) this.video.load(); // so that it can show the good part again
        this.heldAt = null;
        this.wantedSec = null;
        this.lastNews = performance.now();
        if (goodSec !== null) this.source.goodSec = Math.min(goodSec, this.source.goodSec ?? Infinity);
        return goodSec;
      });
    this.activeVerdict = verdict;
    this.onDoubt(verdict);
    return verdict;
  }

  private onVisibility = () => {
    if (document.hidden) {
      window.clearTimeout(this.lookTimer);
      return;
    }
    this.onVisible();
  };

  /** Recovers cleanly when returning from the native camera or another app. */
  onVisible() {
    if (this.disposed || this.examining) return;
    this.lastErrorAt = null;
    this.lastNews = performance.now();
    if (this.evictedWhileHidden || this.video.error) {
      this.evictedWhileHidden = false;
      this.video.load();
      const target = this.heldAt;
      this.heldAt = null;
      if (target !== null) this.seek(target);
    } else if (this.heldAt !== null && this.video.readyState < 2) {
      const target = this.heldAt;
      this.heldAt = null;
      this.seek(target);
    }
  }

  private onError = () => {
    if (this.disposed || this.examining || !this.video.error) return;
    if (document.hidden) {
      // iOS Safari routinely evicts hardware video decoders while the native camera or another app is open.
      this.evictedWhileHidden = true;
      return;
    }
    this.examine(this.heldAt ?? this.video.currentTime, true);
  };

  /** Looks after a while whether the still picture that was asked for has come. */
  private lookLater(sec: number, patience = LAND_MS) {
    window.clearTimeout(this.lookTimer);
    this.lookTimer = window.setTimeout(async () => {
      const isOld = () => this.heldAt !== sec || this.examining || this.disposed;
      if (isOld() || document.hidden) return;
      if (this.video.seeking || this.video.readyState < 2) {
        if (
          !this.nudgedAt0 &&
          patience <= LAND_MS - LOOK_AFTER_MS * 2 &&
          !this.video.seeking &&
          this.video.readyState === 1 &&
          !this.video.error &&
          this.source.durationSec > 0.05
        ) {
          this.nudgedAt0 = true;
          this.video.currentTime = Math.min(Math.max(sec, 0.001), Math.max(0, this.source.durationSec - 0.04));
        }
        if (patience > 0) this.lookLater(sec, patience - LOOK_AFTER_MS);
        else this.examine(sec);
        return;
      }
      if ((await this.isRight(sec)) === false && !isOld()) this.examine(sec);
    }, LOOK_AFTER_MS);
  }

  /** A playing video without anything new may just have few pictures. */
  private async askWhyQuiet(sec: number) {
    this.lastNews = performance.now();
    if (document.hidden || this.disposed || this.examining) return;
    if (this.video.paused && !this.video.ended && !this.video.error && !this.video.seeking) {
      // Switching iOS audioSession for voiceover can pause <video>; retry play before suspecting corruption.
      await this.start();
      if (this.disposed || this.heldAt !== null || !this.video.paused) return;
    }
    const isStuck = this.video.seeking || this.video.paused;
    const right = await this.isRight(Math.min(sec, this.source.durationSec - 0.05));
    if (this.heldAt === null && !document.hidden && (right === false || (isStuck && right !== true))) {
      this.examine(sec);
    }
  }

  // --- still pictures ----------------------------------------------------------------------------

  private onLoaded = () => {
    this.awaitReport();
    this.onNewFrame();
  };

  private onSeeked = () => {
    if (this.examining) return;
    const next = this.wantedSec;
    this.wantedSec = null;
    if (next !== null && Math.abs(next - this.video.currentTime) > 0.01) this.video.currentTime = next;
    this.onNewFrame();
  };

  private seek(sec: number) {
    if (this.examining) return;
    const last = Math.min(this.source.durationSec - 0.04, (this.source.goodSec ?? Infinity) - 0.04);
    const target = Math.min(Math.max(sec, 0), Math.max(0, last));
    if (this.heldAt === target && this.video.readyState >= 2) return;
    if (this.heldAt !== target) this.lookLater(target);
    this.heldAt = target;
    if (this.video.seeking) {
      this.wantedSec = target;
      return;
    }
    if (Math.abs(target - this.video.currentTime) > 0.01 || this.video.readyState < 2) this.video.currentTime = target;
  }

  /** Stops on an exact frame and resolves once it can be drawn. */
  async hold(sec: number) {
    this.hush(sec);
    for (let i = 0; i < 10 && (this.video.seeking || this.video.readyState < 2); i++) {
      // On iOS Safari, a freshly loaded paused video at t=0 can stay at readyState 1 until nudged off 0.
      if (
        i === 1 &&
        !this.video.seeking &&
        this.video.readyState === 1 &&
        !this.video.error &&
        this.source.durationSec > 0.05
      ) {
        this.video.currentTime = Math.min(Math.max(sec, 0.001), Math.max(0, this.source.durationSec - 0.04));
      }
      await Promise.race([
        once(this.video, 'seeked', 400),
        once(this.video, 'loadeddata', 400),
        once(this.video, 'canplay', 400),
      ]);
    }
  }

  /** The same, and makes sure that it is the right one. Never resolves when it is not: that is up to the verdict. */
  async holdForSure(sec: number) {
    if (this.activeVerdict) {
      // Wait for an in-flight scrub examination instead of deadlocking export at 0%
      const prior = await this.activeVerdict;
      if (prior !== null) {
        this.onDoubt?.(Promise.resolve(prior));
        await new Promise<never>(() => {});
      }
    }
    await this.hold(sec);
    if (!this.examining && !this.picture() && !this.video.error && !this.disposed) {
      this.video.load();
      this.heldAt = null;
      await this.hold(sec);
    }
    if (!this.examining && this.picture() && (await this.isRight(sec)) !== false) return;
    this.examine(sec);
    await new Promise<never>(() => {});
  }

  /** Paused, showing the frame for this second. */
  hush(sec: number) {
    if (this.examining) return;
    if (!this.video.paused) this.video.pause();
    if (this.video.playbackRate !== 1) this.video.playbackRate = 1;
    this.seek(sec);
  }

  // --- playing -----------------------------------------------------------------------------------

  async start(): Promise<void> {
    if (!this.video.paused || this.video.ended || this.starting || this.examining) return;
    this.starting = true;
    if (this.heldAt !== null) this.lastNews = performance.now();
    this.heldAt = null;
    window.clearTimeout(this.lookTimer);
    try {
      await this.video.play();
    } catch {
      // Paused again before it got going, or the browser refused; follow() tries again.
    } finally {
      this.starting = false;
    }
  }

  /** Playing: called on every frame with the second that should be showing now. */
  follow(sec: number) {
    if (this.examining || sec >= this.source.durationSec - 0.05) return;
    if (this.source.goodSec !== undefined && sec > this.source.goodSec) {
      this.onDoubt?.(Promise.resolve(this.source.goodSec));
      return;
    }
    if (this.endedBefore(sec)) return void this.examine(sec);
    if (this.video.ended) return; // its last picture stays
    if (this.video.paused) void this.start();
    if (performance.now() - this.lastNews > QUIET_MS) void this.askWhyQuiet(sec);
    if (this.video.seeking) return;
    const ahead = this.video.currentTime - sec;
    const now = performance.now();
    if (Math.abs(ahead) > JUMP_SEC && now - this.lastJump > JUMP_EVERY_MS) {
      this.lastJump = now;
      this.video.playbackRate = 1;
      this.video.currentTime = sec;
      return;
    }
    const speed = Math.abs(ahead) > 0.1 ? 0.12 : 0.05;
    const nudging = this.video.playbackRate !== 1;
    if (Math.abs(ahead) > NUDGE_SEC) this.setRate(ahead > 0 ? 1 - speed : 1 + speed);
    else if (nudging && Math.abs(ahead) < CLOSE_SEC) this.setRate(1);
  }

  private setRate(rate: number) {
    if (this.video.playbackRate !== rate) this.video.playbackRate = rate;
  }

  dispose() {
    this.disposed = true;
    window.clearTimeout(this.lookTimer);
    if (this.reportId && this.video.cancelVideoFrameCallback) {
      this.video.cancelVideoFrameCallback(this.reportId);
      this.reportId = 0;
    }
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.video.removeEventListener('seeked', this.onSeeked);
    this.video.removeEventListener('loadeddata', this.onLoaded);
    this.video.removeEventListener('error', this.onError);
    releaseVideo(this.video);
  }
}
