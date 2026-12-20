import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Check, Loader2, MessageCircle, Sparkles, X } from 'lucide-react';
import { CommentGif, FeedPost } from '../types';
import { useBackLayer } from '../utils/backStack';
import {
  clampGifRange,
  DEFAULT_GIF_SEC,
  GifRange,
  MAX_GIF_SEC,
  MIN_GIF_SEC,
  renderVideoClipToGif,
  uploadAndSaveGif,
} from '../utils/gifMaker';
import { plainError } from '../utils/plainError';
import { playDetentClick, playSoftTap } from '../utils/sound';
import { Overlay, useOverlayFocus } from './Sheet';

interface GifMakerSheetProps {
  post: FeedPost;
  authorName: string;
  onCreated: (gif: CommentGif, openComments: boolean) => void;
  onClose: () => void;
  onShowToast: (msg: string) => void;
}

type DragKind = 'start' | 'end' | 'move';

function formatTenths(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = (safe % 60).toFixed(1).padStart(4, '0');
  return `${mins}:${rem}`;
}

/**
 * Clips a 0.5s to 4.0s silent looping GIF out of any video in your circle,
 * saves it to your personal My GIFs tray, and optionally opens Comments ready to send.
 */
export const GifMakerSheet: React.FC<GifMakerSheetProps> = ({
  post,
  authorName,
  onCreated,
  onClose,
  onShowToast,
}) => {
  const videoUrl = post.videoUrl ?? '';
  const initialDur = post.durationSec && post.durationSec > 0 ? post.durationSec : 10;
  const [duration, setDuration] = useState<number>(initialDur);
  const [range, setRange] = useState<GifRange>(() =>
    clampGifRange(0, Math.min(DEFAULT_GIF_SEC, initialDur), initialDur)
  );
  const [title, setTitle] = useState(() =>
    authorName === 'You' ? 'My clip' : `${authorName}'s clip`
  );
  const [playhead, setPlayhead] = useState(0);
  const [phase, setPhase] = useState<'idle' | 'rendering' | 'saving'>('idle');
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const rangeRef = useRef(range);
  rangeRef.current = range;
  const draggingRef = useRef<{
    kind: DragKind;
    startX: number;
    width: number;
    base: GifRange;
    tick: number;
  } | null>(null);

  const busy = phase !== 'idle';

  const handleClose = () => {
    abortRef.current?.abort();
    onClose();
  };

  useBackLayer(handleClose);
  const box = useOverlayFocus(handleClose);

  useEffect(() => () => abortRef.current?.abort(), []);

  // Keep the live muted preview tightly looped inside [range.start, range.end].
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || !videoUrl) return;
    let raf = 0;

    const tick = () => {
      if (!draggingRef.current && vid.readyState >= 2) {
        const { start, end } = rangeRef.current;
        if (vid.currentTime < start - 0.05 || vid.currentTime >= end - 0.03) {
          vid.currentTime = start;
        }
        setPlayhead(vid.currentTime);
        if (vid.paused && phase === 'idle') {
          vid.play().catch(() => {});
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [videoUrl, phase]);

  const onLoadedMetadata = () => {
    const vid = videoRef.current;
    if (!vid || !Number.isFinite(vid.duration) || vid.duration <= 0) return;
    const realDur = vid.duration;
    setDuration(realDur);
    const next = clampGifRange(rangeRef.current.start, Math.min(rangeRef.current.end, realDur), realDur);
    setRange(next);
    vid.currentTime = next.start;
    vid.play().catch(() => {});
  };

  const beginDrag = (e: React.PointerEvent, kind: DragKind) => {
    if (busy || !barRef.current) return;
    e.stopPropagation();
    try {
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    } catch {
      // ignore synthetic events
    }
    videoRef.current?.pause();
    draggingRef.current = {
      kind,
      startX: e.clientX,
      width: barRef.current.clientWidth || 240,
      base: rangeRef.current,
      tick: Math.round(kind === 'end' ? rangeRef.current.end * 2 : rangeRef.current.start * 2),
    };
  };

  const moveDrag = (e: React.PointerEvent) => {
    const drag = draggingRef.current;
    if (!drag) return;
    e.stopPropagation();
    const dxSec = ((e.clientX - drag.startX) / drag.width) * duration;
    let next: GifRange;
    if (drag.kind === 'start') {
      next = clampGifRange(drag.base.start + dxSec, drag.base.end, duration, 'start');
    } else if (drag.kind === 'end') {
      next = clampGifRange(drag.base.start, drag.base.end + dxSec, duration, 'end');
    } else {
      next = clampGifRange(drag.base.start + dxSec, drag.base.end + dxSec, duration, 'move');
    }
    const tick = Math.round((drag.kind === 'end' ? next.end : next.start) * 2);
    if (tick !== drag.tick) {
      drag.tick = tick;
      playDetentClick();
    }
    setRange(next);
    const seekTo = drag.kind === 'end' ? Math.max(next.start, next.end - 0.05) : next.start;
    if (videoRef.current && videoRef.current.readyState >= 1) {
      videoRef.current.currentTime = seekTo;
    }
    setPlayhead(seekTo);
  };

  const endDrag = () => {
    if (!draggingRef.current) return;
    draggingRef.current = null;
    if (videoRef.current && phase === 'idle') {
      videoRef.current.currentTime = rangeRef.current.start;
      videoRef.current.play().catch(() => {});
    }
  };

  const handleSave = async (openComments: boolean) => {
    if (busy || !videoUrl) return;
    playSoftTap();
    setError(null);
    setPhase('rendering');
    setProgress(0.05);
    videoRef.current?.pause();

    const abort = new AbortController();
    abortRef.current = abort;

    try {
      const res = await fetch(videoUrl, { credentials: 'same-origin', signal: abort.signal });
      if (!res.ok) throw new Error('Could not load that video right now.');
      const videoBlob = await res.blob();
      if (abort.signal.aborted) return;

      const rendered = await renderVideoClipToGif({
        videoBlob,
        startSec: rangeRef.current.start,
        endSec: rangeRef.current.end,
        signal: abort.signal,
        onProgress: (f) => setProgress(0.08 + f * 0.57),
      });
      if (abort.signal.aborted) return;

      setPhase('saving');
      const gif = await uploadAndSaveGif({
        sourcePostId: post.id,
        rendered,
        title: title.trim() || undefined,
        signal: abort.signal,
        onProgress: (f) => setProgress(0.65 + f * 0.35),
      });
      if (abort.signal.aborted) return;

      onCreated(gif, openComments);
    } catch (err: unknown) {
      if (abort.signal.aborted) return;
      const msg = plainError(err);
      setError(msg);
      onShowToast(msg);
      setPhase('idle');
      setProgress(0);
    }
  };

  const clipLen = Math.max(MIN_GIF_SEC, range.end - range.start);
  const startPct = duration > 0 ? (range.start / duration) * 100 : 0;
  const endPct = duration > 0 ? (range.end / duration) * 100 : 100;
  const widthPct = Math.max(4, endPct - startPct);
  const playPct = duration > 0 ? Math.min(endPct, Math.max(startPct, (playhead / duration) * 100)) : startPct;

  return (
    <Overlay onTapOutside={handleClose} className="items-end">
      <motion.div
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Make a GIF"
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%' }}
        transition={{ type: 'spring', stiffness: 360, damping: 34 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-h-[90dvh] rounded-t-[32px] bg-[#1b1a17] text-[#f2ede3] border-t border-white/12 shadow-2xl flex flex-col overflow-hidden outline-none"
      >
        <div className="pt-2.5 pb-1 flex justify-center shrink-0">
          <div className="w-10 h-1 rounded-full bg-white/25" />
        </div>

        <header className="px-4 py-2 border-b border-white/10 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-7 h-7 rounded-full bg-[#9ab38e]/18 text-[#9ab38e] flex items-center justify-center shrink-0">
              <Sparkles className="w-3.5 h-3.5" aria-hidden />
            </span>
            <h3 className="font-display text-[17px] font-bold truncate">Make a GIF</h3>
          </div>
          <motion.button
            type="button"
            whileTap={{ scale: 0.9 }}
            onClick={handleClose}
            aria-label="Close GIF maker"
            className="tap-area w-8 h-8 rounded-full bg-white/10 text-white/80 flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </motion.button>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-4 pt-3.5 pb-5 safe-bottom space-y-4">
          {/* Live silent looping preview */}
          <div className="relative mx-auto w-full max-w-[260px] aspect-[4/5] rounded-[22px] overflow-hidden bg-black border border-white/12 shadow-lg">
            <video
              ref={videoRef}
              src={videoUrl}
              poster={post.mediaUrl}
              muted
              playsInline
              preload="auto"
              onLoadedMetadata={onLoadedMetadata}
              className="w-full h-full object-contain bg-black"
            />
            <span className="pointer-events-none absolute top-2.5 left-2.5 px-2.5 py-1 rounded-full bg-black/65 backdrop-blur-md border border-white/15 text-[11px] font-bold text-[#9ab38e] tabular-nums">
              GIF · {clipLen.toFixed(1)}s
            </span>
          </div>

          {/* Dual-handle tactile trimmer */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[12px] text-white/70 tabular-nums">
              <span>
                {formatTenths(range.start)} to {formatTenths(range.end)}
              </span>
              <span>Up to {MAX_GIF_SEC.toFixed(0)}s loop</span>
            </div>

            <div
              ref={barRef}
              data-testid="gif-range-bar"
              className="relative h-12 rounded-[14px] bg-white/[0.07] border border-white/10 overflow-hidden select-none touch-none"
            >
              {/* Dimmed regions outside selection */}
              <div
                className="pointer-events-none absolute inset-y-0 left-0 bg-black/55"
                style={{ width: `${startPct}%` }}
              />
              <div
                className="pointer-events-none absolute inset-y-0 right-0 bg-black/55"
                style={{ width: `${Math.max(0, 100 - endPct)}%` }}
              />

              {/* Playhead indicator */}
              <div
                className="pointer-events-none absolute inset-y-1 w-[2px] rounded-full bg-[#f2ede3] z-20"
                style={{ left: `${playPct}%` }}
              />

              {/* Active selection window with tactile left/right handles */}
              <div
                data-gif-grip="move"
                aria-label="Move GIF clip"
                onPointerDown={(e) => beginDrag(e, 'move')}
                onPointerMove={moveDrag}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                style={{ left: `${startPct}%`, width: `${widthPct}%` }}
                className="absolute inset-y-0 border-y-2 border-[#9ab38e] bg-[#9ab38e]/16 flex items-center justify-between cursor-grab active:cursor-grabbing z-10"
              >
                <button
                  type="button"
                  data-gif-grip="start"
                  aria-label="Trim GIF start"
                  onPointerDown={(e) => beginDrag(e, 'start')}
                  onPointerMove={moveDrag}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  className="h-full w-5 -ml-0.5 rounded-l-[10px] bg-[#9ab38e] flex items-center justify-center cursor-ew-resize shrink-0"
                >
                  <span className="w-[2.5px] h-5 rounded-full bg-[#171c15]" />
                </button>
                <span className="pointer-events-none text-[10.5px] font-bold text-[#f2ede3] tabular-nums px-1 truncate">
                  {clipLen.toFixed(1)}s
                </span>
                <button
                  type="button"
                  data-gif-grip="end"
                  aria-label="Trim GIF end"
                  onPointerDown={(e) => beginDrag(e, 'end')}
                  onPointerMove={moveDrag}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  className="h-full w-5 -mr-0.5 rounded-r-[10px] bg-[#9ab38e] flex items-center justify-center cursor-ew-resize shrink-0"
                >
                  <span className="w-[2.5px] h-5 rounded-full bg-[#171c15]" />
                </button>
              </div>
            </div>

            <p className="text-[11.5px] text-white/55 text-center">
              Drag the green edges to trim, or slide the middle to pick a moment.
            </p>
          </div>

          {/* Optional label */}
          <div className="space-y-1">
            <input
              type="text"
              maxLength={40}
              disabled={busy}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Name this GIF (optional)"
              aria-label="GIF name"
              className="w-full h-11 px-3.5 rounded-[14px] bg-white/[0.08] border border-white/12 text-[15px] text-[#f2ede3] placeholder:text-white/45 outline-none focus:border-[#9ab38e]/70"
            />
          </div>

          {error && (
            <p role="alert" className="text-[12.5px] text-[#eb8e85] text-center">
              {error}
            </p>
          )}

          {/* Action buttons */}
          {busy ? (
            <div className="rounded-[18px] bg-white/[0.07] border border-white/10 p-3.5 space-y-2">
              <div className="flex items-center justify-between text-[13px] font-semibold">
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin text-[#9ab38e]" />
                  <span>{phase === 'rendering' ? 'Clipping GIF…' : 'Saving to My GIFs…'}</span>
                </span>
                <span className="tabular-nums text-white/70">{Math.round(progress * 100)}%</span>
              </div>
              <div className="h-1.5 rounded-full bg-white/12 overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#9ab38e] transition-[width] duration-150"
                  style={{ width: `${Math.max(8, Math.round(progress * 100))}%` }}
                />
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2.5 pt-1">
              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={() => void handleSave(false)}
                className="flex-1 h-12 rounded-full bg-white/12 text-[#f2ede3] text-[14px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Check className="w-4 h-4 text-[#9ab38e]" />
                <span>Save GIF</span>
              </motion.button>
              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={() => void handleSave(true)}
                className="flex-[1.35] h-12 rounded-full bg-[#9ab38e] text-[#171c15] text-[14px] font-bold flex items-center justify-center gap-1.5 cursor-pointer shadow-md"
              >
                <MessageCircle className="w-4 h-4" />
                <span>Save &amp; Comment</span>
              </motion.button>
            </div>
          )}
        </div>
      </motion.div>
    </Overlay>
  );
};
