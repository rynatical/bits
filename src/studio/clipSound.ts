// Copies the sound of a clip into a small file of its own. A long video can be hundreds of megabytes,
// of which the sound is a few; reading it slice by slice keeps the rest on the phone's storage.
// Loaded only with the studio, to keep the app small.
import {
  BufferTarget,
  CustomSource,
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

const LEAST_AHEAD = 4 * 1024;
const MOST_AHEAD = 128 * 1024;

/**
 * Reads only the pieces that are asked for. The library's own reader would run through the whole file,
 * as if over a network; on a phone that is hundreds of megabytes for a few of sound. Phones store about
 * half a second of sound together, so once two pieces follow each other, more is read at a time.
 */
function piecesOf(file: Blob): CustomSource {
  let block = { start: 0, bytes: new Uint8Array(0) };
  let ahead = 0;
  return new CustomSource({
    getSize: () => file.size,
    read: async (start, end) => {
      const blockEnd = block.start + block.bytes.length;
      if (start < block.start || end > blockEnd) {
        const follows = start >= block.start && start <= blockEnd;
        ahead = follows ? Math.min(MOST_AHEAD, Math.max(LEAST_AHEAD, ahead * 2)) : 0;
        const piece = file.slice(start, Math.min(file.size, Math.max(end, start + ahead)));
        block = { start, bytes: new Uint8Array(await piece.arrayBuffer()) };
      }
      return block.bytes.subarray(start - block.start, end - block.start);
    },
  });
}

/** Phones can save the same sound twice, once in a format of their own; this takes the common one. */
async function bestTrack(tracks: InputAudioTrack[]): Promise<InputAudioTrack> {
  for (const track of tracks) if (await track.getCodec()) return track;
  return tracks[0];
}

/** Rejects when the file cannot be read at all. */
export async function copySoundOut(clip: Blob): Promise<ClipSound> {
  const input = new Input({ source: piecesOf(clip), formats: [MP4, QTFF, WEBM, MATROSKA] });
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
