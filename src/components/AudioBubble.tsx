import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Pause, Play, Sparkles } from 'lucide-react';
import { MediaTrouble, mediaWords, NETWORK_ERROR, useMediaFile } from '../utils/mediaFile';
import { playDetentClick } from '../utils/sound';
import { pauseVoicePlayback, playVoice } from '../utils/voicePlayback';
import { TryAgainButton } from './TryAgainButton';

export function formatAudioTime(totalSec: number): string {
  const clamped = Math.max(0, Math.round(totalSec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Plays one recording. Progress is the recording's own position, 0 to 1. */
function useAudioPlayback(audioUrl: string, durationSec: number) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  /** Asked for, but nothing to be heard yet */
  const [starved, setStarved] = useState(false);
  /** The person has tapped it and waits for the sound. Later it must not start all of a sudden. */
  const wantedRef = useRef(false);
  const { trouble, round, loaded, failed, alive } = useMediaFile(audioUrl, { expected: starved, showsLife: true });

  useEffect(
    () => () => {
      const audio = audioRef.current;
      audioRef.current = null;
      if (!audio) return;
      audio.onerror = null;
      audio.onsuspend = null;
      pauseVoicePlayback(audio);
      audio.removeAttribute('src');
      audio.load();
    },
    [audioUrl]
  );

  const getAudio = () => {
    if (!audioRef.current) {
      const audio = new Audio();
      audio.src = audioUrl;
      const hasData = () => {
        loaded();
        setStarved(false);
      };
      audio.onended = () => {
        setPlaying(false);
        setProgress(0);
      };
      audio.ontimeupdate = () => setProgress(Math.min(1, audio.currentTime / Math.max(1, durationSec)));
      audio.onpause = () => setPlaying(false);
      audio.onwaiting = () => setStarved(true);
      audio.onprogress = alive;
      audio.oncanplay = hasData;
      audio.onplaying = hasData;
      audio.onsuspend = loaded; // some phones load no more than this before a tap
      audio.onerror = () => {
        setPlaying(false);
        failed(audio.error?.code === NETWORK_ERROR);
      };
      audioRef.current = audio;
    }
    return audioRef.current;
  };

  const play = () => {
    const audio = getAudio();
    if (audio.error) audio.src = audioUrl; // it failed before: from the beginning
    wantedRef.current = true;
    setPlaying(true);
    setStarved(audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA);
    return playVoice(audio).catch(() => setPlaying(false));
  };

  // Fetched anew. The server has it, so right after the tap it plays; otherwise it only gets ready.
  const lastRound = useRef(round);
  useEffect(() => {
    if (round === lastRound.current) return;
    lastRound.current = round;
    const audio = getAudio();
    audio.preload = 'auto';
    audio.src = audioUrl;
    if (wantedRef.current) void play();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [round]);
  useEffect(() => {
    if (!trouble) return;
    wantedRef.current = false;
    setStarved(false);
  }, [trouble]);

  const pause = () => {
    wantedRef.current = false;
    setPlaying(false);
    setStarved(false);
    if (audioRef.current) pauseVoicePlayback(audioRef.current);
  };
  const seek = (ratio: number) => {
    setProgress(ratio);
    getAudio().currentTime = ratio * durationSec;
  };

  // timeupdate fires about four times a second; read the position more often so the playhead glides.
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      const audio = audioRef.current;
      if (audio && !audio.paused && !audio.ended) {
        setProgress(Math.min(1, audio.currentTime / Math.max(1, durationSec)));
      }
    }, 70);
    return () => window.clearInterval(timer);
  }, [playing, durationSec]);

  return { playing, progress, trouble, loading: starved && !trouble, play, pause, seek };
}

/** Instead of a player that could not play anything. */
const RecordingNotice: React.FC<{ trouble: MediaTrouble; onTry: () => Promise<unknown>; className: string }> = ({
  trouble,
  onTry,
  className,
}) => (
  <div role="status" className={`flex items-center justify-center text-[var(--label-secondary)] ${className}`}>
    <span className="text-[12.5px] leading-[1.3]">{mediaWords('recording', trouble)}</span>
    {trouble === 'waiting' && (
      <TryAgainButton
        onTry={onTry}
        className="tap-area shrink-0 h-9 px-3.5 bg-[var(--accent)] text-[var(--accent-fg)] text-[12.5px]"
      />
    )}
  </div>
);

