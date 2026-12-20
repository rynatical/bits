// Copies the sound of a clip into a small file of its own. A long video can be hundreds of megabytes,
// of which the sound is a few; reading it slice by slice keeps the rest on the phone's storage.
// Loaded only with the studio, to keep the app small.
import {
  BlobSource,
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  Input,
  InputAudioTrack,
  MATROSKA,
  MP4,
  Mp4OutputFormat,
  Output,
  QTFF,
  WavOutputFormat,
  WEBM,
} from 'mediabunny';

export type ClipSound =
  | { kind: 'none' }
  | {
      kind: 'copy';
      file: Blob;
      /** The second of the clip at which the copied sound begins; below 0 when it has a lead-in. */
      startSec: number;
      /** How long the copied sound runs. */
      sec: number;
      codec: string;
    }
  /** There is sound, in a format that cannot be copied. */
  | { kind: 'other'; codec: string };

/** Phones can save the same sound twice, once in a format of their own; this takes the common one. */
async function bestTrack(tracks: InputAudioTrack[]): Promise<InputAudioTrack> {
  for (const track of tracks) if (await track.getCodec()) return track;
  return tracks[0];
}

/** Rejects when the file cannot be read at all. */
export async function copySoundOut(clip: Blob): Promise<ClipSound> {
  const input = new Input({ source: new BlobSource(clip), formats: [MP4, QTFF, WEBM, MATROSKA] });
  const tracks = await input.getAudioTracks();
  if (tracks.length === 0) return { kind: 'none' };
  const track = await bestTrack(tracks);
  const format = await track.getCodec();
  const codec = (await track.getCodecParameterString()) ?? String(await track.getInternalCodecId());
  if (!format) return { kind: 'other', codec };

  const target = new BufferTarget();
  const isRaw = format.startsWith('pcm-');
  const output = new Output({ target, format: isRaw ? new WavOutputFormat() : new Mp4OutputFormat({ fastStart: 'in-memory' }) });
  const source = new EncodedAudioPacketSource(format);
  output.addAudioTrack(source);
  await output.start();
  const decoderConfig = (await track.getDecoderConfig()) ?? undefined;
  let startSec: number | undefined;
  let end = 0;
  for await (const packet of new EncodedPacketSink(track).packets()) {
    startSec ??= packet.timestamp;
    end = packet.timestamp + packet.duration;
    await source.add(packet.clone({ timestamp: packet.timestamp - startSec }), { decoderConfig });
  }
  if (startSec === undefined) return { kind: 'none' };
  await output.finalize();
  const file = new Blob([target.buffer!], { type: isRaw ? 'audio/wav' : 'audio/mp4' });
  return { kind: 'copy', file, startSec, sec: end - startSec, codec };
}
