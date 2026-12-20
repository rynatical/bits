import { ALL_FORMATS, BufferSource, Input } from 'mediabunny';
import { vi } from 'vitest';
import { phoneFile, recordedFile, steadily } from './recordedFile.ts';

/**
 * Stand-ins for what the studio needs and jsdom lacks, on a clock the test moves by hand. They behave as Chrome
 * was measured to, and never help: sound that is not connected is not recorded, a canvas remembers what was really
 * drawn, a recorder writes a real file of what it was given, and recorders, microphones and videos can all fail.
 */

// --- tracks and streams ------------------------------------------------------------------------

export class FakeTrack extends EventTarget {
  readyState = 'live';
  muted = false;
  /** What an audio track comes from; a microphone has no node. */
  from?: FakeNode;
  /** What a canvas track has shown. */
  frames: Frame[] = [];
  stop = vi.fn(() => void (this.readyState = 'ended'));
  constructor(readonly kind: string) {
    super();
  }
  /** It ends by itself: a headset that was unplugged, access that was taken away. */
  end() {
    this.readyState = 'ended';
    this.dispatchEvent(new Event('ended'));
    FakeRecorder.all.forEach((r) => r.sourceEnded());
  }
  /** Another app or a call has the microphone: the track stays, but nothing comes out of it. */
  silence(muted = true) {
    this.muted = muted;
    this.dispatchEvent(new Event(muted ? 'mute' : 'unmute'));
  }
}

export class FakeStream {
  constructor(readonly tracks: FakeTrack[] = []) {
    if (tracks.some((t) => !(t instanceof FakeTrack))) throw new TypeError('a stream is made of tracks');
  }
  getTracks = () => this.tracks;
  getAudioTracks = () => this.tracks.filter((t) => t.kind === 'audio');
  getVideoTracks = () => this.tracks.filter((t) => t.kind === 'video');
}

// --- sound -------------------------------------------------------------------------------------

class FakeNode {
  inputs = new Set<FakeNode>();
  outputs = new Set<FakeNode>();
  /** Set on what makes sound by itself, while it does. */
  sounding = false;
  constructor(
    /** How much louder what passes through gets. */
    readonly factor = () => 1
  ) {}
  connect(to: FakeNode) {
    this.outputs.add(to);
    to.inputs.add(this);
    return to;
  }
  disconnect(to?: FakeNode) {
    for (const node of to ? [to] : [...this.outputs]) {
      if (!this.outputs.delete(node)) throw new DOMException('not connected', 'InvalidAccessError');
      node.inputs.delete(this);
    }
  }
  /** How loud this arrives there; null when there is no way to it. */
  loudnessAt(end: FakeNode): number | null {
    if (this === end) return 1;
    const ways = [...this.outputs].map((node) => node.loudnessAt(end)).filter((l) => l !== null);
    return ways.length ? this.factor() * ways.reduce((a, b) => a + b, 0) : null;
  }
  get hasSource(): boolean {
    return this.sounding || [...this.inputs].some((node) => node.hasSource);
  }
}

const param = (value: number) => {
  const it = {
    value,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn((to: number) => void (it.value = to)),
  };
  return it;
};

class FakeGain extends FakeNode {
  gain = param(1);
  constructor() {
    super(() => this.gain.value);
  }
}

export interface PlayedSound {
  buffer: unknown;
  when: number;
  offset: number;
  duration: number;
  node: FakeNode;
  stoppedAt?: number;
}

/** Sound of this length, as decodeAudioData gives it. `level` 0 is complete silence. */
export const fakeBuffer = (duration: number, level = 0.3) => ({
  duration,
  sampleRate: 48000,
  numberOfChannels: 1,
  getChannelData: () => new Float32Array(Math.round(duration * 100)).fill(level),
});

