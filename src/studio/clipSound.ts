// Looks into a clip's file: copies its sound into a small file of its own, and tells when its pictures begin.
// A long video can be hundreds of megabytes, of which the sound is a few; reading it slice by slice keeps
// the rest on the phone's storage. Loaded only with the studio, to keep the app small.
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
      /** How much of that is sound; the rest are gaps. */
      packedSec: number;
      codec: string;
    }
  /** There is sound, in a format that cannot be copied. */
  | { kind: 'other'; codec: string };

const LEAST_AHEAD = 4 * 1024;
const MOST_AHEAD = 32 * 1024;

/**
 * Reads only the pieces that are asked for. The library's own reader would run through the whole file,
 * as if over a network; on a phone that is hundreds of megabytes for a few of sound. Phones store about
 * half a second of sound together, so while one piece follows on another, more is read at a time.
 */
export function pieceReader(file: Blob) {
  let block = { start: 0, bytes: new Uint8Array(0) };
  let ahead = 0;
  let lastEnd = -1;
  return async (start: number, end: number): Promise<Uint8Array> => {
    const followsOn = start === lastEnd;
    lastEnd = end;
    if (start < block.start || end > block.start + block.bytes.length) {
      ahead = followsOn ? Math.min(MOST_AHEAD, Math.max(LEAST_AHEAD, ahead * 2)) : 0;
      const piece = file.slice(start, Math.min(file.size, Math.max(end, start + ahead)));
      block = { start, bytes: new Uint8Array(await piece.arrayBuffer()) };
    }
    return block.bytes.subarray(start - block.start, end - block.start);
  };
}

/** Phones can save the same sound twice, once in a format of their own; this takes the common one. */
async function bestTrack(tracks: InputAudioTrack[]): Promise<InputAudioTrack> {
  for (const track of tracks) if (await track.getCodec()) return track;
  return tracks[0];
}

const openFile = (clip: Blob) =>
  new Input({
    source: new CustomSource({ getSize: () => clip.size, read: pieceReader(clip) }),
    formats: [MP4, QTFF, WEBM, MATROSKA],
  });

/** Tells at which second the picture begins that belongs to a given second, from the list in the file. */
export async function listPictures(clip: Blob): Promise<(sec: number) => Promise<number | null>> {
  const track = await openFile(clip).getPrimaryVideoTrack();
  if (!track) return async () => null;
  const pictures = new EncodedPacketSink(track);
  return async (sec) => (await pictures.getPacket(sec, { metadataOnly: true }))?.timestamp ?? null;
}

/** Rejects when the file cannot be read at all. */
export async function copySoundOut(clip: Blob): Promise<ClipSound> {
  const input = openFile(clip);
  try {
    const tracks = await input.getAudioTracks();
    if (tracks.length === 0) return { kind: 'none' };
    const track = await bestTrack(tracks);
    const format = await track.getCodec();
    const codec = (await track.getCodecParameterString()) ?? String(await track.getInternalCodecId());
    if (!format) return { kind: 'other', codec };

    const target = new BufferTarget();
    const isRaw = format.startsWith('pcm-');
    const output = new Output({
      target,
      format: isRaw ? new WavOutputFormat() : new Mp4OutputFormat({ fastStart: 'in-memory' }),
    });
    const copy = new EncodedAudioPacketSource(format);
    output.addAudioTrack(copy);
    await output.start();
    const decoderConfig = (await track.getDecoderConfig()) ?? undefined;
    let startSec: number | undefined;
    let end = 0;
    let packedSec = 0;
    let sentConfig = false;
    try {
      for await (const packet of new EncodedPacketSink(track).packets()) {
        startSec ??= packet.timestamp;
        end = packet.timestamp + packet.duration;
        packedSec += packet.duration;
        const shifted = startSec === 0 ? packet : packet.clone({ timestamp: packet.timestamp - startSec });
        await copy.add(shifted, sentConfig ? undefined : { decoderConfig });
        sentConfig = true;
      }
      if (startSec === undefined) {
        await output.cancel().catch(() => {});
        return { kind: 'none' };
      }
      await output.finalize();
    } catch (err) {
      await output.cancel().catch(() => {});
      throw err;
    }
    const file = new Blob([target.buffer!], { type: isRaw ? 'audio/wav' : 'audio/mp4' });
    return { kind: 'copy', file, startSec, sec: end - startSec, packedSec, codec };
  } finally {
    input.dispose();
  }
}