interface AudioBubbleProps {
  audioUrl: string;
  durationSec: number;
  bars?: number[];
  compact?: boolean;
}

/** True once something takes long enough to say so. */
function useSlow(loading: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!loading) return;
    const timer = window.setTimeout(() => setSlow(true), 800);
    return () => window.clearTimeout(timer);
  }, [loading]);
  return slow;
}

const DEFAULT_BARS = [28, 56, 84, 62, 92, 74, 42, 86, 58, 46, 76, 38, 60, 26];

export const AudioBubble: React.FC<AudioBubbleProps> = ({
  audioUrl,
  durationSec,
  bars = DEFAULT_BARS,
  compact = false,
}) => {
  const { playing, progress, trouble, loading, play, pause } = useAudioPlayback(audioUrl, durationSec);
  const remaining = Math.max(0, Math.ceil(durationSec * (1 - progress)));
  const formatted = formatAudioTime(playing ? remaining : durationSec);
  const slow = useSlow(loading);

  if (trouble) {
    return (
      <RecordingNotice
        trouble={trouble}
        onTry={play}
        className="inline-flex w-fit max-w-full gap-2 rounded-[18px] bg-[var(--accent-soft)] px-3 py-1"
      />
    );
  }

  return (
    <motion.button
      type="button"
      onClick={playing ? pause : play}
      aria-label={playing ? 'Pause voice recording' : 'Play voice recording'}
      whileTap={{ scale: 0.97 }}
      transition={{ type: 'spring', stiffness: 520, damping: 32 }}
      className={`tap-area min-w-0 inline-flex items-center gap-2.5 rounded-full bg-[var(--accent-soft)] text-[var(--label-primary)] cursor-pointer select-none ${
        compact ? 'px-2.5 py-1.5' : 'px-3 py-2'
      }`}
    >
      <span className="w-7 h-7 rounded-full bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center shrink-0">
        {playing ? (
          <Pause className="w-3.5 h-3.5 fill-current" />
        ) : (
          <Play className="w-3.5 h-3.5 fill-current translate-x-[0.5px]" />
        )}
      </span>

      <div className="min-w-0 flex items-center gap-[2.5px] h-4.5">
        {bars.map((height, idx) => {
          const barProgress = idx / bars.length;
          const active = playing ? barProgress <= progress : false;
          return (
            <motion.span
              key={idx}
              animate={
                playing
                  ? {
                      scaleY: [1, 0.72 + (idx % 3) * 0.22, 1],
                    }
                  : { scaleY: 1 }
              }
              transition={
                playing
                  ? {
                      repeat: Infinity,
                      duration: 0.55 + (idx % 4) * 0.08,
                      ease: 'easeInOut',
                    }
                  : { duration: 0.2 }
              }
              className="w-[2.5px] rounded-full transition-colors duration-150"
              style={{
                height: `${Math.max(24, height)}%`,
                backgroundColor: active ? 'var(--warm-accent)' : 'currentColor',
                opacity: active ? 1 : 0.34,
              }}
            />
          );
        })}
      </div>

      <span className="shrink-0 text-[11.5px] font-semibold tabular-nums text-[var(--label-secondary)] pr-0.5">
        {slow ? 'Loading…' : formatted}
      </span>
    </motion.button>
  );
};

interface HeroAudioPlayerProps {
  audioUrl: string;
  durationSec: number;
  bars: number[];
  autoCaption?: string;
  isActive?: boolean;
  /** 'hero' for Audio-Only Talk (giant 96px button); 'inline' for Text + Voice Memo */
  variant?: 'hero' | 'inline';
}

/**
 * Signature Bits Morphing Audio Player:
 * - Idle: clean sculptural Play button (no waveform clutter)
 * - Tap: smoothly flattens & expands out into a live playing waveform
 * - Tap again: smoothly folds back into the Play button
 * - Press & Hold (on waveform): locks into tactile scrubbing with live playhead & time pill
 */
