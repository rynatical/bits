import fs from 'node:fs';
import {
  ALL_FORMATS, BlobSource, BufferSource, BufferTarget, EncodedAudioPacketSource, EncodedPacket, EncodedPacketSink,
  EncodedVideoPacketSource, Input, Mp4OutputFormat, Output,
} from 'mediabunny';
import { vi } from 'vitest';

/**
 * A camera, a microphone and a recorder for jsdom. They can be lost and fail the way real ones do, and what the
 * recorder hands over is a real MP4 of exactly what the camera and the microphone still gave.
 */

// --- camera and microphone -----------------------------------------------------------------------

export class FakeTrack extends EventTarget {
  readyState = 'live';
  muted = false;
  /** When it last gave something. */
  lostAt = Infinity;
  stop = vi.fn(() => void (this.readyState = 'ended'));
  applyConstraints = vi.fn().mockResolvedValue(undefined);
  constructor(readonly kind: string) {
    super();
  }
  /** It ends by itself: a headset that was unplugged, access that was taken away. */
  end() {
    this.gone();
    this.readyState = 'ended';
    this.dispatchEvent(new Event('ended'));
  }
  /** A call or another app has it: the track stays, but nothing comes out of it. */
  mute(muted = true) {
    if (muted) this.gone();
    else this.lostAt = Infinity;
    this.muted = muted;
    this.dispatchEvent(new Event(muted ? 'mute' : 'unmute'));
  }
  /** Nothing comes any more, and the browser does not say so. */
  gone() {
    this.lostAt = Date.now();
  }
}

export class FakeStream {
  constructor(readonly tracks: FakeTrack[]) {}
  getTracks = () => this.tracks;
  getAudioTracks = () => this.tracks.filter((t) => t.kind === 'audio');
  getVideoTracks = () => this.tracks.filter((t) => t.kind === 'video');
}

export const fakeCamera = (withSound: boolean) =>
  new FakeStream([new FakeTrack('video'), ...(withSound ? [new FakeTrack('audio')] : [])]);

// --- the recorder -------------------------------------------------------------------------------

export class FakeRecorder {
  static isTypeSupported = () => true;
  static made: FakeRecorder[] = [];
  /** What it hands over instead of a video. */
  static gives: BlobPart | null = null;
  /** How long it takes to finish a file, in ms. */
  static takes = 0;
  /** The browser never says that it has stopped. */
  static neverStops = false;
  state = 'inactive';
  mimeType = 'video/mp4;codecs=avc1.42001f,mp4a.40.2';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  private since = 0;
  constructor(readonly source: FakeStream, readonly options?: MediaRecorderOptions) {
    FakeRecorder.made.push(this);
  }
  static reset() {
    FakeRecorder.made = [];
    FakeRecorder.gives = null;
    FakeRecorder.takes = 0;
    FakeRecorder.neverStops = false;
  }
  start() {
    this.state = 'recording';
    this.since = Date.now();
  }
  stop() {
    if (this.state === 'inactive') throw new DOMException('not recording', 'InvalidStateError');
    void this.finish();
  }
  /** The encoder gives up, for lack of memory for one. Not every browser hands over what it had, or says "stop". */
  fail(goesOn: 'stops' | 'says no more' = 'stops') {
    this.onerror?.(new Event('error'));
    if (goesOn === 'stops') return this.finish();
    this.state = 'inactive';
  }
  private async finish() {
    this.state = 'inactive';
    const until = (track?: FakeTrack) => (track ? Math.max(0, Math.min(Date.now(), track.lostAt) - this.since) / 1000 : 0);
    const file = FakeRecorder.gives ?? (await videoFile(until(this.source.getVideoTracks()[0]), until(this.source.getAudioTracks()[0])));
    if (FakeRecorder.takes) await new Promise((done) => setTimeout(done, FakeRecorder.takes));
    this.ondataavailable?.({ data: new Blob([file], { type: this.mimeType }) });
    if (!FakeRecorder.neverStops) this.onstop?.();
  }
}

// --- files --------------------------------------------------------------------------------------

const fixture = (name: string) => fs.readFileSync(`tests/client/fixtures/${name}`);

async function readSample() {
  const input = new Input({ source: new BufferSource(fixture('recorded.mp4')), formats: ALL_FORMATS });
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

/** A video as a browser records it, with a picture and a sound of these lengths. 0: there is none. */
export async function videoFile(pictureSec: number, soundSec: number, soundFrom = 0): Promise<BlobPart> {
  if (pictureSec <= 0 && soundSec <= 0) return '';
  const { video, audio } = await (sample ??= readSample());
  const target = new BufferTarget();
  const output = new Output({ target, format: new Mp4OutputFormat({ fastStart: 'fragmented' }) });
  const picture = pictureSec > 0 ? new EncodedVideoPacketSource('avc') : null;
  const sound = soundSec > 0 ? new EncodedAudioPacketSource('aac') : null;
  if (picture) output.addVideoTrack(picture);
  if (sound) output.addAudioTrack(sound);
  await output.start();
  const step = audio.packets[0].duration;
  await Promise.all([
    (async () => {
      for (let i = 0; i / 30 < pictureSec - 0.001; i++) {
        const isKey = i % 30 === 0;
        const packet = isKey ? video.packets[0] : video.packets[(i % (video.packets.length - 1)) + 1];
        const as = { timestamp: i / 30, duration: 1 / 30, type: isKey ? ('key' as const) : packet.type };
        await picture!.add(packet.clone(as), { decoderConfig: video.config });
      }
      picture?.close();
    })(),
    (async () => {
      for (let t = soundFrom, i = 0; t < soundSec - 0.001; t += step, i++) {
        const as = { timestamp: t, duration: Math.min(step, soundSec - t) };
        await sound!.add(audio.packets[i % audio.packets.length].clone(as), { decoderConfig: audio.config });
      }
      sound?.close();
    })(),
  ]);
  await output.finalize();
  return target.buffer!;
}

/** How long picture and sound really are in a file. */
export async function lengthsOf(file: Blob) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const tracks = [await input.getPrimaryVideoTrack(), await input.getPrimaryAudioTrack()];
  const [picture, sound] = await Promise.all(tracks.map((track) => track?.computeDuration() ?? null));
  return { picture, sound };
}
