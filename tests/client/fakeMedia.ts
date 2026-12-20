import { vi } from 'vitest';

/** A microphone and MediaRecorder for jsdom, with a clock the test moves by hand. */
export function installFakeMicrophone(opts: { denied?: boolean; missing?: boolean; muted?: boolean } = {}) {
  const track = Object.assign(new EventTarget(), { muted: Boolean(opts.muted), stop: () => void (state.stopped = true) });
  const state = { stopped: false, recorder: undefined as FakeRecorder | undefined };
  /** How long somebody takes to allow it */
  let asking: Promise<unknown> | undefined;
  let now = 1_000_000;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);

  class FakeRecorder {
    static isTypeSupported = (type: string) => type.startsWith('audio/mp4');
    state = 'inactive';
    mimeType = 'audio/mp4;codecs=mp4a.40.2';
    ondataavailable: ((ev: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    start() {
      this.state = 'recording';
      state.recorder = this;
    }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob(['sound'], { type: this.mimeType }) });
      this.onstop?.();
    }
  }
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => {
        await asking;
        if (opts.denied || opts.missing) throw new DOMException('no', opts.denied ? 'NotAllowedError' : 'NotFoundError');
        return { getTracks: () => [track], getAudioTracks: () => [track] };
      }),
    },
  });

  return {
    get stopped() {
      return state.stopped;
    },
    advance(ms: number) {
      now += ms;
    },
    asksFor(answer: Promise<unknown>) {
      asking = answer;
    },
    isRecording: () => state.recorder?.state === 'recording',
    /** A call takes the microphone, and gives it back. The recorder runs on meanwhile. */
    mute(muted = true) {
      track.muted = muted;
      track.dispatchEvent(new Event(muted ? 'mute' : 'unmute'));
    },
    /** It is gone, like a headset that is taken off. The recorder runs on here, which some do. */
    end: () => void track.dispatchEvent(new Event('ended')),
    /** The recorder gives up by itself */
    breakOff: () => state.recorder!.stop(),
    restore() {
      clock.mockRestore();
      vi.unstubAllGlobals();
      Reflect.deleteProperty(navigator, 'mediaDevices');
    },
  };
}

/** Playback for jsdom: play and pause change `paused` and fire their events. Undo with vi.restoreAllMocks(). */
export function installFakePlayback() {
  const playing = new Set<HTMLMediaElement>();
  const state = {
    playing,
    audible: () => [...playing].filter((el) => !el.muted),
    /** Whether the browser refuses to start this one. */
    refuse: (_: HTMLVideoElement): boolean => false,
    restore: () => {
      Reflect.deleteProperty(HTMLMediaElement.prototype, 'paused');
      Object.defineProperty(HTMLMediaElement.prototype, 'audioTracks', audioTracks);
    },
  };
  // jsdom has an empty list for everything, which would mean that nothing has any sound. Chrome has none at all.
  const audioTracks = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'audioTracks')!;
  Object.defineProperty(HTMLMediaElement.prototype, 'audioTracks', { configurable: true, value: undefined });
  Object.defineProperty(HTMLMediaElement.prototype, 'paused', {
    configurable: true,
    get(this: HTMLMediaElement) {
      return !playing.has(this);
    },
  });
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    if (state.refuse(this as HTMLVideoElement)) throw new DOMException('not allowed', 'NotAllowedError');
    playing.add(this);
    this.dispatchEvent(new Event('play'));
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    if (playing.delete(this)) this.dispatchEvent(new Event('pause'));
  });
  return state;
}