export class FakeAudioContext extends EventTarget {
  static last: FakeAudioContext;
  static startState = 'running';
  state = FakeAudioContext.startState;
  currentTime = 100;
  destination = new FakeNode();
  played: PlayedSound[] = [];
  players: { el: HTMLMediaElement; node: FakeNode }[] = [];
  /** Where sounds were tapped for a recording. */
  taps: (FakeNode & { stream: FakeStream })[] = [];
  resume = vi.fn(async () => {});
  close = vi.fn(async () => void (this.state = 'closed'));
  /** Reads what is there. Anything that is not a sound file is refused, as browsers do. */
  decodeAudioData = vi.fn(async (data: ArrayBuffer): Promise<unknown> => {
    const input = new Input({ source: new BufferSource(data), formats: ALL_FORMATS });
    const track = (await input.canRead()) ? await input.getPrimaryAudioTrack() : null;
    if (!track) throw new DOMException('Unable to decode audio data', 'EncodingError');
    return fakeBuffer(await track.computeDuration());
  });

  constructor() {
    super();
    FakeAudioContext.last = this;
  }
  createGain = () => new FakeGain();
  /** The studio's limiter takes the sound at half and gives it back whole. */
  createWaveShaper = () => (this.limiter = new FakeNode(() => 2));
  private limiter = new FakeNode();
  /** The clicks of the app's buttons. */
  createOscillator = () => Object.assign(new FakeNode(), { type: 'sine', frequency: param(440), start: vi.fn(), stop: vi.fn() });
  createConstantSource() {
    const node = Object.assign(new FakeNode(), { start: () => void (node.sounding = true) });
    return node;
  }
  createMediaElementSource(el: HTMLMediaElement) {
    const node = new FakeNode();
    Object.defineProperty(node, 'sounding', { get: () => !el.paused && !el.muted });
    this.players.push({ el, node });
    return node;
  }
  /** A browser would hand out a silent track. Here nothing can pass for sound: no connection, no track. */
  createMediaStreamDestination() {
    const track = new FakeTrack('audio');
    const node = Object.assign(new FakeNode(), {
      stream: { getAudioTracks: () => (node.inputs.size > 0 ? [track] : []) } as unknown as FakeStream,
    });
    track.from = node;
    this.taps.push(node);
    return node;
  }
  createBufferSource() {
    let sound: PlayedSound;
    const node = Object.assign(new FakeNode(), {
      buffer: null as unknown,
      onended: null,
      start: (when: number, offset: number, duration: number) => {
        node.sounding = true;
        sound = { buffer: node.buffer, when, offset, duration, node };
        this.played.push(sound);
      },
      stop: (at: number) => void (sound.stoppedAt = at),
    });
    return node;
  }
  /** How loud everything together reaches the speaker; 0 when it is off. */
  get speaker() {
    return (this.limiter.loudnessAt(this.destination) ?? 0) / 2;
  }
  interrupt() {
    this.state = 'interrupted';
    this.dispatchEvent(new Event('statechange'));
  }
}

// --- the recorder --------------------------------------------------------------------------------

/** What a finished recording holds, next to the file itself. */
interface Take {
  frames: Frame[];
  sounds: { buffer: unknown; at: number; offset: number; duration: number; volume: number }[];
  /** Sounds that were played from their file, and how loud. */
  files: Record<string, number>;
}

/** Encoders are behind by this much when they are stopped. */
const SOUND_BEHIND_SEC = 0.1;

