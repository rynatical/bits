// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudioEngine } from '../../src/studio/engine.ts';
import { startVoiceover } from '../../src/studio/voiceover.ts';
import { FakeRecorder, FakeStream, FakeTrack, installStudioFakes } from './fakeStudio.ts';
import { measure } from './recordedFile.ts';

let fakes: ReturnType<typeof installStudioFakes>;
let microphone: FakeStream;
const session = { type: 'auto' };
const getUserMedia = vi.fn();
const engine = { play: vi.fn(), addVoice: vi.fn() };

const start = (cancelled = () => false) => startVoiceover(engine as unknown as StudioEngine, cancelled);
const released = () => microphone.getTracks().every((t) => t.readyState === 'ended');

beforeEach(() => {
  fakes = installStudioFakes();
  microphone = new FakeStream([new FakeTrack('audio')]);
  getUserMedia.mockReset().mockResolvedValue(microphone);
  engine.play.mockReset().mockResolvedValue(3);
  engine.addVoice.mockReset().mockResolvedValue({ sourceId: 'v', sourceSec: 2, isSilent: false });
  session.type = 'playback';
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
  Object.defineProperty(navigator, 'audioSession', { configurable: true, value: session });
});
afterEach(() => {
  fakes.restore();
  Reflect.deleteProperty(navigator, 'mediaDevices');
  Reflect.deleteProperty(navigator, 'audioSession');
});

describe('voiceover', () => {
  it('records the microphone while the silent preview plays, then lets go of it', async () => {
    const take = await start();
    expect(engine.play).toHaveBeenCalledWith({ silent: true, loop: false });
    expect(take!.startSec).toBe(3);
    expect(session.type).toBe('play-and-record');
    expect(FakeRecorder.all[0].state).toBe('recording');

    await fakes.advance(2);
    const voice = await take!.finish();
    expect(voice).toMatchObject({ sourceId: 'v', sourceSec: 2 });
    expect((engine.addVoice.mock.calls[0][0] as Blob).type).toBe('audio/mp4');
    expect(released()).toBe(true);
    expect(session.type).toBe('playback');
  });

  it('leaves out what was recorded before the picture ran', async () => {
    engine.play.mockImplementation(() => new Promise((r) => setTimeout(() => r(3), 400)));
    const starting = start();
    await vi.advanceTimersByTimeAsync(400);
    const take = await starting;
    await fakes.advance(1);
    const { skipSec } = await take!.finish();
    expect(skipSec).toBeCloseTo(0.4, 1);
  });

  it.each([
    ['NotAllowedError', 'refused'],
    ['NotFoundError', 'missing'],
    ['NotReadableError', 'failed'],
  ])('tells %s apart as %s, and gives the sound back to the preview', async (name, problem) => {
    getUserMedia.mockRejectedValue(new DOMException('no', name));
    await expect(start()).rejects.toMatchObject({ problem });
    expect(session.type).toBe('playback');
    expect(engine.play).not.toHaveBeenCalled();
  });

  it('lets go of the microphone when the studio closed while it was being asked for', async () => {
    expect(await start(() => true)).toBeNull();
    expect(released()).toBe(true);
  });

  it('lets go of the microphone when the preview cannot play or the voice cannot be kept', async () => {
    engine.play.mockResolvedValueOnce(null);
    await expect(start()).rejects.toMatchObject({ problem: 'failed' });
    expect(released()).toBe(true);

    microphone = new FakeStream([new FakeTrack('audio')]);
    getUserMedia.mockResolvedValue(microphone);
    const take = await start();
    engine.addVoice.mockRejectedValue(new Error('decode'));
    await expect(take!.finish()).rejects.toMatchObject({ problem: 'failed' });
    expect(microphone.getTracks()[0].stop).toHaveBeenCalled();
  });

  it('keeps nothing when discarded', async () => {
    const take = await start();
    take!.discard();
    expect(released()).toBe(true);
    expect(FakeRecorder.all[0].state).toBe('inactive');
    expect(engine.addVoice).not.toHaveBeenCalled();
  });

  describe('when the microphone is lost', () => {
    const track = () => microphone.getTracks()[0];
    /** A running take, and when it said that it was over. */
    const running = async () => {
      const take = (await start())!;
      const since = performance.now();
      const lost = { afterSec: null as number | null };
      void take.lost.then(() => (lost.afterSec = (performance.now() - since) / 1000));
      return { take, lost };
    };
    const kept = async () => measure(new Uint8Array(await (engine.addVoice.mock.calls[0][0] as Blob).arrayBuffer()));

    it.each([
      ['was unplugged', () => track().end()],
      ['was unplugged and the recorder runs on', () => {
        FakeRecorder.stopsWithItsTracks = false;
        track().end();
      }],
      ['was given to a call', () => track().silence()],
      ['could not be recorded any longer', () => FakeRecorder.all[0].fail()],
    ])('says so soon after it %s, and keeps what was said before', async (_what, lose) => {
      const { take, lost } = await running();
      await fakes.advance(1.5);
      expect(lost.afterSec).toBeNull();
      lose();
      await fakes.advance(1);
      expect(lost.afterSec).toBeLessThan(2.3);
      expect(await take.finish()).toMatchObject({ sourceId: 'v' });
      expect((await kept()).sound!.to).toBeGreaterThan(1.3);
      expect(released()).toBe(true);
    });

    it('does not mind a short gap', async () => {
      const { lost } = await running();
      track().silence();
      await fakes.advance(0.2);
      track().silence(false);
      await fakes.advance(2);
      expect(lost.afterSec).toBeNull();
    });

    it('notices one that gives nothing from the beginning', async () => {
      track().muted = true;
      const { lost } = await running();
      await fakes.advance(1);
      expect(lost.afterSec).not.toBeNull();
    });

    it('is not said when the person ends the take', async () => {
      const { take, lost } = await running();
      await fakes.advance(1);
      await take.finish();
      await fakes.advance(2);
      expect(lost.afterSec).toBeNull();
    });

    it('keeps no silence in place of a voice', async () => {
      engine.addVoice.mockResolvedValue({ sourceId: 'v', sourceSec: 2, isSilent: true });
      const { take } = await running();
      await fakes.advance(2);
      await expect(take.finish()).rejects.toMatchObject({ problem: 'silent' });
      expect(released()).toBe(true);
    });
  });
});
