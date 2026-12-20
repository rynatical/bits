import { vi } from 'vitest';

/** A microphone and MediaRecorder for jsdom, with a clock the test moves by hand. */
export function installFakeMicrophone(opts: { denied?: boolean; missing?: boolean } = {}) {
  const state = { stopped: false };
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
      getUserMedia: vi.fn(() =>
        opts.denied || opts.missing
          ? Promise.reject(new DOMException('no', opts.denied ? 'NotAllowedError' : 'NotFoundError'))
          : Promise.resolve({ getTracks: () => [{ stop: () => (state.stopped = true) }] })
      ),
    },
  });

  return {
    get stopped() {
      return state.stopped;
    },
    advance(ms: number) {
      now += ms;
    },
    restore() {
      clock.mockRestore();
      vi.unstubAllGlobals();
      Reflect.deleteProperty(navigator, 'mediaDevices');
    },
  };
}
