// Subtle Apple-inspired tactile Web Audio feedback (mechanical detent click, soft tap, NFC chime)

let audioCtx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioContextCtor =
    window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextCtor) return null;
  try {
    if (!audioCtx || audioCtx.state === 'closed') {
      const next = new AudioContextCtor();
      if (typeof next.createOscillator !== 'function') return null;
      audioCtx = next;
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  } catch {
    return null;
  }
}

export function playSoftTap() {
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(500, now);
  osc.frequency.exponentialRampToValueAtTime(220, now + 0.03);
  gain.gain.setValueAtTime(0.03, now);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.035);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.04);
}

/** Quiet, tactile watch-crown / mechanical detent tick when locking onto the next Bit */
export function playDetentClick() {
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(920, now);
  osc.frequency.exponentialRampToValueAtTime(180, now + 0.018);
  gain.gain.setValueAtTime(0.04, now);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.022);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.025);
}

function vibrate(pattern: number | number[]) {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // unsupported
  }
}

/** Gentle warm resonant swell when an NFC tap or invite card blooms onto the screen. */
export function playNfcApproachPulse() {
  vibrate(10);
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(240, now);
  osc.frequency.exponentialRampToValueAtTime(392, now + 0.16);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(0.035, now + 0.04);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.24);
}

/** Lush Apple NameDrop-inspired 3-note harmonic chime + tactile double haptic on NFC connection. */
export function playNfcSuccessChime() {
  vibrate([14, 42, 26]);
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  const chord = [
    { freq: 587.33, delay: 0, peak: 0.068, dur: 0.48 },
    { freq: 880.0, delay: 0.085, peak: 0.072, dur: 0.52 },
    { freq: 1174.66, delay: 0.175, peak: 0.06, dur: 0.68 },
  ];
  chord.forEach(({ freq, delay, peak, dur }) => {
    const start = now + delay;
    // Silky fundamental sine
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(peak, start + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + dur + 0.04);

    // Subtle fifth harmonic shimmer
    const over = ctx.createOscillator();
    const overGain = ctx.createGain();
    over.type = 'triangle';
    over.frequency.setValueAtTime(freq * 1.5, start);
    overGain.gain.setValueAtTime(0.0001, start);
    overGain.gain.linearRampToValueAtTime(peak * 0.18, start + 0.015);
    overGain.gain.exponentialRampToValueAtTime(0.0001, start + dur * 0.6);
    over.connect(overGain);
    overGain.connect(ctx.destination);
    over.start(start);
    over.stop(start + dur * 0.65);
  });
}

export function playVoiceNoteCue(start: boolean) {
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(start ? 660 : 480, now);
  osc.frequency.exponentialRampToValueAtTime(start ? 820 : 360, now + 0.055);
  gain.gain.setValueAtTime(0.035, now);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.07);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.075);
}
