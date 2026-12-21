// Plays every sound of the edit on one audio clock, to the speaker while previewing and into the
// recording while the finished file is made.
import { ClipLayer, PictureSource } from './media';
import { SoundCue } from './timeline';

const FADE_SEC = 0.006;
/** The largest file that is read whole to get at its sound, when that cannot be copied out of it. */
const READ_WHOLE_MAX_BYTES = 20 * 1024 * 1024;
/** Encoders put a lead-in of up to this long before the sound. */
const LEAD_IN_MAX_SEC = 0.15;
/** Browsers leave out sound they cannot read. More than this is worth telling. */
const MISSED_SEC = 0.5;

/** 'lost' when a clip has sound that this phone cannot play. `endsSec` when it breaks off in a damaged file. */
export type ClipSoundState = { is: 'kept'; endsSec?: number } | { is: 'none' } | { is: 'lost' };

interface UnpackedSound {
  buffer: AudioBuffer;
  /** The second of the clip at which the buffer begins. */
  startSec: number;
}
/** Unpacked, or played from the clip's file. */
type Sound = UnpackedSound | PictureSource;
const isUnpacked = (sound: Sound): sound is UnpackedSound => 'buffer' in sound;

const canPlay = (codec: string) => document.createElement('video').canPlayType(`video/mp4; codecs="${codec}"`) !== '';

interface Voice {
  trackId: string;
  node: AudioBufferSourceNode;
  volume: GainNode;
}

interface FileVoice {
  layer: ClipLayer;
  volume: GainNode;
}

/** Loud moments of several sounds together bend towards full scale instead of crackling. */
function softLimit(ctx: BaseAudioContext): { input: GainNode; output: WaveShaperNode } {
  const curve = new Float32Array(4097);
  for (let i = 0; i < curve.length; i++) {
    const level = (i / (curve.length - 1)) * 4 - 2;
    const size = Math.abs(level);
    curve[i] = Math.sign(level) * (size <= 0.8 ? size : 0.8 + 0.2 * Math.tanh((size - 0.8) / 0.2));
  }
  const input = ctx.createGain();
  input.gain.value = 0.5;
  const output = ctx.createWaveShaper();
  output.curve = curve;
  input.connect(output);
  return { input, output };
}

type AudioSessionType = 'auto' | 'playback' | 'play-and-record';

/** iPhones mute web sound with the ring switch, and while the microphone is on, unless told what it is for. */
export function setAudioSession(type: AudioSessionType) {
  const session = (navigator as Navigator & { audioSession?: { type: AudioSessionType } }).audioSession;
  if (!session) return;
  try {
    session.type = type;
  } catch {
    // older iOS
  }
}

export class Mixer {
  readonly ctx: AudioContext;
  private mix: GainNode;
  private output: AudioNode;
  private speaker: GainNode;
  private sounds = new Map<string, Sound>();
  private waveforms = new Map<string, number[]>();
  private voices: Voice[] = [];
  private fileVoices = new Map<string, FileVoice>();

  constructor(
    private stage: HTMLElement,
    /** A sound that plays from its file has trouble. */
    private onDoubt: (trackId: string, clip: PictureSource, verdict: Promise<number | null>) => void
  ) {
    const Ctor =
      window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new Ctor();
    setAudioSession('playback');
    const limit = softLimit(this.ctx);
    this.mix = limit.input;
    this.output = limit.output;
    this.speaker = this.ctx.createGain();
    this.output.connect(this.speaker);
    this.speaker.connect(this.ctx.destination);
    // Keeps the output running through silent stretches, so recordings have no gaps.
    const silence = this.ctx.createConstantSource();
    const off = this.ctx.createGain();
    off.gain.value = 0;
    silence.connect(off);
    off.connect(this.output);
    silence.start();
  }

  /** Phones keep sound off until a tap; call from one. Resolves to whether sound is running. */
  async wake(): Promise<boolean> {
    if (this.ctx.state !== 'running') {
      await Promise.race([this.ctx.resume().catch(() => {}), new Promise((r) => window.setTimeout(r, 1200))]);
      // On iOS Safari, switching audioSession (e.g. between voiceovers) can briefly leave ctx interrupted.
      if ((this.ctx.state as string) !== 'running') {
        await new Promise((r) => window.setTimeout(r, 150));
        if ((this.ctx.state as string) !== 'running') {
          await Promise.race([this.ctx.resume().catch(() => {}), new Promise((r) => window.setTimeout(r, 300))]);
        }
      }
    }
    return (this.ctx.state as string) === 'running';
  }

  addBuffer(sourceId: string, buffer: AudioBuffer) {
    this.sounds.set(sourceId, { buffer, startSec: 0 });
    this.waveforms.delete(sourceId);
  }

  get hasFileVoices(): boolean {
    if (this.fileVoices.size > 0) return true;
    for (const s of this.sounds.values()) {
      if (!isUnpacked(s)) return true;
    }
    return false;
  }