export const HeroAudioPlayer: React.FC<HeroAudioPlayerProps> = ({
  audioUrl,
  durationSec,
  bars,
  autoCaption,
  isActive = true,
  variant = 'hero',
}) => {
  const isHero = variant === 'hero';
  const idleSize = isHero ? 96 : 56;
  const flatHeight = isHero ? 68 : 48;

  const { playing, progress: position, trouble, loading, play, pause, seek } = useAudioPlayback(audioUrl, durationSec);
  const slow = useSlow(loading);
  const [scrubbing, setScrubbing] = useState(false);
  // Where the finger is while scrubbing; the recording moves there when it lifts.
  const [scrubRatio, setScrubRatio] = useState(0);
  const progress = scrubbing ? scrubRatio : position;
  const [containerWidth, setContainerWidth] = useState<number>(310);

  const stageRef = useRef<HTMLDivElement>(null);
  const morphRef = useRef<HTMLDivElement>(null);
  const holdTimerRef = useRef<number | null>(null);
  const pointerStateRef = useRef<{
    mode: 'idle' | 'playing';
    active: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    moved: boolean;
    isScrubbing: boolean;
    cancelledByScroll: boolean;
    lastTickSec: number;
    ratio: number;
  } | null>(null);

  // Measure full width cleanly so Framer Motion animates pure pixel width (96px <-> fullWidth) with zero snap jank
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0) setContainerWidth(el.clientWidth);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Auto-pause if user scrolls away to another card
  useEffect(() => {
    if (!isActive && playing) {
      pause();
      setScrubbing(false);
    }
  }, [isActive, playing]);

  // Cleanup hold timer on unmount
  useEffect(() => {
    return () => {
      if (holdTimerRef.current) window.clearTimeout(holdTimerRef.current);
    };
  }, []);

  const updateScrubFromClientX = (clientX: number) => {
    const box = morphRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    const pad = 14;
    const usable = Math.max(1, rect.width - pad * 2);
    const ratio = Math.max(0, Math.min(1, (clientX - (rect.left + pad)) / usable));
    setScrubRatio(ratio);
    if (pointerStateRef.current) pointerStateRef.current.ratio = ratio;

    const sec = Math.round(ratio * durationSec);
    if (pointerStateRef.current && sec !== pointerStateRef.current.lastTickSec) {
      pointerStateRef.current.lastTickSec = sec;
      if (sec % 2 === 0) playDetentClick();
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const startX = e.clientX;
    const startY = e.clientY;

    // When idle: wait for pointerUp without drag so vertical feed swipes NEVER accidentally trigger play (fixes F7!)
    if (!playing) {
      pointerStateRef.current = {
        mode: 'idle',
        active: true,
        pointerId: e.pointerId,
        startX,
        startY,
        moved: false,
        isScrubbing: false,
        cancelledByScroll: false,
        lastTickSec: 0,
        ratio: 0,
      };
      return;
    }

    // When playing (showing flattened waveform): quick tap pauses; press-and-hold or horizontal drag scrubs; vertical drag scrolls feed!
    pointerStateRef.current = {
      mode: 'playing',
      active: true,
      pointerId: e.pointerId,
      startX,
      startY,
      moved: false,
      isScrubbing: false,
      cancelledByScroll: false,
      lastTickSec: Math.round(progress * durationSec),
      ratio: progress,
    };

    const el = e.currentTarget;
    if (holdTimerRef.current) window.clearTimeout(holdTimerRef.current);
    holdTimerRef.current = window.setTimeout(() => {
      if (
        pointerStateRef.current?.active &&
        pointerStateRef.current.mode === 'playing' &&
        !pointerStateRef.current.cancelledByScroll &&
        !pointerStateRef.current.isScrubbing
      ) {
        pointerStateRef.current.isScrubbing = true;
        setScrubbing(true);
        try {
          el.setPointerCapture(pointerStateRef.current.pointerId);
        } catch {
          // ignore if capture unsupported
        }
        playDetentClick();
        updateScrubFromClientX(pointerStateRef.current.startX);
      }
    }, 190);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = pointerStateRef.current;
    if (!st || !st.active) return;

    const dx = Math.abs(e.clientX - st.startX);
    const dy = Math.abs(e.clientY - st.startY);

    if (st.mode === 'idle') {
      if (dx > 8 || dy > 8) st.moved = true;
      return;
    }

    // Vertical swipe while playing -> yield immediately to feed scroll without scrubbing or pausing!
    if (!st.isScrubbing && dy > 8 && dy > dx) {
      st.cancelledByScroll = true;
      if (holdTimerRef.current) {
        window.clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
      }
      return;
    }

    if (!st.isScrubbing && !st.cancelledByScroll && dx > 10 && dx >= dy) {
      if (holdTimerRef.current) {
        window.clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
      }
      st.isScrubbing = true;
      setScrubbing(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      playDetentClick();
    }

    if (st.isScrubbing) {
      e.stopPropagation();
      updateScrubFromClientX(e.clientX);
    }
  };

  /** A tap is dealt with when the finger lifts. A click that no finger made comes from a screen reader or a script. */
  const lastTouchRef = useRef(-Infinity);
  const handleClick = () => {
    if (Date.now() - lastTouchRef.current < 700) return;
    if (playing) pause();
    else void play();
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    lastTouchRef.current = Date.now();
    if (holdTimerRef.current) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }

    const st = pointerStateRef.current;
    if (!st || !st.active) return;
    pointerStateRef.current = null;

    if (st.isScrubbing) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      seek(st.ratio);
      setScrubbing(false);
      return;
    }

    if (st.mode === 'idle') {
      if (!st.moved) void play();
      return;
    }

    if (!st.cancelledByScroll) pause();
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (holdTimerRef.current) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    const st = pointerStateRef.current;
    pointerStateRef.current = null;
    if (st?.isScrubbing) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      setScrubbing(false);
    }
  };

  const elapsedSec = Math.round(durationSec * progress);
  const ringRadius = idleSize / 2 - 4;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - progress);
  const clampedThumbPct = Math.max(8, Math.min(92, progress * 100));

  // ---------------------------------------------------------------------------
  // INLINE VARIANT (Text + Voice Memo): Fixed-geometry pill card — ZERO layout jump or jank!
  // ---------------------------------------------------------------------------
  if (!isHero) {
    return (
      <div ref={stageRef} className="relative w-full">
        {/* Floating Scrub Timestamp Pill */}
        <AnimatePresence>
          {playing && scrubbing && (
            <motion.div
              initial={{ opacity: 0, y: 6, scale: 0.88 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 4, scale: 0.92 }}
              transition={{ type: 'spring', stiffness: 520, damping: 34 }}
              style={{ left: `${clampedThumbPct}%` }}
              className="pointer-events-none absolute -top-9 -translate-x-1/2 z-30 px-2.5 py-1 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[11.5px] font-bold tabular-nums shadow-md"
            >
              {formatAudioTime(elapsedSec)}
            </motion.div>
          )}
        </AnimatePresence>

        {trouble && (
          <RecordingNotice
            trouble={trouble}
            onTry={play}
            className="w-full h-[60px] gap-3 rounded-[22px] px-4 bg-[var(--bg-secondary)] border border-[var(--separator)]"
          />
        )}
        {!trouble && (
          <motion.div
            ref={morphRef}
            role="button"
            tabIndex={0}
            data-no-tab-swipe={playing ? 'true' : undefined}
            aria-label={playing ? 'Tap to pause or hold to scrub voice memo' : 'Play voice memo'}
            onKeyDown={(e) => {
              if (e.key === ' ' || e.key === 'Enter') {
                e.preventDefault();
                if (playing) pause();
                else void play();
              }
            }}
            onClick={handleClick}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            animate={{ scale: scrubbing ? 1.015 : 1 }}
            whileTap={!playing ? { scale: 0.985 } : undefined}
            transition={{ type: 'spring', stiffness: 460, damping: 32 }}
            style={{ touchAction: scrubbing ? 'none' : 'pan-y' }}
            className={`relative w-full h-[60px] rounded-[22px] overflow-hidden select-none cursor-pointer transition-colors duration-200 ${
              scrubbing
                ? 'bg-[var(--bg-secondary)] border-2 border-[var(--warm-accent)] shadow-md'
                : 'bg-[var(--bg-secondary)] border border-[var(--separator)]'
            }`}
          >
            <AnimatePresence initial={false}>
              {!playing ? (
                /* IDLE INLINE STATE: Clean Play circle + crisp label + duration (rock-solid geometry) */
                <motion.div
                  key="inline-idle"
                  initial={{ opacity: 0, scale: 0.96 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.96 }}
                  transition={{ duration: 0.18, ease: 'easeOut' }}
                  className="absolute inset-0 px-3 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="relative w-10 h-10 rounded-full bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center shrink-0 shadow-xs">
                      {progress > 0.01 && (
                        <svg
                          width={40}
                          height={40}
                          viewBox="0 0 40 40"
                          className="pointer-events-none absolute inset-0 -rotate-90"
                        >
                          <circle
                            cx={20}
                            cy={20}
                            r={17}
                            fill="none"
                            stroke="var(--warm-accent)"
                            strokeWidth={2.5}
                            strokeLinecap="round"
                            strokeDasharray={2 * Math.PI * 17}
                            strokeDashoffset={2 * Math.PI * 17 * (1 - progress)}
                          />
                        </svg>
                      )}
                      <Play className="w-4 h-4 fill-current translate-x-[1px]" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-[13.5px] font-semibold text-[var(--label-primary)] leading-tight">
                        Voice memo
                      </p>
                      <p className="text-[11.5px] text-[var(--label-tertiary)] leading-tight mt-0.5">
                        {slow ? 'Loading…' : 'Tap to play'}
                      </p>
                    </div>
                  </div>

                  <span className="text-[12.5px] font-semibold tabular-nums text-[var(--label-secondary)] pr-1 shrink-0">
                    {progress > 0.01
                      ? `${formatAudioTime(elapsedSec)} / ${formatAudioTime(durationSec)}`
                      : formatAudioTime(durationSec)}
                  </span>
                </motion.div>
              ) : (
                /* PLAYING INLINE STATE: Smoothly flattened full-width waveform inside identical pill */
                <motion.div
                  key="inline-wave"
                  initial={{ opacity: 0, scaleX: 0.88 }}
                  animate={{ opacity: 1, scaleX: 1 }}
                  exit={{ opacity: 0, scaleX: 0.92 }}
                  transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                  className="absolute inset-0 px-3.5 flex items-center justify-between gap-[3px] origin-left"
                >
                  {bars.map((height, idx) => {
                    const barRatio = idx / Math.max(1, bars.length - 1);
                    const isPlayed = barRatio <= progress;
                    return (
                      <motion.span
                        key={idx}
                        initial={{ scaleY: 0.25 }}
                        animate={{
                          scaleY: scrubbing ? 1 : [1, 0.72 + (idx % 4) * 0.14, 1],
                        }}
                        transition={
                          scrubbing
                            ? { duration: 0.1 }
                            : {
                                repeat: Infinity,
                                duration: 0.52 + (idx % 5) * 0.07,
                                ease: 'easeInOut',
                              }
                        }
                        className="flex-1 max-w-[4px] rounded-full transition-colors duration-100"
                        style={{
                          height: `${Math.max(22, Math.min(68, height * 0.72))}%`,
                          backgroundColor: isPlayed ? 'var(--warm-accent)' : 'var(--label-primary)',
                          opacity: isPlayed ? 1 : 0.24,
                        }}
                      />
                    );
                  })}

                  <motion.span
                    animate={{ opacity: scrubbing ? 1 : 0.7, scaleY: scrubbing ? 1.08 : 0.9 }}
                    style={{ left: `calc(14px + (100% - 28px) * ${progress})` }}
                    className="pointer-events-none absolute top-2.5 bottom-2.5 w-[2.5px] -translate-x-1/2 rounded-full bg-[var(--warm-accent)]"
                  />
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        )}

        {/* Rock-solid fixed-height footer row (zero vertical jump when toggling!) */}
        <div
          aria-hidden={!playing}
          className="h-5 mt-1.5 px-1.5 flex items-center justify-between text-[11.5px] tabular-nums"
        >
          {playing && (
            <>
              <span className="font-semibold text-[var(--warm-accent)]">
                {formatAudioTime(elapsedSec)}
              </span>
              <span className="text-[11px] font-medium text-[var(--label-tertiary)]">
                {scrubbing ? 'Scrubbing…' : slow ? 'Loading…' : 'Tap to pause · Hold to scrub'}
              </span>
              <span className="font-semibold text-[var(--label-secondary)]">
                {formatAudioTime(durationSec)}
              </span>
            </>
          )}
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // HERO VARIANT (Audio-Only Talk): Centered Sculptural Play Button <-> Waveform
  // ---------------------------------------------------------------------------
  return (
    <div className="w-full space-y-6">
      <div ref={stageRef} className="relative w-full flex flex-col items-center">
        {/* Floating Scrub Timestamp Pill (appears above finger while holding & scrubbing) */}
        <AnimatePresence>
          {playing && scrubbing && (
            <motion.div
              initial={{ opacity: 0, y: 6, scale: 0.86 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 4, scale: 0.9 }}
              transition={{ type: 'spring', stiffness: 500, damping: 32 }}
              style={{ left: `${clampedThumbPct}%` }}
              className="pointer-events-none absolute -top-9 -translate-x-1/2 z-30 px-2.5 py-1 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[11.5px] font-bold tabular-nums shadow-md"
            >
              {formatAudioTime(elapsedSec)}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Fixed-height morph stage so caption underneath stays rock-solid without jumping */}
        <div style={{ height: idleSize + 8 }} className="w-full flex items-center justify-center">
          {trouble && <RecordingNotice trouble={trouble} onTry={play} className="flex-col gap-3 text-center" />}
          {!trouble && (
            <motion.div
              ref={morphRef}
              role="button"
              tabIndex={0}
              data-no-tab-swipe={playing ? 'true' : undefined}
              aria-label={playing ? 'Tap to pause or hold to scrub voice memo' : 'Play voice memo'}
              onKeyDown={(e) => {
                if (e.key === ' ' || e.key === 'Enter') {
                  e.preventDefault();
                  if (playing) pause();
                  else void play();
                }
              }}
              onClick={handleClick}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerCancel}
              animate={{
                width: playing ? containerWidth : idleSize,
                height: playing ? flatHeight : idleSize,
                borderRadius: playing ? 24 : idleSize / 2,
                scale: scrubbing ? 1.018 : 1,
              }}
              whileTap={!playing ? { scale: 0.92 } : undefined}
              transition={{
                type: 'spring',
                stiffness: 380,
                damping: 31,
                mass: 0.82,
              }}
              style={{
                touchAction: scrubbing ? 'none' : 'pan-y',
              }}
              className={`relative overflow-hidden select-none cursor-pointer flex items-center justify-center transition-colors duration-200 ${
                playing
                  ? scrubbing
                    ? 'bg-[var(--bg-secondary)] border-2 border-[var(--warm-accent)] shadow-md'
                    : 'bg-[var(--bg-secondary)] border border-[var(--separator)] shadow-xs'
                  : 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-lg'
              }`}
            >
              {!playing && progress > 0.01 && (
                <svg
                  width={idleSize}
                  height={idleSize}
                  viewBox={`0 0 ${idleSize} ${idleSize}`}
                  className="pointer-events-none absolute inset-0 -rotate-90"
                >
                  <circle
                    cx={idleSize / 2}
                    cy={idleSize / 2}
                    r={ringRadius}
                    fill="none"
                    stroke="var(--warm-accent)"
                    strokeWidth={3.5}
                    strokeLinecap="round"
                    strokeDasharray={ringCircumference}
                    strokeDashoffset={ringOffset}
                  />
                </svg>
              )}

              {/* Overlapping crossfade (zero empty-box flash!) */}
              <AnimatePresence initial={false}>
                {!playing ? (
                  <motion.span
                    key="play-icon"
                    initial={{ opacity: 0, scale: 0.6 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.5 }}
                    transition={{ duration: 0.14 }}
                    className="absolute inset-0 flex items-center justify-center"
                  >
                    <Play className="w-9 h-9 translate-x-[2.5px] fill-current" />
                  </motion.span>
                ) : (
                  <motion.div
                    key="waveform"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.18 }}
                    className="absolute inset-0 px-3.5 flex items-center justify-between gap-[3px]"
                  >
                    {bars.map((height, idx) => {
                      const barRatio = idx / Math.max(1, bars.length - 1);
                      const isPlayed = barRatio <= progress;
                      const centerDist = Math.abs(idx - (bars.length - 1) / 2);
                      return (
                        <motion.span
                          key={idx}
                          initial={{ scaleY: 0.15, opacity: 0 }}
                          animate={{
                            scaleY: scrubbing ? 1 : [1, 0.72 + (idx % 4) * 0.15, 1],
                            opacity: 1,
                          }}
                          transition={
                            scrubbing
                              ? { duration: 0.12 }
                              : {
                                  opacity: { duration: 0.16, delay: centerDist * 0.006 },
                                  scaleY: {
                                    delay: centerDist * 0.008,
                                    repeat: Infinity,
                                    duration: 0.55 + (idx % 5) * 0.08,
                                    ease: 'easeInOut',
                                  },
                                }
                          }
                          className="flex-1 max-w-[4.5px] rounded-full transition-colors duration-100"
                          style={{
                            height: `${Math.max(20, Math.min(76, height * 0.78))}%`,
                            backgroundColor: isPlayed
                              ? 'var(--warm-accent)'
                              : 'var(--label-primary)',
                            opacity: isPlayed ? 1 : 0.24,
                          }}
                        />
                      );
                    })}

                    <motion.span
                      animate={{
                        opacity: scrubbing ? 1 : 0.55,
                        scaleY: scrubbing ? 1.08 : 0.85,
                      }}
                      style={{
                        left: `calc(14px + (100% - 28px) * ${progress})`,
                      }}
                      className="pointer-events-none absolute top-2 bottom-2 w-[2.5px] -translate-x-1/2 rounded-full bg-[var(--warm-accent)]"
                    />
                  </motion.div>
                )}
              </AnimatePresence>
            </motion.div>
          )}
        </div>

        {/* Clean Timing + Subtle Gesture Hint */}
        <div className="w-full h-5 flex items-center justify-between mt-2.5 px-1 text-[12px] tabular-nums">
          {playing ? (
            <>
              <span className="font-semibold text-[var(--warm-accent)]">
                {formatAudioTime(elapsedSec)}
              </span>
              <span className="text-[11px] font-medium text-[var(--label-tertiary)]">
                {scrubbing ? 'Scrubbing…' : slow ? 'Loading…' : 'Tap to pause · Hold to scrub'}
              </span>
              <span className="font-semibold text-[var(--label-secondary)]">
                {formatAudioTime(durationSec)}
              </span>
            </>
          ) : (
            <div className="w-full flex items-center justify-center gap-2">
              <span className="font-semibold text-[var(--label-primary)]">
                {progress > 0.01
                  ? `${formatAudioTime(elapsedSec)} / ${formatAudioTime(durationSec)}`
                  : formatAudioTime(durationSec)}
              </span>
              {!trouble && (
                <span className="text-[11.5px] text-[var(--label-tertiary)]">
                  · {slow ? 'Loading…' : 'Tap to play'}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Smaller Auto-Transcribed Caption underneath (Audio-Only Talk only!) */}
      {autoCaption && (
        <div className="px-2 space-y-1.5">
          <div className="inline-flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[var(--label-tertiary)]">
            <Sparkles className="w-3 h-3 text-[var(--warm-accent)]" />
            <span>Auto-caption</span>
          </div>
          <p className="text-[14px] leading-[1.52] text-[var(--label-secondary)]">
            &ldquo;{autoCaption}&rdquo;
          </p>
        </div>
      )}
    </div>
  );
};
