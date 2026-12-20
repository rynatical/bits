// Browsers record video as a stream of fragments, some without noting how long it runs. Photo
// libraries and some players want one ordinary file, so the same picture and sound data is put into
// one. Nothing is compressed again. Loaded only when a video is made, to keep the app small.
import { BlobSource, BufferTarget, Conversion, Input, MP4, Mp4OutputFormat, Output, WEBM, WebMOutputFormat } from 'mediabunny';

export async function tidyVideoFile(recorded: Blob): Promise<Blob> {
  const input = new Input({ source: new BlobSource(recorded), formats: [MP4, WEBM] });
  const target = new BufferTarget();
  const isWebm = recorded.type === 'video/webm';
  const output = new Output({ target, format: isWebm ? new WebMOutputFormat() : new Mp4OutputFormat({ fastStart: 'in-memory' }) });
  const conversion = await Conversion.init({ input, output, showWarnings: false });
  if (!conversion.isValid || conversion.discardedTracks.length > 0) throw new Error('tidy');
  await conversion.execute();
  if (!target.buffer) throw new Error('tidy');
  return new Blob([target.buffer], { type: recorded.type });
}
