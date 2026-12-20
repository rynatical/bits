import fs from 'node:fs';
import {
  ALL_FORMATS,
  BufferSource,
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacket,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  Mp4OutputFormat,
  Output,
} from 'mediabunny';
import { IPHONE, labels } from '../phoneLabels.ts';
import { box, bytesOf } from './hugeFile.ts';

/** What Chrome's own recorder wrote: a small moving picture and a tone, two seconds of each. */
export const recordedBytes = (name = 'recorded.mp4') => new Uint8Array(fs.readFileSync(`tests/client/fixtures/${name}`));

const open = (bytes: Uint8Array) => new Input({ source: new BufferSource(bytes), formats: ALL_FORMATS });

async function readSample() {
  const input = open(recordedBytes());
  const video = (await input.getPrimaryVideoTrack())!;
  const audio = (await input.getPrimaryAudioTrack())!;
  const packets = async (track: typeof video | typeof audio) => {
    const all: EncodedPacket[] = [];
    for await (const packet of new EncodedPacketSink(track).packets()) all.push(packet);
    return all;
  };
  return {
    video: { config: (await video.getDecoderConfig())!, packets: await packets(video) },
    audio: { config: (await audio.getDecoderConfig())!, packets: await packets(audio) },
  };
}
let sample: ReturnType<typeof readSample> | undefined;

/** The seconds at which a steady picture has its frames. */
export const steadily = (sec: number, fps = 30) => Array.from({ length: Math.round(sec * fps) }, (_, i) => i / fps);

interface Content {
  /** The seconds at which there is a picture. */
  frames?: number[];
  /** How long the sound runs. */
  soundSec?: number;
}

/** A file like the ones browsers record, in fragments. Without pictures or sound, that track is not there. */
export const recordedFile = (content: Content) => write(content, 'fragmented');

/** A file like the ones phones make: its header comes last and names the camera. */
export async function phoneFile(content: Content, header = labels(IPHONE)): Promise<Uint8Array> {
  const made = await write(content, false);
  const view = new DataView(made.buffer);
  let at = 0;
  while (new TextDecoder().decode(made.subarray(at + 4, at + 8)) !== 'moov') at += view.getUint32(at) || made.length;
  if (at + view.getUint32(at) !== made.length) throw new Error('the header is not last');
  return bytesOf(made.subarray(0, at), box('moov', made.subarray(at + 8), header));
}

async function write({ frames = [], soundSec = 0 }: Content, fastStart: 'fragmented' | false): Promise<Uint8Array> {
  const { video, audio } = await (sample ??= readSample());
  const target = new BufferTarget();
  const output = new Output({ target, format: new Mp4OutputFormat({ fastStart }) });
  const picture = frames.length > 0 ? new EncodedVideoPacketSource('avc') : null;
  const sound = soundSec > 0 ? new EncodedAudioPacketSource('aac') : null;
  if (picture) output.addVideoTrack(picture);
  if (sound) output.addAudioTrack(sound);
  await output.start();
  const key = video.packets[0];
  const step = audio.packets[0].duration;
  const show = async () => {
    for (const [i, timestamp] of frames.entries()) {
      const packet = i % 30 === 0 ? key : video.packets[(i % (video.packets.length - 1)) + 1];
      const duration = Math.min(1 / 30, (frames[i + 1] ?? Infinity) - timestamp);
      await picture!.add(packet.clone({ timestamp, duration, type: i % 30 === 0 ? 'key' : packet.type }), { decoderConfig: video.config });
    }
    picture?.close();
  };
  const speak = async () => {
    for (let t = 0, i = 0; t < soundSec; t += step, i++) {
      await sound!.add(audio.packets[i % audio.packets.length].clone({ timestamp: t, duration: Math.min(step, soundSec - t) }), {
        decoderConfig: audio.config,
      });
    }
    sound?.close();
  };
  await Promise.all([show(), speak()]);
  await output.finalize();
  return new Uint8Array(target.buffer!);
}

/** What is really in a finished file. */
export async function measure(bytes: Uint8Array) {
  const input = open(bytes);
  const video = await input.getPrimaryVideoTrack();
  const audio = await input.getPrimaryAudioTrack();
  const span = async (track: typeof video | typeof audio) =>
    track && { from: await track.getFirstTimestamp(), to: await track.computeDuration() };
  return { picture: await span(video), sound: await span(audio) };
}