  /** Normalized 0.08..1 waveform peaks sampled from the already-decoded AudioBuffer (zero extra decode). */
  getWaveformPeaks(sourceId: string, bars = 48): number[] | null {
    const sound = this.sounds.get(sourceId);
    if (!sound || !isUnpacked(sound)) return null;
    const key = `${sourceId}:${bars}`;
    const cached = this.waveforms.get(key);
    if (cached) return cached;
    const { buffer } = sound;
    if (buffer.numberOfChannels === 0) return null;
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
    const total = channels[0]?.length ?? 0;
    const count = Math.max(4, Math.min(120, Math.round(bars)));
    if (total === 0) return null;
    const step = total / count;
    const raw = new Array<number>(count);
    let maxPeak = 0;
    for (let i = 0; i < count; i++) {
      const from = Math.floor(i * step);
      const to = Math.max(from + 1, Math.min(total, Math.floor((i + 1) * step)));
      // Stride inside long buckets so 5-minute buffers compute in <0.5ms
      const stride = Math.max(1, Math.floor((to - from) / 64));
      let peak = 0;
      for (let s = from; s < to; s += stride) {
        for (let c = 0; c < channels.length; c++) {
          const v = Math.abs(channels[c][s]);
          if (v > peak) peak = v;
        }
      }
      raw[i] = peak;
      if (peak > maxPeak) maxPeak = peak;
    }
    const scale = maxPeak > 0.001 ? 1 / maxPeak : 0;
    const peaks = raw.map((v) => (scale > 0 ? Math.max(0.08, Math.min(1, v * scale)) : 0.08));
    this.waveforms.set(key, peaks);
    return peaks;
  }

  /** True when every cue can be rendered offline via OfflineAudioContext (no <video> audio fallback). */
  canMixOffline(cues: SoundCue[]): boolean {
    if (typeof OfflineAudioContext === 'undefined') return false;
    return cues.every((cue) => {
      const sound = this.sounds.get(cue.sourceId);
      return !sound || isUnpacked(sound);
    });
  }

  /** Renders all audio cues offline in milliseconds with the exact same soft-limiter and fades as live playback. */
  async mixOffline(cues: SoundCue[], durationSec: number): Promise<AudioBuffer> {
    const sampleRate = this.ctx.sampleRate && Number.isFinite(this.ctx.sampleRate) ? this.ctx.sampleRate : 48_000;
    const length = Math.max(1, Math.ceil(durationSec * sampleRate));
    const offline = new OfflineAudioContext(2, length, sampleRate);
    const limit = softLimit(offline);
    limit.output.connect(offline.destination);
    for (const cue of cues) {
      const sound = this.sounds.get(cue.sourceId);
      if (!sound || !isUnpacked(sound)) continue;
      const late = Math.max(0, sound.startSec - cue.offset);
      const bufOffset = Math.max(0, cue.offset + late - sound.startSec);
      const duration = Math.min(cue.duration - late, Math.max(0, sound.buffer.duration - bufOffset));
      if (duration <= 0) continue;
      const start = Math.max(0, cue.at + late);
      const end = start + duration;
      const fade = Math.min(FADE_SEC, duration / 2);
      const node = offline.createBufferSource();
      node.buffer = sound.buffer;
      const edge = offline.createGain();
      edge.gain.setValueAtTime(0, start);
      edge.gain.linearRampToValueAtTime(1, start + fade);
      edge.gain.setValueAtTime(1, Math.max(start + fade, end - fade));
      edge.gain.linearRampToValueAtTime(0, end);
      const volume = offline.createGain();
      volume.gain.value = cue.volume;
      node.connect(edge).connect(volume).connect(limit.input);
      node.start(start, bufOffset, duration);
    }
    return offline.startRendering();
  }

  /** Takes the sound out of a clip. */
  async addClipSound(sourceId: string, clip: PictureSource, file: Blob): Promise<ClipSoundState> {
    try {
      const { copySoundOut } = await import('./clipSound');
      const sound = await copySoundOut(file);
      if (sound.kind === 'none') return { is: 'none' };
      if (sound.kind === 'copy') {
        try {
          const buffer = await this.ctx.decodeAudioData(await sound.file.arrayBuffer());
          // Some browsers leave the lead-in out by themselves; then the buffer is that much shorter.
          const leftOut = sound.sec - buffer.duration;
          const isLeadIn = leftOut > 0.005 && leftOut < LEAD_IN_MAX_SEC;
          const startSec = sound.startSec + (isLeadIn ? leftOut : 0);
          this.sounds.set(sourceId, { buffer, startSec });
          const isCutShort = buffer.duration < sound.packedSec - MISSED_SEC;
          return { is: 'kept', endsSec: isCutShort ? startSec + buffer.duration : undefined };
        } catch {
          // The phone may still be able to play it from the file.
        }
      }
      if (!canPlay(sound.codec)) return { is: 'lost' };
    } catch {
      // The copier could not be loaded, or does not know this kind of file.
      if (file.size <= READ_WHOLE_MAX_BYTES) {
        try {
          this.addBuffer(sourceId, await this.ctx.decodeAudioData(await file.arrayBuffer()));
          return { is: 'kept' };
        } catch {
          if (!clip.hasSound) return { is: 'none' };
        }
      }
      if (clip.hasSound === false) return { is: 'none' };
    }
    this.sounds.set(sourceId, clip);
    return { is: 'kept' };
  }