export class FakeRecorder extends EventTarget {
  static all: FakeRecorder[] = [];
  static isTypeSupported = (type: string) => type.includes('mp4');
  /** What goes wrong while a file is written. */
  static spoil = (content: { frames: number[]; soundSec: number }) => content;
  /** The standard has it stop when its tracks have ended. Not every browser may keep to that. */
  static stopsWithItsTracks = true;
  state = 'inactive';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onstart: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readonly mimeType: string;
  take: Take = { frames: [], sounds: [], files: {} };
  private since = 0;
  private heardFrom = 0;
  /** How loud each sound reached it while it played. */
  private heard = new Map<PlayedSound, number>();
  private heardFiles: Record<string, number> = {};
  private firstFrame: number[] = [];
  constructor(
    readonly stream: FakeStream,
    readonly options: MediaRecorderOptions
  ) {
    super();
    this.mimeType = options.mimeType ?? '';
    FakeRecorder.all.push(this);
  }
  private emit(type: 'start' | 'stop' | 'error' | 'dataavailable', more = {}) {
    const event = Object.assign(new Event(type), more);
    this.dispatchEvent(event);
    (this[`on${type}`] as ((e: Event) => void) | null)?.(event);
  }
  start() {
    if (this.stream.getTracks().every((t) => t.readyState === 'ended')) throw new DOMException('no tracks', 'NotSupportedError');
    this.state = 'recording';
    this.since = performance.now() / 1000;
    this.heardFrom = FakeAudioContext.last?.currentTime ?? 0;
    // A recorder starts with the picture the stream already shows.
    this.firstFrame = this.stream.getVideoTracks().map((t) => Math.max(0, t.frames.length - 1));
    queueMicrotask(() => this.emit('start'));
  }
  stop() {
    if (this.state === 'inactive') throw new DOMException('not recording', 'InvalidStateError');
    this.finish();
  }
  listen() {
    const [audio] = this.stream.getAudioTracks();
    if (this.state !== 'recording' || !audio?.from) return;
    const { played, players: files, currentTime: now } = FakeAudioContext.last;
    for (const { el, node } of files) {
      const loudness = node.sounding ? node.loudnessAt(audio.from) : null;
      if (loudness !== null) this.heardFiles[nameOfUrl(el.src)] = loudness;
    }
    for (const sound of played) {
      if (sound.stoppedAt !== undefined || now < sound.when || now >= sound.when + sound.duration) continue;
      const loudness = sound.node.loudnessAt(audio.from);
      if (loudness !== null) this.heard.set(sound, loudness);
    }
  }
  /** What it was recording is gone. */
  sourceEnded() {
    if (FakeRecorder.stopsWithItsTracks && this.state === 'recording' && this.stream.getTracks().every((t) => t.readyState === 'ended')) this.finish();
  }
  /** The encoder gives up, for lack of memory for one. What it had is handed over, as the standard says. */
  fail() {
    this.emit('error', { error: new DOMException('encoder', 'EncodingError') });
    this.finish();
  }
  private finish() {
    this.state = 'inactive';
    const ran = performance.now() / 1000 - this.since;
    const heard = (FakeAudioContext.last?.currentTime ?? 0) - this.heardFrom;
    const [audio] = this.stream.getAudioTracks();
    const isMicrophone = audio !== undefined && !audio.from;
    const hasSound = isMicrophone || audio?.from?.hasSource;
    this.take = {
      frames: this.stream.getVideoTracks().flatMap((t, i) => t.frames.slice(this.firstFrame[i])).map((f) => ({ ...f, at: f.at - this.since })),
      sounds: [...this.heard].map(([{ buffer, when, offset, duration }, volume]) => ({ buffer, at: when - this.heardFrom, offset, duration, volume })),
      files: this.heardFiles,
    };
    // Chrome waits for a sound that never comes and writes only the beginning of the picture.
    const frames = this.take.frames.map((f) => Math.max(0, f.at)).filter((at) => hasSound || !audio || at < 0.5);
    const soundSec = hasSound ? Math.max(0, (isMicrophone ? ran : heard) - SOUND_BEHIND_SEC) : 0;
    const content = FakeRecorder.spoil({ frames, soundSec });
    const isEmpty = !content.frames.length && !content.soundSec;
    void (isEmpty ? Promise.resolve(new Uint8Array(0)) : recordedFile(content)).then((bytes) => {
      this.emit('dataavailable', { data: new Blob([bytes as BlobPart], { type: this.mimeType }) });
      this.emit('stop');
    });
  }
}

// --- the canvas ------------------------------------------------------------------------------------

/** One picture of a canvas. */
export interface Frame {
  at: number;
  /** Everything in it, from the back to the front: "clip@3.20" is the clip at that second of it. */
  shows: string[];
  /** How bright the middle is, 0 to 1. Clips and photos are 0.5 all over. */
  light: number;
}

interface Painted {
  frame: Frame;
  /** Everything ever drawn, by name. */
  all: string[];
  boxes: Record<string, [x: number, y: number, width: number, height: number]>;
  fresh: boolean;
  streams: FakeTrack[];
}
const painted = new Map<HTMLCanvasElement, Painted>();
export function paintingOf(canvas: HTMLCanvasElement): Painted {
  if (!painted.has(canvas)) {
    painted.set(canvas, { frame: { at: 0, shows: [], light: 0 }, all: [], boxes: {}, fresh: false, streams: [] });
  }
  return painted.get(canvas)!;
}

