// Browsers record video as a stream of fragments, some without noting how long it runs. Photo
// libraries and some players want one ordinary file, so the same picture and sound data is put into
// one. Nothing is compressed again. Loaded only when a video is made, to keep the app small.
import { BlobSource, BufferTarget, Conversion, Input, MP4, Mp4OutputFormat, Output, WEBM, WebMOutputFormat } from 'mediabunny';

const FORMATS = [MP4, WEBM];
/** A finished video that is off by more than this did not turn out whole. */
const CLOSE_ENOUGH_SEC = 0.2;

/** Packs the first `sec` seconds neatly. Rejects rather than leave a track out or compress it again. */
export async function tidyVideoFile(recorded: Blob, sec: number): Promise<Blob> {
  const input = new Input({ source: new BlobSource(recorded), formats: FORMATS });
  try {
    const target = new BufferTarget();
    const isWebm = recorded.type === 'video/webm';
    const output = new Output({
      target,
      format: isWebm ? new WebMOutputFormat() : new Mp4OutputFormat({ fastStart: 'in-memory' }),
    });
    const conversion = await Conversion.init({
      input,
      output,
      trim: { start: 0, end: sec },
      copy: { mode: 'forced', boundaryPolicy: 'shrink' },
      showWarnings: false,
    });
    if (!conversion.isValid || conversion.discardedTracks.length > 0) throw new Error('tidy');
    await conversion.execute();
    if (!target.buffer) throw new Error('tidy');
    return new Blob([target.buffer], { type: recorded.type });
  } finally {
    input.dispose();
  }
}

/** Whether picture and sound are both in the file, from its beginning to its end. */
export async function isWhole(file: Blob, sec: number): Promise<boolean> {
  const input = new Input({ source: new BlobSource(file), formats: FORMATS });
  try {
    const tracks = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
    const whole = tracks.map(async (track) => {
      const from = await track?.getFirstTimestampOrNull();
      const to = await track?.computeDurationOrNull();
      return (
        typeof from === 'number' &&
        typeof to === 'number' &&
        from <= CLOSE_ENOUGH_SEC &&
        Math.abs(to - sec) <= CLOSE_ENOUGH_SEC
      );
    });
    return (await Promise.all(whole)).every(Boolean);
  } finally {
    input.dispose();
  }
}