  private fileVoice(trackId: string, clip: PictureSource, volume: number): FileVoice {
    let voice = this.fileVoices.get(trackId);
    if (!voice) {
      const layer = new ClipLayer(clip, this.stage, () => {}, (verdict) => this.onDoubt(trackId, clip, verdict));
      layer.video.muted = false;
      const gain = this.ctx.createGain();
      gain.gain.value = volume;
      this.ctx.createMediaElementSource(layer.video).connect(gain);
      gain.connect(this.mix);
      voice = { layer, volume: gain };
      this.fileVoices.set(trackId, voice);
    }
    return voice;
  }

  /** Disposes file-backed sound decoders for tracks that were removed or hidden. */
  pruneTracks(activeTrackIds: Set<string>) {
    for (const [trackId, { layer, volume }] of this.fileVoices) {
      if (activeTrackIds.has(trackId)) continue;
      layer.dispose();
      try {
        volume.disconnect();
      } catch {
        // already disconnected
      }
      this.fileVoices.delete(trackId);
    }
  }

  /** Gets sounds that play from their file ready, inside a tap where phones require it. */
  prepare(cues: SoundCue[]) {
    for (const cue of cues) {
      const sound = this.sounds.get(cue.sourceId);
      if (!sound || isUnpacked(sound)) continue;
      const { layer } = this.fileVoice(cue.trackId, sound, cue.volume);
      if (layer.video.paused) void layer.start().then(() => layer.hush(cue.offset));
    }
  }

  /** Starts all cues, counted from the audio clock's second `when`. */
  play(cues: SoundCue[], when: number) {
    this.stop();
    for (const cue of cues) {
      const sound = this.sounds.get(cue.sourceId);
      if (!sound || !isUnpacked(sound)) continue;
      // The sound may begin later than the picture.
      const late = Math.max(0, sound.startSec - cue.offset);
      const bufOffset = Math.max(0, cue.offset + late - sound.startSec);
      const duration = Math.min(cue.duration - late, Math.max(0, sound.buffer.duration - bufOffset));
      if (duration <= 0) continue;
      const start = when + cue.at + late;
      const end = start + duration;
      const fade = Math.min(FADE_SEC, duration / 2);
      const node = this.ctx.createBufferSource();
      node.buffer = sound.buffer;
      const edge = this.ctx.createGain();
      edge.gain.setValueAtTime(0, start);
      edge.gain.linearRampToValueAtTime(1, start + fade);
      edge.gain.setValueAtTime(1, Math.max(start + fade, end - fade));
      edge.gain.linearRampToValueAtTime(0, Math.max(start + 2 * fade, end));
      const volume = this.ctx.createGain();
      volume.gain.value = cue.volume;
      node.connect(edge).connect(volume).connect(this.mix);
      node.start(start, bufOffset, duration);
      this.voices.push({ trackId: cue.trackId, node, volume });
    }
  }

  /** Keeps sounds that play from their file in step; called on every frame while playing. */
  follow(cues: SoundCue[]) {
    for (const cue of cues) {
      const sound = this.sounds.get(cue.sourceId);
      if (!sound || isUnpacked(sound)) continue;
      const { layer } = this.fileVoice(cue.trackId, sound, cue.volume);
      if (cue.at <= 0) layer.follow(cue.offset);
      else layer.hush(cue.offset);
    }
    for (const [trackId, { layer }] of this.fileVoices) {
      if (!cues.some((c) => c.trackId === trackId) && !layer.video.paused) layer.video.pause();
    }
  }

  setVolume(trackId: string, volume: number) {
    const gains = this.voices.filter((v) => v.trackId === trackId).map((v) => v.volume);
    const file = this.fileVoices.get(trackId);
    if (file) gains.push(file.volume);
    for (const gain of gains) gain.gain.setTargetAtTime(volume, this.ctx.currentTime, 0.01);
  }

  stop() {
    for (const { node, volume } of this.voices) {
      const now = this.ctx.currentTime;
      volume.gain.setTargetAtTime(0, now, FADE_SEC / 3);
      node.stop(now + FADE_SEC * 2);
      node.onended = () => volume.disconnect();
    }
    this.voices = [];
    for (const { layer } of this.fileVoices.values()) layer.video.pause();
  }

  /** The speaker is off while the microphone records and while the finished file is made. */
  setSpeaker(on: boolean) {
    this.speaker.gain.value = on ? 1 : 0;
  }

  /** Everything that is played, as a stream to record. */
  startCapture(): { track: MediaStreamTrack; stop: () => void } {
    const tap = this.ctx.createMediaStreamDestination();
    this.output.connect(tap);
    const [track] = tap.stream.getAudioTracks();
    return {
      track,
      stop: () => {
        this.output.disconnect(tap);
        track.stop();
      },
    };
  }

  dispose() {
    this.stop();
    for (const { layer } of this.fileVoices.values()) layer.dispose();
    this.fileVoices.clear();
    this.sounds.clear();
    this.waveforms.clear();
    setAudioSession('auto');
    void this.ctx.close().catch(() => {});
  }
}