const nameOf = (image: unknown): string => {
  if (image instanceof HTMLVideoElement) return nameOfUrl(image.src);
  if (image instanceof HTMLImageElement) return nameOfUrl(image.src);
  return paintingOf(image as HTMLCanvasElement).frame.shows[0] ?? 'nothing';
};
const nameOfUrl = (url: string) => url.replace('blob:', '');
const GRAY = 0.5;

/** The blends of the compositing standard, for the gray fills the studio uses. */
function blend(under: number, op: string, gray: number, alpha: number): number {
  const mixed =
    op === 'color-dodge' ? (under === 0 ? 0 : gray >= 1 ? 1 : Math.min(1, under / (1 - gray)))
    : op === 'color-burn' ? (under === 1 ? 1 : gray <= 0 ? 0 : 1 - Math.min(1, (1 - under) / gray))
    : op === 'source-over' ? gray
    : NaN;
  return under * (1 - alpha) + mixed * alpha;
}

function fakeContext(canvas: HTMLCanvasElement) {
  const paint = paintingOf(canvas);
  const state = { globalCompositeOperation: 'source-over', globalAlpha: 1, fillStyle: '#000' };
  const covers = (x: number, y: number, w: number, h: number) => x <= 0 && y <= 0 && x + w >= canvas.width && y + h >= canvas.height;
  const show = (name: string) => {
    paint.frame.shows.push(name);
    paint.all.push(name);
    paint.fresh = true;
  };
  const known: Record<string, unknown> = {
    measureText: (s: string) => ({ width: Array.from(s).length * (parseFloat(/[\d.]+px/.exec(String(ctx.font))?.[0] ?? '20') / 2) }),
    drawImage: (image: CanvasImageSource, x = 0, y = 0, w = canvas.width, h = canvas.height) => {
      if (image instanceof HTMLVideoElement && image.readyState < 2) return; // browsers draw nothing then
      const name = nameOf(image);
      if (covers(x, y, w, h)) {
        paint.frame = { at: 0, shows: [], light: GRAY };
      }
      paint.boxes[name] = [x, y, w, h];
      show(image instanceof HTMLVideoElement ? `${name}@${fakeVideo(image).shown.toFixed(2)}` : name);
    },
    fillRect: (x: number, y: number, w: number, h: number) => {
      paint.fresh = true;
      if (!covers(x, y, w, h)) return;
      const level = /rgb\((\d+)/.exec(state.fillStyle)?.[1];
      paint.frame.light = blend(paint.frame.light, state.globalCompositeOperation, level ? Number(level) / 255 : 0, state.globalAlpha);
    },
    fillText: (text: string, x: number, y: number) => {
      paint.boxes[`text:${text}`] = [x, y, 0, 0];
      show(`text:${text}`);
    },
  };
  const ctx = new Proxy({ ...state } as Record<string, unknown>, {
    get: (target, key: string) => known[key] ?? (key in target ? target[key] : () => {}),
    set: (target, key: string, value) => {
      target[key] = value;
      if (key in state) Object.assign(state, { [key]: value });
      return true;
    },
  });
  return ctx;
}

// --- videos ------------------------------------------------------------------------------------------

export interface VideoFile {
  sec: number;
  width: number;
  height: number;
  fps: number;
  /** 0 for a clip without sound. */
  soundSec: number;
  /** From this second on the file is damaged. */
  breaksAt: number;
  /**
   * What Chrome does there: damaged sound is an error. Damaged pictures are none: the video plays on and
   * jumps as if all were well, with the last good picture on it. 'hang' is a browser that just waits.
   */
  breaksHow: 'error' | 'freeze' | 'hang';
  /**
   * The file has no more from here on, though its index promises the rest. Chrome says nothing but that the
   * clip has ended, at its full length; told to play on, it begins again.
   */
  stopsAt: number;
  /** The decoder gives up here once, and is fine after it was started again. */
  glitchesAt: number;
  /** How fast it really plays when told to play at normal speed. */
  speed: number;
  /** How long a jump takes. */
  jumpMs: number;
  refusesToPlay: boolean;
}
const GOOD: VideoFile = {
  sec: 12,
  width: 1080,
  height: 1920,
  fps: 30,
  soundSec: 12,
  breaksAt: Infinity,
  breaksHow: 'error',
  stopsAt: Infinity,
  glitchesAt: Infinity,
  speed: 1,
  jumpMs: 20,
  refusesToPlay: false,
};
/** Making a real file takes a moment, so each kind is made once. */
const madeFiles = new Map<string, Promise<Uint8Array>>();

type FrameCallback = (now: number, data: { mediaTime: number }) => void;
interface Player {
  file: VideoFile | null;
  ready: number;
  error: { code: number } | null;
  /** The second it stands at, and the second of the picture on it; -1 when there is none. */
  t: number;
  shown: number;
  paused: boolean;
  rate: number;
  jump: { to: number; leftMs: number } | null;
  openingMs: number;
  callbacks: Map<number, FrameCallback>;
}
const players = new Map<HTMLMediaElement, Player>();
let files = new Map<string, VideoFile>();
const fakeVideo = (el: HTMLMediaElement): Player => {
  if (!players.has(el)) {
    players.set(el, { file: null, ready: 0, error: null, t: 0, shown: -1, paused: true, rate: 1, jump: null, openingMs: -1, callbacks: new Map() });
  }
  return players.get(el)!;
};
const fire = (el: HTMLMediaElement, name: string) => void el.dispatchEvent(new Event(name));

function reload(el: HTMLMediaElement) {
  const url = el.getAttribute('src');
  const was = fakeVideo(el);
  Object.assign(was, { file: null, ready: 0, error: null, t: 0, shown: -1, paused: true, jump: null, openingMs: url ? 20 : -1 });
}

function breakDown(el: HTMLMediaElement, p: Player) {
  p.error = { code: 3 };
  p.jump = null;
  fire(el, 'error');
  if (!p.paused) {
    p.paused = true;
    fire(el, 'pause');
  }
}

function present(p: Player, sec: number) {
  const { file } = p;
  const frame = Math.floor(Math.min(sec, file!.sec - 0.001) * file!.fps + 1e-6) / file!.fps;
  if (frame === p.shown || frame >= file!.breaksAt || frame >= file!.stopsAt) return;
  p.shown = frame;
  if (!reportsFrames) return;
  const waiting = [...p.callbacks.values()];
  p.callbacks.clear();
  for (const callback of waiting) callback(performance.now(), { mediaTime: frame });
}

function end(el: HTMLMediaElement, p: Player) {
  p.t = p.file!.sec;
  p.paused = true;
  fire(el, 'pause');
  fire(el, 'ended');
}

function runVideo(el: HTMLMediaElement, ms: number) {
  const p = fakeVideo(el);
  if (p.openingMs >= 0) {
    p.openingMs -= ms;
    if (p.openingMs >= 0) return;
    const url = el.getAttribute('src')!;
    const file = files.get(nameOfUrl(url));
    if (!file) return void breakDown(el, p);
    Object.assign(p, { file, ready: 1 });
    fire(el, 'loadedmetadata');
    if (p.jump) return;
    if (file.breaksAt <= 0) return file.breaksHow === 'error' ? breakDown(el, p) : undefined;
    p.ready = 4; // and a picture
    present(p, 0);
    fire(el, 'loadeddata');
    return;
  }
  if (!p.file || p.error) return;
  if (p.jump) {
    p.jump.leftMs -= ms;
    if (p.jump.leftMs > 0) return;
    const { to } = p.jump;
    const isGood = to < p.file.breaksAt;
    if (!isGood && p.file.breaksHow === 'error') return void breakDown(el, p);
    if (!isGood && (p.file.breaksHow === 'hang' || p.file.breaksAt <= 0)) return;
    p.jump = null;
    const first = p.shown < 0;
    p.ready = 4;
    if (isGood) present(p, to);
    if (first) fire(el, 'loadeddata');
    if (to >= p.file.stopsAt) p.t = p.file.sec;
    fire(el, 'seeked');
    if (to >= p.file.stopsAt) end(el, p);
    return;
  }
  if (p.paused) return;
  const next = p.t + (ms / 1000) * p.rate * p.file.speed;
  if (next >= p.file.glitchesAt) {
    p.file.glitchesAt = Infinity;
    return void breakDown(el, p);
  }
  if (next >= p.file.breaksAt && p.file.breaksHow === 'error') return void breakDown(el, p);
  if (next >= p.file.breaksAt && p.file.breaksHow === 'hang') return void (p.ready = 2);
  p.t = Math.min(next, p.file.sec);
  if (p.t < p.file.breaksAt) present(p, p.t);
  if (p.t >= Math.min(p.file.sec, p.file.stopsAt)) end(el, p);
}

const sizeProps: PropertyDescriptorMap & ThisType<HTMLMediaElement> = {
  videoWidth: { get() { return fakeVideo(this).file?.width ?? 0; } },
  videoHeight: { get() { return fakeVideo(this).file?.height ?? 0; } },
};
let callbackId = 0;
/** Whether the browser tells which picture of a video it shows. */
let reportsFrames = true;
const playerProps: PropertyDescriptorMap & ThisType<HTMLMediaElement> = {
  src: {
    get() {
      return this.getAttribute('src') ?? '';
    },
    set(url: string) {
      this.setAttribute('src', url);
      reload(this);
    },
  },
  readyState: { get() { return fakeVideo(this).ready; } },
  error: { get() { return fakeVideo(this).error; } },
  paused: { get() { return fakeVideo(this).paused; } },
  ended: { get() { const p = fakeVideo(this); return !p.jump && p.file !== null && p.t >= p.file.sec; } },
  seeking: { get() { return fakeVideo(this).jump !== null; } },
  duration: { get() { return fakeVideo(this).file?.sec ?? NaN; } },
  playbackRate: {
    get() { return fakeVideo(this).rate; },
    set(rate: number) { fakeVideo(this).rate = rate; },
  },
  currentTime: {
    get() { return fakeVideo(this).t; },
    set(sec: number) {
      const p = fakeVideo(this);
      if (p.error || !this.getAttribute('src')) return;
      p.t = Math.min(sec, p.file?.sec ?? sec);
      p.ready = Math.min(p.ready, 1);
      p.jump = { to: p.t, leftMs: files.get(nameOfUrl(this.getAttribute('src')!))?.jumpMs ?? 20 };
    },
  },
  load: { value() { reload(this); } },
  play: {
    async value() {
      const p = fakeVideo(this);
      if (p.error || p.file?.refusesToPlay) throw new DOMException('cannot play', p.error ? 'NotSupportedError' : 'NotAllowedError');
      if (this.ended) this.currentTime = 0; // a clip that has ended begins again
      p.paused = false;
      fire(this, 'play');
    },
  },
  pause: {
    value() {
      const p = fakeVideo(this);
      if (p.paused) return;
      p.paused = true;
      fire(this, 'pause');
    },
  },
  requestVideoFrameCallback: {
    value(callback: FrameCallback) {
      fakeVideo(this).callbacks.set(++callbackId, callback);
      return callbackId;
    },
  },
  cancelVideoFrameCallback: { value(id: number) { fakeVideo(this).callbacks.delete(id); } },
};

// --- all of it ------------------------------------------------------------------------------------------

const realTimeout = globalThis.setTimeout;

/** Runs animation frames, timers, sound and videos by hand; `advance` moves them all along together. */
export function installStudioFakes() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  FakeRecorder.all = [];
  FakeAudioContext.startState = 'running';
  painted.clear();
  players.clear();
  files = new Map();
  reportsFrames = true;
  FakeRecorder.spoil = (content) => content;
  FakeRecorder.stopsWithItsTracks = true;
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  vi.stubGlobal('MediaStream', FakeStream);

  const undo: (() => void)[] = [];
  const replace = (on: object, props: PropertyDescriptorMap) => {
    for (const [key, to] of Object.entries(props)) {
      const was = Object.getOwnPropertyDescriptor(on, key);
      Object.defineProperty(on, key, { configurable: true, ...to });
      undo.push(() => (was ? Object.defineProperty(on, key, was) : Reflect.deleteProperty(on, key)));
    }
  };
  replace(HTMLMediaElement.prototype, playerProps);
  replace(HTMLVideoElement.prototype, sizeProps);
  replace(HTMLImageElement.prototype, {
    decode: { value: async () => {} },
    naturalWidth: { get: () => 600 },
    naturalHeight: { get: () => 800 },
  });
  const contexts = new WeakMap<HTMLCanvasElement, object>();
  replace(HTMLCanvasElement.prototype, {
    getContext: {
      value(this: HTMLCanvasElement) {
        if (!contexts.has(this)) contexts.set(this, fakeContext(this));
        return contexts.get(this);
      },
    },
    toDataURL: {
      value(this: HTMLCanvasElement) {
        return `data:image/jpeg;base64,${btoa(`\xff\xd8${paintingOf(this).frame.shows.join(',')}\xff\xd9`)}`;
      },
    },
    captureStream: {
      value(this: HTMLCanvasElement) {
        const track = new FakeTrack('video');
        const paint = paintingOf(this);
        // It begins with whatever the canvas shows at that moment.
        track.frames.push({ ...paint.frame, at: performance.now() / 1000 });
        paint.streams.push(track);
        return new FakeStream([track]);
      },
    },
  });
  replace(URL, {
    createObjectURL: { writable: true, value: vi.fn((blob: Blob) => `blob:${(blob as File).name ?? 'made'}`) },
    revokeObjectURL: { writable: true, value: vi.fn() },
  });

  const showCanvases = () => {
    for (const paint of painted.values()) {
      if (!paint.fresh) continue;
      paint.fresh = false;
      for (const track of paint.streams) {
        if (track.readyState === 'live') track.frames.push({ ...paint.frame, shows: [...paint.frame.shows], at: performance.now() / 1000 });
      }
    }
  };
  const pass = async (ms: number, withSound: boolean) => {
    if (withSound && FakeAudioContext.last?.state === 'running') FakeAudioContext.last.currentTime += ms / 1000;
    for (const el of [...players.keys()]) runVideo(el, ms);
    await vi.advanceTimersByTimeAsync(ms);
    showCanvases();
    FakeRecorder.all.forEach((r) => r.listen());
  };
  const advance = async (sec: number, withSound = true) => {
    for (let left = Math.round(sec * 50); left > 0; left--) await pass(20, withSound);
  };
  return {
    advance,
    /** Time passes, but the phone is too busy to go on with the sound. */
    stall: (sec: number) => advance(sec, false),
    settle: () => vi.advanceTimersByTimeAsync(0),
    /** Lets time pass until something has happened. Files are really read and written meanwhile. */
    until: async (done: () => unknown) => {
      for (let i = 0; i < 2000; i++) {
        if (done()) return;
        await new Promise((r) => realTimeout(r, 1));
        await pass(20, true);
      }
      throw new Error(`still not: ${done}`);
    },
    /** A file from a phone, with a video or photo of this kind in it. */
    file: async (name: string, over: Partial<VideoFile> & { type?: string } = {}) => {
      const { type = 'video/mp4', ...video } = over;
      const kind = { ...GOOD, soundSec: over.sec ?? GOOD.sec, ...video };
      files.set(name, kind);
      if (type.startsWith('image/')) return new File([new Uint8Array([0xff, 0xd8, 0xff]), 'Exif Apple iPhone'], name, { type });
      const [sec, soundSec] = [kind.sec, kind.soundSec].map((s) => Math.min(s, kind.stopsAt));
      const content = [sec, kind.fps, soundSec].join();
      if (!madeFiles.has(content)) madeFiles.set(content, phoneFile({ frames: steadily(sec, kind.fps), soundSec }));
      return new File([(await madeFiles.get(content)!) as BlobPart], name, { type });
    },
    neverReportsFrames: () => void (reportsFrames = false),
    /** The players that show this file, the oldest first. */
    playersOf: (name: string) => [...players.keys()].filter((el) => el.getAttribute('src') === `blob:${name}`),
    restore: () => {
      undo.reverse().forEach((back) => back());
      vi.useRealTimers();
      vi.unstubAllGlobals();
    },
  };
}
