import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ALL_FORMATS,
  AudioCodec,
  BlobSource,
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacket,
  EncodedVideoPacketSource,
  Input,
  MovOutputFormat,
  Output,
} from 'mediabunny';
import { copySoundOut, pieceReader } from '../../src/studio/clipSound.ts';
import { hugeFile } from './hugeFile.ts';

const PACKET_SEC = 1024 / 48000;
/** A short video file as phones write them, with the real library; `startSec` is when its sound begins. */
async function clip({ sound = 'aac' as AudioCodec | null, startSec = 0 } = {}): Promise<File> {
  const target = new BufferTarget();
  const output = new Output({ target, format: new MovOutputFormat() });
  const picture = new EncodedVideoPacketSource('vp9');
  output.addVideoTrack(picture);
  const audio = sound && new EncodedAudioPacketSource(sound);
  if (audio) output.addAudioTrack(audio);
  await output.start();
  for (let i = 0; i < 30; i++) {
    const meta = { decoderConfig: { codec: 'vp09.00.10.08', codedWidth: 64, codedHeight: 64 } };
    await picture.add(new EncodedPacket(new Uint8Array(20_000).fill(7), 'key', i / 30, 1 / 30), meta);
  }
  const description = new Uint8Array([0x11, 0x90]);
  const config = sound === 'aac' ? { codec: 'mp4a.40.2', description } : { codec: sound! };
  for (let i = 0; audio && i < 40; i++) {
    const data = new Uint8Array(sound === 'aac' ? 100 : 4096).fill(i + 1);
    await audio.add(new EncodedPacket(data, 'key', startSec + i * PACKET_SEC, PACKET_SEC), {
      decoderConfig: { ...config, sampleRate: 48000, numberOfChannels: 2 },
    });
  }
  await output.finalize();
  return new File([target.buffer!], 'clip.mov', { type: 'video/quicktime' });
}
const tracksOf = async (file: Blob) => (await new Input({ source: new BlobSource(file), formats: ALL_FORMATS }).getTracks()).map((t) => t.type);

/** Counts every byte read from any file from now on, and how often. */
function countReading() {
  const seen = { bytes: 0, reads: 0 };
  const { arrayBuffer, stream } = Blob.prototype;
  const note = (blob: Blob) => {
    seen.bytes += blob.size;
    seen.reads++;
  };
  vi.spyOn(Blob.prototype, 'arrayBuffer').mockImplementation(function (this: Blob) {
    note(this);
    return arrayBuffer.call(this);
  });
  vi.spyOn(Blob.prototype, 'stream').mockImplementation(function (this: Blob) {
    note(this);
    return stream.call(this);
  });
  return seen;
}
afterEach(() => vi.restoreAllMocks());

describe("copying a clip's sound out of its file", () => {
  it('takes only the sound, and leaves the picture unread', async () => {
    const file = await clip();
    const seen = countReading();
    const copied = await copySoundOut(file);
    expect(copied).toMatchObject({ kind: 'copy', startSec: 0 });
    if (copied.kind !== 'copy') return;
    expect(copied.sec).toBeCloseTo(40 * PACKET_SEC, 3);
    expect(await tracksOf(copied.file)).toEqual(['audio']);
    expect(copied.file.size).toBeLessThan(20_000);
    expect(file.size).toBeGreaterThan(600_000);
    // The index and the sound are about 10 KB. Sound that lies together is read together.
    expect(seen.bytes).toBeLessThan(60_000);
    expect(seen.reads).toBeLessThan(30);
  });

  it('tells when the sound begins, so it stays in step with the picture', async () => {
    const late = await copySoundOut(await clip({ startSec: 0.4 }));
    expect(late).toMatchObject({ kind: 'copy' });
    if (late.kind === 'copy') expect(late.startSec).toBeCloseTo(0.4, 2);
  });

  it('copies uncompressed sound too, as professional phone video has', async () => {
    expect(await copySoundOut(await clip({ sound: 'pcm-s16' }))).toMatchObject({ kind: 'copy', file: { type: 'audio/wav' } });
  });

  it('says when there is no sound', async () => {
    expect(await copySoundOut(await clip({ sound: null }))).toEqual({ kind: 'none' });
  });

  it('does not mistake a file it cannot read for a silent one', async () => {
    await expect(copySoundOut(new File(['not a video'], 'x.mov'))).rejects.toThrow();
  });
});

describe('reading pieces of a large file', () => {
  const MB = 1024 * 1024;
  /** Reads pieces of `size` bytes: `together` of them in a row, then a stretch of picture, and so on. */
  async function readThrough(pieces: number, size: number, together: number, between: number) {
    const { file, seen } = hugeFile(450 * MB, new Uint8Array(0));
    const read = pieceReader(file);
    let at = 1000;
    for (let i = 0; i < pieces; i++) {
      expect(await read(at, at + size)).toHaveLength(size);
      at += size + ((i + 1) % together === 0 ? between : 0);
    }
    return { overhead: seen.bytes / (pieces * size), readsPerPiece: seen.reads / pieces };
  }

  it('reads sound that is stored half a second at a time with few reads and little more than the sound', async () => {
    const { overhead, readsPerPiece } = await readThrough(2400, 340, 24, 700_000);
    expect(overhead).toBeLessThan(3);
    expect(readsPerPiece).toBeLessThan(0.25);
  });

  it.each([
    ['one by one', 1, 49_000],
    ['in pairs', 2, 60_000],
    ['one by one, close together', 1, 3000],
    ['in threes, close together', 3, 11_000],
  ])('does not end up reading the picture when the sound is stored %s', async (_how, together, between) => {
    const { overhead } = await readThrough(1200, 340, together, between);
    expect(overhead).toBeLessThan(together === 1 ? 1.01 : 8);
  });

  it('stays calm after one large piece in between', async () => {
    const { file, seen } = hugeFile(450 * MB, new Uint8Array(0));
    const read = pieceReader(file);
    for (let i = 0, at = 1000; i < 1000; i++, at += 50_000) await read(at, at + (i === 10 ? 110_000 : 340));
    expect(seen.bytes).toBeLessThan(3 * MB);
  });

  it('gives exactly the bytes that were asked for, in any order', async () => {
    const bytes = new Uint8Array(400_000).map((_, i) => (i * 7919) >> 5);
    const read = pieceReader(new Blob([bytes]));
    for (let i = 0, at = 0; i < 300; i++) {
      const size = 1 + ((i * 977) % 3000);
      at = i % 5 === 0 ? (i * 104_729) % 390_000 : at + (i % 3 === 0 ? 900 : 0);
      const end = Math.min(bytes.length, at + size);
      expect(await read(at, end)).toEqual(bytes.slice(at, end));
      at = end === bytes.length ? 0 : end;
    }
  });
});
