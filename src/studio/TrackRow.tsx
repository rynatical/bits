import React, { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Copy, Eye, EyeOff, Trash2, Volume2, VolumeX } from 'lucide-react';
import { playDetentClick } from '../utils/sound';
import { ClipStrip } from './ClipStrip';
import { StudioTrack } from './timeline';

export type DragMode = 'start' | 'end' | 'move';

/** The room for a grip and its edge, on either side of the stretch of time a bar stands for. */
const GRIP_PX = 20;
/** Between its grips, even the shortest bar is wide enough for a finger to move it by. */
const SMALLEST_PX = 44;

const BAR_COLORS = {
  main: 'linear-gradient(90deg, #27272c 0%, #3d3d45 100%)',
  overlay: 'linear-gradient(90deg, #334d14 0%, #4e7a18 100%)',
  text: 'linear-gradient(90deg, #52525b 0%, #71717a 100%)',
  sound: 'linear-gradient(90deg, #27684b 0%, #337a5a 100%)',
};
const BADGE_COLORS = {
  main: 'bg-white/15 text-white',
  overlay: 'bg-[var(--warm-tint)] text-[var(--warm-accent-dark)]',
  text: 'bg-white/12 text-white/80',
  sound: 'bg-[#2E7D5B]/30 text-[#66d4a3]',
};

interface TrimBarProps {
  track: StudioTrack;
  label: string;
  /** The stretch of the timeline the lane shows. */
  view: { start: number; end: number };
  /** The view is held still while a bar is dragged; otherwise the bars glide to where it moves them. */
  held?: boolean;
  playhead: number;
  /** The part of the timeline the finished video keeps; the rest of the lane is dimmed. */
  kept: { start: number; end: number };
  /** Cannot be dragged right now. */
  locked?: boolean;
  /** Grows while the microphone records. */
  live?: boolean;
  /** Where the dragged end, or the start of a dragged bar, should go. */
  onDrag: (mode: DragMode, toSec: number, isFirst: boolean) => void;
  onDragEnd?: () => void;
}

export const TrimBar: React.FC<TrimBarProps> = ({
  track,
  label,
  view,
  held,
  playhead,
  kept,
  locked,
  live,
  onDrag,
  onDragEnd,
}) => {
  const laneRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ mode: DragMode; startX: number; from: number; width: number; tick: number; moved: boolean } | null>(
    null
  );
  const viewSec = view.end - view.start;
  const pct = (sec: number) => ((sec - view.start) / viewSec) * 100;
  // The part of the bar in view; in a long clip its own sound reaches far beyond the lane.
  const shown = {
    start: Math.min(view.end, Math.max(view.start, track.start)),
    end: Math.max(view.start, Math.min(view.end, track.end)),
  };
  const heard = Math.max(0, Math.min(track.end, kept.end) - Math.max(track.start, kept.start));
  const [from, to] = [pct(shown.start), pct(shown.end)];
  // What lies outside the finished video is dimmed, in the bar and in the empty lane behind it.
  const cutOff = {
    before: ((kept.start - shown.start) / (shown.end - shown.start)) * 100,
    after: ((shown.end - kept.end) / (shown.end - shown.start)) * 100,
  };
  const isCut = { start: track.start < kept.start - 0.001, end: track.end > kept.end + 0.001 };

  const startDrag = (e: React.PointerEvent, mode: DragMode) => {
    if (locked || !laneRef.current) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    const from = mode === 'end' ? shown.end : mode === 'start' ? shown.start : track.start;
    dragRef.current = {
      mode,
      startX: e.clientX,
      from,
      width: laneRef.current.clientWidth || 240,
      tick: Math.round(from),
      moved: false,
    };
  };
  const onMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    e.stopPropagation();
    const moved = e.clientX - drag.startX;
    if (!drag.moved && Math.abs(moved) < 3) return;
    const to = drag.from + (moved / drag.width) * viewSec;
    if (Math.round(to) !== drag.tick) {
      drag.tick = Math.round(to);
      playDetentClick();
    }
    onDrag(drag.mode, to, !drag.moved);
    drag.moved = true;
  };
  const endDrag = () => {
    if (dragRef.current?.moved) onDragEnd?.();
    dragRef.current = null;
  };
  const handlers = (mode: DragMode) => ({
    onPointerDown: (e: React.PointerEvent) => startDrag(e, mode),
    onPointerMove: onMove,
    onPointerUp: endDrag,
    onPointerCancel: endDrag,
  });
  const grip = (mode: 'start' | 'end') => (
    <div
      {...handlers(mode)}
      data-grip={mode}
      className={`relative h-full w-[19px] flex items-center justify-center shrink-0 cursor-ew-resize touch-pan-y after:absolute after:-inset-y-[5px] ${
        isCut[mode] ? 'bg-black/65' : 'bg-black/32'
      } ${
        mode === 'start'
          ? 'rounded-l-[8px] after:-left-[15px] after:right-0 @min-[128px]:after:-right-2.5'
          : 'rounded-r-[8px] after:-right-[15px] after:left-0 @min-[128px]:after:-left-2.5'
      }`}
    >
      <span className="w-[2.5px] h-4 rounded-full bg-white/85" />
    </div>
  );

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
            {cutOff.before > 0 && <span className="absolute inset-y-0 left-0 bg-black/55" style={{ width: `${cutOff.before}%` }} />}
            {cutOff.after > 0 && <span className="absolute inset-y-0 right-0 bg-black/55" style={{ width: `${cutOff.after}%` }} />}
            {live && <span className="relative">● </span>}
            <span className="relative truncate hidden @min-[128px]:block">{label}</span>
            {!live && <span className="relative hidden @min-[128px]:block"> · </span>}
            {!live && <span className="relative">{heard.toFixed(1)}s</span>}
          </div>
          {grip('end')}
        </div>
        <div
          className="pointer-events-none absolute top-0 bottom-0 w-[1.5px] bg-[var(--warm-accent-dark)] z-20"
          style={{ left: `${Math.min(100, Math.max(0, pct(playhead)))}%` }}
        />
      </div>
    </div>
  );
};

