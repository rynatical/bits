// Looks into a video the camera has just recorded. Loaded only with the camera, to keep the app small.
import { BlobSource, BufferTarget, Conversion, Input, MP4, Mp4OutputFormat, Output, WEBM, WebMOutputFormat } from 'mediabunny';

/** Picture and sound never end in exactly the same moment. */
const CLOSE_ENOUGH_SEC = 0.2;
/** Nobody misses less than this, so it is not worth a sentence. */
const NOTICED_SEC = 0.5;
/** How long a phone may take until it really records. */
const SLOW_START_SEC = 1.5;

export interface CheckedVideo {
  file: Blob;
  sec: number;
  silent: boolean;
  /** What was lost on the way: the end of the picture or the sound, the beginning of the sound, or all of it. */
  missing: 'picture' | 'sound' | 'first sound' | 'all sound' | null;
}

/**
 * Makes sure that picture and sound are both there for the whole length: where one of them ends early, the video
 * ends too. Null when there is no video in the file. `ranSec` is how long it was recorded.
 */
export async function checkVideo(file: Blob, withSound: boolean, ranSec = 0): Promise<CheckedVideo | null> {
  const input = new Input({ source: new BlobSource(file), formats: [MP4, WEBM] });
  if (!(await input.canRead())) return null;
  const [picture, sound] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
  const pictureSec = (await picture?.computeDurationOrNull()) ?? 0;
  const soundSec = (await sound?.computeDurationOrNull()) ?? 0;
  const soundFrom = (await sound?.getFirstTimestampOrNull()) ?? 0;
  if (pictureSec <= CLOSE_ENOUGH_SEC) return null;

  const silent = soundSec - soundFrom <= CLOSE_ENOUGH_SEC;
  const sec = silent ? pictureSec : Math.min(pictureSec, soundSec);
  const whole = { file, sec, silent };
  if (Math.max(ranSec - SLOW_START_SEC, silent ? 0 : soundSec) - pictureSec > NOTICED_SEC) {
    return { ...whole, ...(!silent && soundSec - pictureSec > CLOSE_ENOUGH_SEC && (await endAt(file, sec))), missing: 'picture' };
  }
  if (silent) return { ...whole, missing: withSound ? 'all sound' : null };
  const early = soundFrom > NOTICED_SEC ? 'first sound' : null;
  if (Math.abs(pictureSec - soundSec) <= CLOSE_ENOUGH_SEC) return { ...whole, sec: Math.max(pictureSec, soundSec), missing: early };
  return { ...whole, ...(await endAt(file, sec)), missing: pictureSec - soundSec > NOTICED_SEC ? 'sound' : early };
}

/** Nothing is compressed again: what comes later is left out. */
async function endAt(file: Blob, sec: number): Promise<{ file: Blob }> {
  const target = new BufferTarget();
  const isWebm = file.type === 'video/webm';
  const output = new Output({ target, format: isWebm ? new WebMOutputFormat() : new Mp4OutputFormat({ fastStart: 'in-memory' }) });
  const conversion = await Conversion.init({
    input: new Input({ source: new BlobSource(file), formats: [MP4, WEBM] }),
    output,
    trim: { start: 0, end: sec },
    copy: { mode: 'forced', boundaryPolicy: 'shrink' },
    showWarnings: false,
  });
  if (!conversion.isValid || conversion.discardedTracks.length > 0) throw new Error('This video cannot be shortened');
  await conversion.execute();
  if (!target.buffer) throw new Error('Nothing is left of this video');
  return { file: new Blob([target.buffer], { type: file.type }) };
}
