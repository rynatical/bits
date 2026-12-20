// Records streams to files: the finished video, and voiceovers.

/** MP4 first: every phone plays it. WebM only where a browser cannot write MP4. */
const VIDEO_TYPES = [
  'video/mp4;codecs=avc1.42E01F,mp4a.40.2',
  'video/mp4;codecs=avc1,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];
const VOICE_TYPES = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'];

const isSupported = (type: string) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type);

export function pickType(kind: 'video' | 'voice', supported: (type: string) => boolean = isSupported) {
  return (kind === 'video' ? VIDEO_TYPES : VOICE_TYPES).find(supported);
}

export const SOUND_BITS_PER_SEC = 128_000;
/** The server takes 14 MB; encoders overshoot, so a full 30 seconds aims well below that. */
const TARGET_BYTES = 10 * 1024 * 1024;

/** A steady good picture, and never more than fits for a long video. Smaller pictures need less. */
export function videoBitsPerSec(sec: number, frame: { width: number; height: number }): number {
  const wanted = 3_000_000 * Math.min(1, (frame.width * frame.height) / (720 * 1280));
  const fits = (TARGET_BYTES * 8) / Math.max(1, sec) - SOUND_BITS_PER_SEC;
  return Math.round(Math.min(Math.max(wanted, 800_000), fits));
}

/** The type without its codec list, which servers and share sheets do not expect. */
export const bareType = (type: string) => type.split(';')[0].trim().toLowerCase();

export interface Recording {
  /** Resolves once the recorder is really running. */
  started: Promise<void>;
  /** Resolves when it stops without having been told to: what it records is gone, or it failed. */
  broke: Promise<void>;
  /** Ends it. What was recorded before it broke is still given. */
  stop: () => Promise<Blob>;
  discard: () => void;
}

export function record(stream: MediaStream, kind: 'video' | 'voice', videoBits?: number): Recording {
  const type = pickType(kind);
  const recorder = new MediaRecorder(stream, {
    ...(type ? { mimeType: type } : {}),
    ...(videoBits ? { videoBitsPerSecond: videoBits } : {}),
    audioBitsPerSecond: SOUND_BITS_PER_SEC,
  });
  const chunks: Blob[] = [];
  let hasStopped = false;
  let onStopped: (() => void) | null = null;
  let sayBroke = () => {};
  const broke = new Promise<void>((resolve) => (sayBroke = resolve));
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  let errorTimer = 0;
  let startTimer = 0;
  recorder.onstop = () => {
    window.clearTimeout(errorTimer);
    window.clearTimeout(startTimer);
    hasStopped = true;
    if (onStopped) onStopped();
    else sayBroke();
  };
  // It should stop by itself then, and hand over what it has.
  recorder.onerror = () => {
    window.clearTimeout(errorTimer);
    errorTimer = window.setTimeout(sayBroke, 500);
  };
  const started = new Promise<void>((resolve) => {
    recorder.onstart = () => {
      window.clearTimeout(startTimer);
      resolve();
    };
    startTimer = window.setTimeout(resolve, 1000);
  });
  recorder.start(1000);
  return {
    started,
    broke,
    stop: () =>
      new Promise<Blob>((resolve, reject) => {
        const finish = () => {
          const blob = new Blob(chunks, { type: bareType(recorder.mimeType || type || `${kind}/mp4`) });
          if (blob.size === 0) reject(new Error('recording'));
          else resolve(blob);
        };
        if (hasStopped) {
          finish();
          return;
        }
        onStopped = finish;
        if (recorder.state === 'inactive') window.setTimeout(finish, 1000);
        else recorder.stop();
      }),
    discard: () => {
      window.clearTimeout(errorTimer);
      window.clearTimeout(startTimer);
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      recorder.onstart = null;
      if (recorder.state !== 'inactive') recorder.stop();
    },
  };
}
