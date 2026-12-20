import React, { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronDown, Copy, Eye, EyeOff, Pencil, Plus, Scissors, Trash2, Volume2, VolumeX } from 'lucide-react';
import { playDetentClick, playSoftTap } from '../utils/sound';
import { ClipStrip } from './ClipStrip';
import { snapSec, StudioTrack } from './timeline';

export type DragMode = 'start' | 'end' | 'move';

/** The room for a grip and its edge, on either side of the stretch of time a bar stands for. */
const GRIP_PX = 20;
/** Between its grips, even the shortest bar is wide enough for a finger to move it by. */
const SMALLEST_PX = 44;

const BAR_COLORS = {
  main: 'linear-gradient(90deg, #2e2b25 0%, #433f37 100%)',
  overlay: 'linear-gradient(90deg, #43563c 0%, #5c7552 100%)',
  text: 'linear-gradient(90deg, #565147 0%, #706a5e 100%)',
  sound: 'linear-gradient(90deg, #345746 0%, #45705b 100%)',
};
const BADGE_COLORS = {
  main: 'bg-white/15 text-white',
  overlay: 'bg-[var(--warm-tint)] text-[var(--warm-accent-dark)]',
  text: 'bg-white/12 text-white/80',
  sound: 'bg-[#45705b]/30 text-[#a5ccb8]',
};

/** Renders a subtle in-bar waveform from already-decoded audio peaks using canvas (zero extra decode, zero <img>). */
const SoundWaveform: React.FC<{
  peaks: number[];
  offset: number;
  duration: number;
  sourceSec: number;
  hidden?: boolean;
}> = React.memo(({ peaks, offset, duration, sourceSec, hidden }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || peaks.length === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { width, height } = canvas;
    ctx.clearRect(0, 0, width, height);
    const total = Number.isFinite(sourceSec) && sourceSec > 0 ? sourceSec : duration;
    const fromRatio = Math.max(0, Math.min(1, offset / Math.max(0.001, total)));
    const toRatio = Math.max(fromRatio, Math.min(1, (offset + duration) / Math.max(0.001, total)));
    const startIdx = Math.floor(fromRatio * peaks.length);
    const endIdx = Math.max(startIdx + 1, Math.ceil(toRatio * peaks.length));
    const slice = peaks.slice(startIdx, endIdx);
    if (slice.length === 0) return;

    const bars = Math.min(44, Math.max(8, slice.length));
    const gap = 1.5;
    const barW = Math.max(1.5, (width - gap * (bars - 1)) / bars);
    ctx.fillStyle = hidden ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.34)';
    for (let i = 0; i < bars; i++) {
      const idx = Math.min(slice.length - 1, Math.floor((i / bars) * slice.length));
      const amp = Math.max(0.12, Math.min(1, slice[idx]));
      const h = Math.max(2, amp * (height - 2));
      const x = i * (barW + gap);
      const y = (height - h) / 2;
      ctx.fillRect(x, y, barW, h);
    }
  }, [peaks, offset, duration, sourceSec, hidden]);

  return (
    <canvas
      ref={canvasRef}
      width={160}
      height={24}
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0.5 inset-y-1.5 w-[calc(100%-4px)] h-[calc(100%-12px)]"
    />
  );
});

interface TrimBarProps {
  track: StudioTrack;
  label: string;
  /** The stretch of the timeline the lane shows. */
  view: { start: number; end: number };
  /** The view is held still while a bar is dragged; otherwise the bars glide to where it moves them. */
  held?: boolean;
  /** Optional explicit playhead; when omitted, driven at 60fps via CSS var --studio-playhead (zero re-renders). */
  playhead?: number;
  /** The part of the timeline the finished video keeps; the rest of the lane is dimmed. */
  kept: { start: number; end: number };
  /** Cannot be dragged right now. */
  locked?: boolean;
  /** Grows while the microphone records. */
  live?: boolean;
  /** Pre-computed audio waveform peaks for sound/voiceover tracks. */
  peaks?: number[] | null;
  /** Returns magnetic snap points in timeline seconds when a drag begins. */
  getSnapTargets?: () => number[];
  /** Where the dragged end, or the start of a dragged bar, should go. */
  onDrag: (mode: DragMode, toSec: number, isFirst: boolean, snapped?: boolean) => void;
  onDragEnd?: () => void;
  onDragCancel?: () => void;
}

