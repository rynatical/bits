// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudioEngine } from '../../src/studio/engine.ts';
import { startVoiceover } from '../../src/studio/voiceover.ts';
import { FakeRecorder, FakeStream, installStudioFakes } from './fakeStudio.ts';

let fakes: ReturnType<typeof installStudioFakes>;
let microphone: FakeStream;
const session = { type: 'auto' };
const getUserMedia = vi.fn();
const engine = { play: vi.fn(), addVoice: vi.fn() };

const start = (cancelled = () => false) => startVoiceover(engine as unknown as StudioEngine, cancelled);
const released = () => microphone.getTracks().every((t) => t.readyState === 'ended');

beforeEach(() => {
  fakes = installStudioFakes();
  const track = { kind: 'audio', readyState: 'live', stop: vi.fn(() => void (track.readyState = 'ended')) };
  microphone = new FakeStream([track]);
  getUserMedia.mockReset().mockResolvedValue(microphone);
  engine.play.mockReset().mockResolvedValue(3);
  engine.addVoice.mockReset().mockResolvedValue({ sourceId: 'v', sourceSec: 2 });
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
    const { skipSec } = await (await starting)!.finish();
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

    microphone = new FakeStream([{ kind: 'audio', readyState: 'live', stop: vi.fn() }]);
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
});