interface TrackRowProps extends TrimBarProps {
  name: string;
  expanded: boolean;
  onToggleExpanded: () => void;
  onToggleHidden: () => void;
  onDuplicate?: () => void;
  onRemove: () => void;
  onVolume: (volume: number) => void;
  /** Plays another part of a clip on top. */
  onSlip: (toSec: number, isFirst: boolean) => void;
}

/** One track: its label, which opens into small actions, and its bar. */
export const TrackRow: React.FC<TrackRowProps> = ({
  name,
  expanded,
  onToggleExpanded,
  onToggleHidden,
  onDuplicate,
  onRemove,
  onVolume,
  onSlip,
  ...bar
}) => {
  const { track } = bar;
  const rowRef = useRef<HTMLDivElement>(null);
  // The volume opens below the bar, which may be out of sight on a small phone.
  useEffect(() => {
    if (expanded) rowRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, [expanded]);
  const isSound = track.kind === 'sound';
  // The touch area is measured from inside the border, so it reaches out 3 px for 44 in all.
  const badge = `relative after:absolute after:-inset-y-[3px] after:-left-px after:-right-[5px] h-10 w-[54px] rounded-[10px] text-[11px] font-bold flex items-center justify-center border ${
    expanded ? 'border-white/45' : 'border-transparent'
  } ${BADGE_COLORS[track.kind]}`;
  const action =
    'relative after:absolute after:inset-x-0 after:-inset-y-0.5 w-11 h-10 rounded-[10px] flex items-center justify-center cursor-pointer shrink-0';
  const hideLabel = isSound ? (track.hidden ? 'Turn sound on' : 'Mute') : track.hidden ? 'Show' : 'Hide';
  const HideIcon = isSound ? (track.hidden ? Volume2 : VolumeX) : track.hidden ? Eye : EyeOff;

  return (
    <div ref={rowRef} className="space-y-1.5">
      <div className="flex items-center gap-1.5">
        <div className="relative z-10 flex items-center gap-1 shrink-0">
          {track.kind === 'main' ? (
            <span className={badge}>{name}</span>
          ) : (
            <motion.button
              type="button"
              layout
              whileTap={{ scale: 0.92 }}
              onClick={onToggleExpanded}
              aria-label={`${name} options`}
              aria-expanded={expanded}
              className={`${badge} cursor-pointer`}
            >
              {name}
            </motion.button>
          )}
          <AnimatePresence>
            {expanded && (
              <motion.div
                initial={{ opacity: 0, width: 0, scale: 0.85 }}
                animate={{ opacity: 1, width: 'auto', scale: 1 }}
                exit={{ opacity: 0, width: 0, scale: 0.85 }}
                transition={{ type: 'spring', stiffness: 500, damping: 32 }}
                className="flex items-center gap-1 py-0.5 -my-0.5 overflow-hidden"
              >
                <button type="button" onClick={onToggleHidden} aria-label={hideLabel} className={`${action} bg-white/14 text-white`}>
                  <HideIcon className={`w-3.5 h-3.5 ${track.hidden ? 'text-[var(--warm-accent-dark)]' : ''}`} />
                </button>
                {onDuplicate && (
                  <button type="button" onClick={onDuplicate} aria-label="Copy" className={`${action} bg-white/14 text-white`}>
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                )}
                <button type="button" onClick={onRemove} aria-label="Remove" className={`${action} bg-red-500/25 text-red-300`}>
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        <TrimBar {...bar} />
      </div>
      {expanded && isSound && (
        <label className="flex items-center gap-2.5 pl-1 pr-1 h-11 text-[11.5px] text-white/75">
          Volume
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={Math.round((track.volume ?? 1) * 100)}
            onChange={(e) => onVolume(Number(e.target.value) / 100)}
            className="flex-1 accent-white h-11 cursor-pointer"
          />
        </label>
      )}
      {expanded && track.kind === 'overlay' && track.sourceSec - (track.end - track.start) > 0.5 && Number.isFinite(track.sourceSec) && (
        <ClipStrip
          label="Which part of this clip"
          clipSec={track.sourceSec}
          start={track.offset}
          length={track.end - track.start}
          disabled={bar.locked}
          onMove={onSlip}
        />
      )}
    </div>
  );
};