export const TrimBar: React.FC<TrimBarProps> = React.memo(
  ({
    track,
    label,
    view,
    held,
    playhead,
    kept,
    locked,
    live,
    peaks,
    getSnapTargets,
    onDrag,
    onDragEnd,
    onDragCancel,
  }) => {
    const laneRef = useRef<HTMLDivElement>(null);
    const dragRef = useRef<{
      mode: DragMode;
      startX: number;
      startY: number;
      from: number;
      width: number;
      tick: number;
      moved: boolean;
      axis: 'none' | 'x' | 'y';
      snaps: number[];
      snappedAt: number | null;
    } | null>(null);

    const viewSec = view.end - view.start;
    const pct = (sec: number) => ((sec - view.start) / viewSec) * 100;
    // The part of the bar in view; in a long clip its own sound reaches far beyond the lane.
    const shown = {
      start: Math.min(view.end, Math.max(view.start, track.start)),
      end: Math.max(view.start, Math.min(view.end, track.end)),
    };
    const duration = Math.max(0, track.end - track.start);
    const heard = Math.max(0, Math.min(track.end, kept.end) - Math.max(track.start, kept.start));
    const [from, to] = [pct(shown.start), pct(shown.end)];
    // What lies outside the finished video is dimmed, in the bar and in the empty lane behind it.
    const cutOff = {
      before: ((kept.start - shown.start) / Math.max(0.0001, shown.end - shown.start)) * 100,
      after: ((shown.end - kept.end) / Math.max(0.0001, shown.end - shown.start)) * 100,
    };
    const isCut = { start: track.start < kept.start - 0.001, end: track.end > kept.end + 0.001 };

    const startDrag = (e: React.PointerEvent, mode: DragMode) => {
      if (locked || !laneRef.current) return;
      e.stopPropagation();
      try {
        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      } catch {
        // iOS Safari / synthetic events may reject pointer capture if pointer is not active
      }
      const origin = mode === 'end' ? shown.end : mode === 'start' ? shown.start : track.start;
      dragRef.current = {
        mode,
        startX: e.clientX,
        startY: e.clientY,
        from: origin,
        width: laneRef.current.clientWidth || 240,
        tick: Math.round(origin),
        moved: false,
        axis: mode === 'move' ? 'none' : 'x',
        snaps: getSnapTargets?.() ?? [],
        snappedAt: null,
      };
    };

    const onMove = (e: React.PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      // Let vertical flicks on a bar body scroll the track list naturally.
      if (drag.axis === 'none') {
        if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 8) {
          drag.axis = 'y';
          dragRef.current = null;
          try {
            (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
          } catch {
            // ignore synthetic events without active capture
          }
          return;
        }
        if (Math.abs(dx) < 3) return;
        drag.axis = 'x';
      }
      e.stopPropagation();
      if (!drag.moved && Math.abs(dx) < 3) return;
      const rawTo = drag.from + (dx / drag.width) * viewSec;
      let target = rawTo;
      let snapped = false;

      const threshold = Math.min(0.15, (4 / drag.width) * viewSec);
      if (drag.snaps.length > 0 && threshold > 0 && Math.abs(rawTo - drag.from) >= threshold) {
        if (drag.mode === 'move') {
          const lead = snapSec(rawTo, drag.snaps, threshold);
          const trail = snapSec(rawTo + duration, drag.snaps, threshold);
          if (lead.snapped && (!trail.snapped || Math.abs(lead.sec - rawTo) <= Math.abs(trail.sec - (rawTo + duration)))) {
            target = lead.sec;
            snapped = true;
          } else if (trail.snapped) {
            target = trail.sec - duration;
            snapped = true;
          }
        } else {
          const hit = snapSec(rawTo, drag.snaps, threshold);
          if (hit.snapped) {
            target = hit.sec;
            snapped = true;
          }
        }
      }

      if (snapped && drag.snappedAt !== target) {
        drag.snappedAt = target;
        drag.tick = Math.round(target);
        playDetentClick();
      } else if (!snapped) {
        drag.snappedAt = null;
        if (Math.round(target) !== drag.tick) {
          drag.tick = Math.round(target);
          playDetentClick();
        }
      }
      onDrag(drag.mode, target, !drag.moved, snapped);
      drag.moved = true;
    };

    const endDrag = () => {
      if (dragRef.current?.moved) onDragEnd?.();
      dragRef.current = null;
    };

    const cancelDrag = () => {
      if (dragRef.current?.moved) onDragCancel?.();
      dragRef.current = null;
    };

    const handlers = (mode: DragMode) => ({
      onPointerDown: (e: React.PointerEvent) => startDrag(e, mode),
      onPointerMove: onMove,
      onPointerUp: endDrag,
      onPointerCancel: cancelDrag,
    });

    const isMain = track.kind === 'main';
    const grip = (mode: 'start' | 'end') => (
      <div
        {...handlers(mode)}
        data-grip={mode}
        aria-label={mode === 'start' ? 'Trim start' : 'Trim end'}
        className={`relative h-full w-[19px] flex items-center justify-center shrink-0 cursor-ew-resize touch-none after:absolute after:-inset-y-[6px] ${
          isCut[mode]
            ? 'bg-black/65'
            : isMain
              ? 'bg-[#9ab38e]/30'
              : 'bg-black/38'
        } ${
          mode === 'start'
            ? `rounded-l-[8px] border-r ${isMain ? 'border-[#9ab38e]/45' : 'border-white/15'} after:-left-[16px] after:right-0 @min-[128px]:after:-right-2.5`
            : `rounded-r-[8px] border-l ${isMain ? 'border-[#9ab38e]/45' : 'border-white/15'} after:-right-[16px] after:left-0 @min-[128px]:after:-left-2.5`
        }`}
      >
        <span className={`w-[3px] h-4 rounded-full ${isMain ? 'bg-[#f2ede3]' : 'bg-white/90'}`} />
      </div>
    );

    const playheadTransform =
      playhead !== undefined
        ? `translate3d(${Math.min(100, Math.max(0, pct(playhead)))}%, 0, 0)`
        : 'translate3d(var(--studio-playhead, 0%), 0, 0)';

    return (
      <div className="flex-1 min-w-0 h-10 px-5 rounded-[11px] bg-white/[0.06] select-none touch-pan-y">
        {/* From its left to its right edge this is the stretch of time in view; the grips reach out of it. */}
        <div ref={laneRef} className="relative h-full">
          {track.kind !== 'main' && from < to && (
            <>
              {pct(kept.start) > 0 && (
                <div
                  className="pointer-events-none absolute inset-y-0 -left-5 rounded-l-[11px] bg-black/55"
                  style={{ width: `calc(${pct(kept.start)}% + ${GRIP_PX}px)` }}
                />
              )}
              {pct(kept.end) < 100 && (
                <div
                  className="pointer-events-none absolute inset-y-0 -right-5 rounded-r-[11px] bg-black/55"
                  style={{ left: `${pct(kept.end)}%` }}
                />
              )}
            </>
          )}
          <div
            {...handlers('move')}
            data-track={track.id}
            style={{
              left: `calc(min(max(0%, min(${from}%, ${(from + to) / 2}% - ${SMALLEST_PX / 2}px)), 100% - ${SMALLEST_PX}px) - ${GRIP_PX}px)`,
              width: `calc(max(${SMALLEST_PX}px, ${to - from}%) + ${2 * GRIP_PX}px)`,
              background: track.hidden ? 'rgba(255,255,255,0.12)' : BAR_COLORS[track.kind],
              borderColor: live ? '#ff5733' : 'rgba(255,255,255,0.22)',
              opacity: track.hidden ? 0.6 : 1,
            }}
            className={`@container isolate absolute top-0.5 bottom-0.5 rounded-[9px] border flex items-center cursor-grab active:cursor-grabbing touch-pan-y after:absolute after:inset-x-0 after:-inset-y-[5px] after:-z-10 ${
              held || live ? '' : 'transition-[left,width] duration-150'
            }`}
          >
            {grip('start')}
            <div className="relative flex-1 min-w-0 h-full px-1 flex items-center justify-center overflow-hidden whitespace-pre text-[10.5px] font-semibold text-white tabular-nums pointer-events-none">
              {track.kind === 'sound' && !live && peaks && peaks.length > 0 && (
                <SoundWaveform
                  peaks={peaks}
                  offset={track.offset}
                  duration={duration}
                  sourceSec={track.sourceSec}
                  hidden={track.hidden}
                />
              )}
              {cutOff.before > 0 && <span className="absolute inset-y-0 left-0 bg-black/55" style={{ width: `${cutOff.before}%` }} />}
              {cutOff.after > 0 && <span className="absolute inset-y-0 right-0 bg-black/55" style={{ width: `${cutOff.after}%` }} />}
              {live && <span className="relative">● </span>}
              <span className="relative truncate hidden @min-[128px]:block">{label}</span>
              {!live && <span className="relative hidden @min-[128px]:block"> · </span>}
              {!live && <span className="relative">{heard.toFixed(1)}s</span>}
            </div>
            {grip('end')}
          </div>
          <div className="pointer-events-none absolute inset-0 overflow-hidden z-20">
            <div
              className="h-full w-full will-change-transform"
              style={{ transform: playheadTransform }}
            >
              <div className="h-full w-[1.5px] bg-[var(--warm-accent-dark)]" />
            </div>
          </div>
        </div>
      </div>
    );
  }
);

