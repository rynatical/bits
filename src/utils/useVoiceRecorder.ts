import { useCallback, useEffect, useRef, useState } from 'react';
import { rememberLocalBlob } from './postDrafts';
import { playVoiceNoteCue } from './sound';
import { pauseVoicePlayback } from './voicePlayback';

export const MAX_VOICE_SEC = 60;
const MIN_VOICE_MS = 1000;
/** Phones mute the microphone for a moment now and then; after this long, something else has it. */
const MUTED_MS = 500;

export interface VoiceRecording {
  /** blob: URL of the recording. Whoever receives it uploads it and revokes it. */
  audioUrl: string;
  durationSec: number;
  /** Loudness over time, 10-100, for the waveform. */
  bars: number[];
  /** Why it ended, if that was not your doing */
  note?: string;
}

interface Session {
  recorder: MediaRecorder;
  stream: MediaStream;
  startedAt: number;
  levels: number[];
  timer: number;
  audioCtx?: AudioContext;
  stopWatching: () => void;
  /** Until somebody asks it to stop: when it stops before that, the microphone is gone */
  isRunning: boolean;
}

// AAC in MP4 first: it is the one format both iPhone and Android can play back.
const FORMATS = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'];

/** Averages the recorded levels down to `count` bars scaled to the loudest moment. */
export function levelsToBars(levels: number[], count: number): number[] {
  const loudest = Math.max(0, ...levels);
  if (loudest === 0) return Array.from({ length: count }, () => 20);
  return Array.from({ length: count }, (_, i) => {
    const from = Math.floor((i * levels.length) / count);
    const to = Math.max(from + 1, Math.floor(((i + 1) * levels.length) / count));
    const part = levels.slice(from, to);
    return Math.round(10 + (part.reduce((a, b) => a + b, 0) / part.length / loudest) * 90);
  });
}

/** Returns a function that reads the current microphone loudness (0-1). */
function openLevelMeter(stream: MediaStream): { audioCtx?: AudioContext; read: () => number } {
  try {
    const audioCtx = new AudioContext();
    void audioCtx.resume();
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    audioCtx.createMediaStreamSource(stream).connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    return {
      audioCtx,
      read: () => {
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (const s of samples) sum += ((s - 128) / 128) ** 2;
        return Math.sqrt(sum / samples.length);
      },
    };
  } catch {
    return { read: () => 0 };
  }
}

/** A call or another app can take the microphone away, and a headset can be taken off. Returns how to stop watching. */
export function watchMicrophone(stream: MediaStream, onLost: () => void): () => void {
  const [track] = stream.getAudioTracks();
  let timer = 0;
  const onMute = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(onLost, MUTED_MS);
  };
  const onUnmute = () => window.clearTimeout(timer);
  track.addEventListener('ended', onLost);
  track.addEventListener('mute', onMute);
  track.addEventListener('unmute', onUnmute);
  if (track.muted) onMute();
  return () => {
    window.clearTimeout(timer);
    track.removeEventListener('ended', onLost);
    track.removeEventListener('mute', onMute);
    track.removeEventListener('unmute', onUnmute);
  };
}

/** Records the microphone, up to one minute. Leaving the screen discards a recording in progress. */
export function useVoiceRecorder(onDone: (rec: VoiceRecording) => void, barCount: number) {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const sessionRef = useRef<Session | null>(null);
  /** The start that is waiting for the microphone. Stopping or leaving meanwhile calls it off. */
  const startingRef = useRef<object | null>(null);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  const release = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    sessionRef.current = null;
    window.clearInterval(s.timer);
    s.stopWatching();
    s.stream.getTracks().forEach((t) => t.stop());
    void s.audioCtx?.close().catch(() => {});
  }, []);

  const stop = useCallback(() => {
    startingRef.current = null;
    const s = sessionRef.current;
    if (!s || s.recorder.state === 'inactive') return;
    s.isRunning = false;
    s.recorder.stop();
  }, []);

  /** Stops, and nothing is left of what was recorded. */
  const discard = useCallback(() => {
    startingRef.current = null;
    const s = sessionRef.current;
    if (!s) return;
    s.recorder.onstop = null;
    if (s.recorder.state !== 'inactive') s.recorder.stop();
    release();
    setRecording(false);
    setSeconds(0);
  }, [release]);

  useEffect(() => discard, [discard]);

  const start = useCallback(async () => {
    if (startingRef.current || sessionRef.current) return;
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError("This browser can't record sound from the microphone.");
      return;
    }
    const starting = {};
    startingRef.current = starting;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      if (startingRef.current !== starting) return;
      startingRef.current = null;
      const name = err instanceof DOMException ? err.name : '';
      setError(
        name === 'NotFoundError'
          ? 'bits found no microphone on this device.'
          : name === 'NotReadableError'
            ? 'Another app is using the microphone. Close it and try again.'
            : 'Allow the microphone for bits in your browser settings, then try again.'
      );
      return;
    }
    if (startingRef.current !== starting) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    startingRef.current = null;

    pauseVoicePlayback();
    playVoiceNoteCue(true);
    const mimeType = FORMATS.find((f) => MediaRecorder.isTypeSupported(f));
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType, audioBitsPerSecond: 64_000 } : undefined);
    const chunks: Blob[] = [];
    const meter = openLevelMeter(stream);
    const startedAt = Date.now();
    const levels: number[] = [];

    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunks.push(ev.data);
    };
    recorder.onstop = () => {
      const isLost = session.isRunning;
      const elapsedMs = Date.now() - startedAt;
      release();
      playVoiceNoteCue(false);
      setRecording(false);
      setSeconds(0);
      const type = (recorder.mimeType || mimeType || 'audio/mp4').split(';')[0];
      const recorded = new Blob(chunks, { type });
      if (elapsedMs < MIN_VOICE_MS || recorded.size === 0) {
        setError(
          isLost
            ? 'The microphone gave no sound. Check that no call or other app is using it, then try again.'
            : 'That was too short. Record for at least a second.'
        );
        return;
      }
      const audioUrl = URL.createObjectURL(recorded);
      rememberLocalBlob(audioUrl, recorded);
      onDoneRef.current({
        audioUrl,
        durationSec: Math.max(1, Math.min(MAX_VOICE_SEC, Math.round(elapsedMs / 1000))),
        bars: levelsToBars(levels, barCount),
        ...(isLost && { note: 'The microphone stopped, maybe because of a call. What you said until then is here.' }),
      });
    };

    const timer = window.setInterval(() => {
      levels.push(meter.read());
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      setSeconds(elapsed);
      if (elapsed >= MAX_VOICE_SEC) stop();
    }, 100);
    const onLost = () => {
      if (recorder.state !== 'inactive') recorder.stop();
    };
    const session: Session = {
      recorder,
      stream,
      startedAt,
      levels,
      timer,
      audioCtx: meter.audioCtx,
      stopWatching: watchMicrophone(stream, onLost),
      isRunning: true,
    };
    sessionRef.current = session;
    recorder.onerror = onLost;
    recorder.start();
    setSeconds(0);
    setRecording(true);
  }, [barCount, release, stop]);

  return { recording, seconds, error, start, stop, discard };
}
