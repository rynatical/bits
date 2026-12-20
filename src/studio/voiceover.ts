// Records the person's voice while the preview plays. (Voice messages elsewhere have their own recorder.)
import { StudioEngine } from './engine';
import { setAudioSession } from './mixer';
import { record } from './recording';
import { watchMicrophone } from '../utils/useVoiceRecorder';

/** 'silent' when the microphone was on but gave nothing. */
export type VoiceProblem = 'refused' | 'missing' | 'silent' | 'failed';

export class VoiceError extends Error {
  constructor(readonly problem: VoiceProblem) {
    super(problem);
  }
}

export interface VoiceTake {
  /** Timeline second at which the take begins. */
  startSec: number;
  /** Resolves when the microphone is gone or gives nothing any more. What it gave before can still be kept. */
  lost: Promise<void>;
  /** Ends the take and turns it into a sound. `skipSec` is what was recorded before the picture ran. */
  finish: () => Promise<{ sourceId: string; sourceSec: number; skipSec: number }>;
  discard: () => void;
}

async function openMicrophone(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new VoiceError('failed');
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    const name = err instanceof DOMException ? err.name : '';
    if (name === 'NotAllowedError' || name === 'SecurityError') throw new VoiceError('refused');
    throw new VoiceError(name === 'NotFoundError' ? 'missing' : 'failed');
  }
}

/** Opens the microphone, then starts preview and recording together. The preview is silent meanwhile. */
export async function startVoiceover(engine: StudioEngine, cancelled: () => boolean): Promise<VoiceTake | null> {
  setAudioSession('play-and-record');
  const microphone = await openMicrophone().catch((err) => {
    setAudioSession('playback');
    throw err;
  });
  const release = () => {
    microphone.getTracks().forEach((track) => track.stop());
    setAudioSession('playback');
  };
  if (cancelled()) {
    release();
    return null;
  }
  try {
    const recording = record(microphone, 'voice');
    await recording.started;
    const recordingSince = performance.now();
    const startSec = await engine.play({ silent: true, loop: false });
    const skipSec = (performance.now() - recordingSince) / 1000;
    if (startSec === null || cancelled()) {
      recording.discard();
      release();
      if (cancelled()) return null;
      throw new VoiceError('failed');
    }
    let onLost = () => {};
    const lost = new Promise<void>((resolve) => (onLost = resolve));
    const stopWatching = watchMicrophone(microphone, onLost);
    void recording.broke.then(onLost);
    return {
      startSec,
      lost,
      finish: async () => {
        stopWatching();
        try {
          const { isSilent, ...voice } = await engine.addVoice(await recording.stop(), skipSec);
          if (isSilent) throw new VoiceError('silent');
          return { ...voice, skipSec: Math.min(skipSec, voice.sourceSec) };
        } catch (err) {
          throw err instanceof VoiceError ? err : new VoiceError('failed');
        } finally {
          release();
        }
      },
      discard: () => {
        stopWatching();
        recording.discard();
        release();
      },
    };
  } catch (err) {
    release();
    throw err instanceof VoiceError ? err : new VoiceError('failed');
  }
}
