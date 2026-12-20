import { vi } from 'vitest';
import { box } from './hugeFile.ts';

/** Stand-ins for what the studio's engine needs and jsdom lacks, on a clock the test moves by hand. */

export interface PlayedSound {
  buffer: unknown;
  when: number;
  offset: number;
  duration: number;
  volume: number;
  stoppedAt?: number;
}

const fakeTrack = (kind: string) => {
  const track = { kind, readyState: 'live', stop: vi.fn(() => void (track.readyState = 'ended')) };
  return track;
};
type FakeTrack = ReturnType<typeof fakeTrack>;

export class FakeStream {
  constructor(readonly tracks: FakeTrack[] = []) {}
  getTracks = () => this.tracks;
  getAudioTracks = () => this.tracks.filter((t) => t.kind === 'audio');
  getVideoTracks = () => this.tracks.filter((t) => t.kind === 'video');
}

class FakeNode {
  outputs = new Set<FakeNode>();
  gain = {
    value: 1,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn((value: number) => void (this.gain.value = value)),
  };
  connect(to: FakeNode) {
    this.outputs.add(to);
    return to;
  }
  disconnect(to?: FakeNode) {
    if (to) this.outputs.delete(to);
    else this.outputs.clear();
  }
}

export class FakeAudioContext extends EventTarget {
  static last: FakeAudioContext;
  static startState = 'running';
  state = FakeAudioContext.startState;
  currentTime = 100;
  destination = new FakeNode();
  played: PlayedSound[] = [];
  captured = new FakeStream([fakeTrack('audio')]);
  gains: FakeNode[] = [];
  resume = vi.fn(async () => {});
  decodeAudioData = vi.fn(async (_data: ArrayBuffer): Promise<unknown> => ({ sampleRate: 48000, duration: 12 }));
  close = vi.fn(async () => void (this.state = 'closed'));

  constructor() {
    super();
    FakeAudioContext.last = this;
  }
  createGain() {
    const node = new FakeNode();
    this.gains.push(node);
    return node;
  }
  createWaveShaper = () => new FakeNode();
  /** The clicks of the app's buttons. */
  createOscillator = () => Object.assign(new FakeNode(), { type: 'sine', frequency: new FakeNode().gain, start: vi.fn(), stop: vi.fn() });
  createConstantSource = () => Object.assign(new FakeNode(), { start: vi.fn() });
  createMediaStreamDestination = () => Object.assign(new FakeNode(), { stream: this.captured });
  createBufferSource() {
    const { played } = this;
    const node = Object.assign(new FakeNode(), {
      buffer: null as unknown,
      onended: null,
      start: (when: number, offset: number, duration: number) => {
        const [edge] = node.outputs;
        const [volume] = edge.outputs;
        sound = { buffer: node.buffer, when, offset, duration, volume: volume.gain.value };
        played.push(sound);
      },
      stop: (at: number) => void (sound.stoppedAt = at),
    });
    let sound: PlayedSound;
    return node;
  }
  /** The last gain before the loudspeaker. */
  get speaker() {
    return this.gains.find((g) => g.outputs.has(this.destination))!.gain.value;
  }
  interrupt() {
    this.state = 'interrupted';
    this.dispatchEvent(new Event('statechange'));
  }
}

export class FakeRecorder {
  static all: FakeRecorder[] = [];
  static isTypeSupported = (type: string) => type.includes('mp4');
  state = 'inactive';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onstart: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readonly mimeType: string;
  constructor(
    readonly stream: FakeStream,
    readonly options: MediaRecorderOptions
  ) {
    this.mimeType = options.mimeType ?? '';
    FakeRecorder.all.push(this);
  }
  start() {
    this.state = 'recording';
    queueMicrotask(() => this.onstart?.());
  }
  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob([box('ftyp', 'isom', 4) as BlobPart, 'recorded'], { type: this.mimeType }) });
    this.onstop?.();
  }
}

/** The preview canvas: remembers what was drawn, and what had been drawn when its stream began. */
export function fakeCanvas() {
  const drawn: string[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (target, key: string) => {
      if (key in target) return target[key];
      if (key === 'measureText') return (s: string) => ({ width: s.length * 10 });
      return (...args: unknown[]) => {
        if (key === 'drawImage') drawn.push(String((args[0] as { name?: string }).name));
        if (key === 'fillText') drawn.push(`text:${args[0]}`);
      };
    },
    set: (target, key: string, value) => {
      target[key] = value;
      return true;
    },
  });
  const video = fakeTrack('video');
  const canvas = {
    width: 2,
    height: 2,
    drawn,
    drawnBeforeStream: -1,
    video,
    getContext: () => ctx,
    toDataURL: () => `data:image/jpeg;base64,${btoa('\xff\xd8\xff\xd9')}`,
    captureStream: () => {
      if (canvas.drawnBeforeStream < 0) canvas.drawnBeforeStream = drawn.length;
      return new FakeStream([video]);
    },
  };
  return canvas;
}

/** Runs animation frames and timers by hand; `advance` moves the audio clock along with them. */
export function installStudioFakes() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  FakeRecorder.all = [];
  FakeAudioContext.startState = 'running';
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  vi.stubGlobal('MediaStream', FakeStream);
  const advance = async (sec: number) => {
    for (let left = Math.round(sec * 50); left > 0; left--) {
      if (FakeAudioContext.last.state === 'running') FakeAudioContext.last.currentTime += 0.02;
      await vi.advanceTimersByTimeAsync(20);
    }
  };
  return {
    advance,
    /** Time passes, but the phone is too busy to go on with the sound. */
    stall: (sec: number) => vi.advanceTimersByTimeAsync(sec * 1000),
    settle: () => vi.advanceTimersByTimeAsync(0),
    restore: () => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    },
  };
}