interface TrackRowProps extends TrimBarProps {
  name: string;
  expanded: boolean;
  canSplit?: boolean;
  /** False only when this is the sole main clip in the project. */
  canRemove?: boolean;
  /** Optional + button rendered at the end of the last row in each layer group. */
  onAppend?: () => void;
  appendLabel?: string;
  appendDisabled?: boolean;
  /** Keeps the right-side column aligned across rows when some rows show a + button. */
  reserveAppendSpace?: boolean;
  onToggleExpanded: () => void;
  onToggleHidden: () => void;
  onDuplicate?: () => void;
  onSplit?: () => void;
  onEditText?: () => void;
  onRemove: () => void;
  onVolume: (volume: number) => void;
  /** Plays another part of a clip on top. */
  onSlip: (toSec: number, isFirst: boolean) => void;
  onSlipEnd?: () => void;
}

/** One track: its label (which opens a clean action drawer below without crushing the bar) and its full-width bar. */
export const TrackRow: React.FC<TrackRowProps> = React.memo(
  ({
    name,
    expanded,
    canSplit,
    canRemove = true,
    onAppend,
    appendLabel,
    appendDisabled,
    reserveAppendSpace = false,
    onToggleExpanded,
    onToggleHidden,
    onDuplicate,
    onSplit,
    onEditText,
    onRemove,
    onVolume,
    onSlip,
    onSlipEnd,
    ...bar
  }) => {
    const { track } = bar;
    const rowRef = useRef<HTMLDivElement>(null);
    // The action drawer & volume open below the bar, which may be out of sight on a small phone.
    useEffect(() => {
      if (expanded) rowRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    }, [expanded]);

    const isSound = track.kind === 'sound';
    const isMain = track.kind === 'main';
    const hasMenu = !isMain || canRemove;
    // The touch area is measured from inside the border, so it reaches out 3 px for 44 in all.
    const badge = `relative after:absolute after:-inset-y-[3px] after:-left-px after:-right-[5px] h-10 w-[54px] rounded-[10px] text-[10.5px] font-bold flex items-center justify-center gap-0.5 px-1 border shrink-0 transition-colors ${
      expanded ? 'border-white/55' : 'border-transparent'
    } ${BADGE_COLORS[track.kind]}`;
    const pill =
      'h-10 px-2.5 rounded-[10px] text-[11.5px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0 transition-opacity disabled:opacity-35';
    const hideLabel = isSound ? (track.hidden ? 'Turn sound on' : 'Mute') : track.hidden ? 'Show' : 'Hide';
    const hideShort = isSound ? (track.hidden ? 'Unmute' : 'Mute') : track.hidden ? 'Show' : 'Hide';
    const HideIcon = isSound ? (track.hidden ? Volume2 : VolumeX) : track.hidden ? Eye : EyeOff;

    return (
      <div ref={rowRef} className="space-y-1.5">
        <div className="flex items-center gap-1.5">
          {!hasMenu ? (
            <span className={badge}>{name}</span>
          ) : (
            <motion.button
              type="button"
              whileTap={{ scale: 0.92 }}
              onClick={onToggleExpanded}
              aria-label={`${name} options`}
              aria-expanded={expanded}
              className={`${badge} cursor-pointer`}
            >
              <span className="truncate">{name}</span>
              <ChevronDown
                className={`w-2.5 h-2.5 shrink-0 opacity-70 transition-transform duration-150 ${expanded ? 'rotate-180' : ''}`}
              />
            </motion.button>
          )}
          <TrimBar {...bar} />
          {onAppend ? (
            <motion.button
              type="button"
              whileTap={{ scale: 0.9 }}
              disabled={bar.locked || appendDisabled}
              onClick={() => {
                playSoftTap();
                onAppend();
              }}
              aria-label={appendLabel ?? `Add to ${name}`}
              title={appendLabel ?? `Add to ${name}`}
              className="tap-area h-10 w-9 rounded-[10px] bg-white/10 border border-white/12 text-[#9ab38e] flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-30"
            >
              <Plus className="w-4 h-4 stroke-[2.5]" aria-hidden />
            </motion.button>
          ) : (
            reserveAppendSpace && <span className="w-9 shrink-0" aria-hidden="true" />
          )}
        </div>

        <AnimatePresence initial={false}>
          {expanded && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.16, ease: 'easeOut' }}
              className="overflow-hidden"
            >
              <div className="rounded-[14px] bg-white/[0.06] border border-white/10 p-2 space-y-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {!isMain && (
                    <button
                      type="button"
                      onClick={onToggleHidden}
                      aria-label={hideLabel}
                      className={`${pill} bg-white/12 text-white`}
                    >
                      <HideIcon className={`w-3.5 h-3.5 ${track.hidden ? 'text-[var(--warm-accent-dark)]' : ''}`} />
                      <span aria-hidden="true">{hideShort}</span>
                    </button>
                  )}
                  {onSplit && (
                    <button
                      type="button"
                      disabled={!canSplit}
                      onClick={onSplit}
                      aria-label="Split"
                      className={`${pill} bg-white/12 text-white`}
                    >
                      <Scissors className="w-3.5 h-3.5" />
                      <span>Split</span>
                    </button>
                  )}
                  {onDuplicate && (
                    <button
                      type="button"
                      onClick={onDuplicate}
                      aria-label="Copy"
                      className={`${pill} bg-white/12 text-white`}
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy</span>
                    </button>
                  )}
                  {onEditText && (
                    <button
                      type="button"
                      onClick={onEditText}
                      aria-label="Edit text"
                      className={`${pill} bg-white/12 text-white`}
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>Edit</span>
                    </button>
                  )}
                  {canRemove && (
                    <button
                      type="button"
                      onClick={onRemove}
                      aria-label="Remove"
                      className={`${pill} bg-red-500/20 text-red-300 ml-auto`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Remove</span>
                    </button>
                  )}
                </div>

                {isSound && (
                  <div className="flex items-center gap-2.5 pl-1 pr-1 h-10 text-[11.5px] text-white/80">
                    <label className="flex-1 flex items-center gap-2.5 h-full">
                      Volume
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={1}
                        value={Math.round((track.volume ?? 1) * 100)}
                        onChange={(e) => onVolume(Number(e.target.value) / 100)}
                        className="flex-1 accent-white h-10 cursor-pointer"
                      />
                    </label>
                    <span className="w-8 text-right font-mono text-[11px] text-white/60 tabular-nums">
                      {Math.round((track.volume ?? 1) * 100)}%
                    </span>
                  </div>
                )}

                {track.kind === 'overlay' &&
                  track.sourceSec - (track.end - track.start) > 0.5 &&
                  Number.isFinite(track.sourceSec) && (
                    <ClipStrip
                      label="Which part of this clip"
                      clipSec={track.sourceSec}
                      start={track.offset}
                      length={track.end - track.start}
                      disabled={bar.locked}
                      onMove={onSlip}
                      onMoveEnd={onSlipEnd}
                    />
                  )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  }
);
