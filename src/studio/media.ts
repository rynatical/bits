// Opens clips and photos, and keeps <video> elements in step with the studio's clock.
import { LayerPicture } from './picture';

/** An opened clip or photo. Clips are played from `url`; photos are kept as a canvas. */
export interface PictureSource {
  width: number;
  height: number;
  /** Infinity for a photo. */
  durationSec: number;
  url?: string;
  photo?: HTMLCanvasElement;
  /** Whether a clip carries sound, where the browser says. */
  hasSound?: boolean;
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
    return { width: video.videoWidth, height: video.videoHeight, durationSec: video.duration, url, hasSound };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  } finally {
    releaseVideo(video);
  }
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

/**
 * One <video> that follows the studio's clock. Browsers do not play a video on an exact clock, so
 * while playing it is nudged back with tiny speed changes, and only jumps if it falls far behind.
 */
export class ClipLayer {
  readonly video: HTMLVideoElement;
  private wantedSec: number | null = null;
  private lastJump = 0;
  private starting = false;
  /** The frame it was last stopped on, until it plays again. */
  private heldAt: number | null = null;

  constructor(
    private source: PictureSource,
    stage: HTMLElement,
    private onNewFrame: () => void
  ) {
    this.video = createVideo(source.url!);
    this.video.addEventListener('seeked', this.onSeeked);
    this.video.addEventListener('loadeddata', this.onNewFrame);
    // Browsers may stop decoding videos that are not on the page.
    stage.appendChild(this.video);
    this.seek(0);
  }

  picture(): LayerPicture | undefined {
    if (this.video.readyState < 2) return undefined;
    return { image: this.video, width: this.source.width, height: this.source.height };
  }

  private onSeeked = () => {
    const next = this.wantedSec;
    this.wantedSec = null;
    if (next !== null && Math.abs(next - this.video.currentTime) > 0.01) this.video.currentTime = next;
    this.onNewFrame();
    // Safari can report the seek a moment before the new frame can be drawn.
    this.video.requestVideoFrameCallback?.(() => this.onNewFrame());
  };

  private seek(sec: number) {
    const target = Math.min(Math.max(sec, 0), Math.max(0, this.source.durationSec - 0.04));
    if (this.heldAt === target && this.video.readyState >= 2) return;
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
      await Promise.race([once(this.video, 'seeked', 400), once(this.video, 'loadeddata', 400)]);
    }
  }

  /** Paused, showing the frame for this second. */
  hush(sec: number) {
    if (!this.video.paused) this.video.pause();
    this.video.playbackRate = 1;
    this.seek(sec);
  }

  async start(): Promise<void> {
    if (!this.video.paused || this.starting) return;
    this.starting = true;
    this.heldAt = null;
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
    if (sec >= this.source.durationSec - 0.05) return;
    if (this.video.paused) void this.start();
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
    this.video.removeEventListener('seeked', this.onSeeked);
    this.video.removeEventListener('loadeddata', this.onNewFrame);
    releaseVideo(this.video);
  }
}
