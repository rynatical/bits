import React, { useRef } from 'react';
import { playDetentClick } from '../utils/sound';
import { formatClock } from './timeline';

/** The chosen part never looks narrower than this, however long the clip is. */
const SMALLEST_PX = 28;

interface ClipStripProps {
  label: string;
  /** How long the whole clip runs, and the part of it that is used. */
  clipSec: number;
  start: number;
  length: number;
  disabled?: boolean;
  /** Where the part should start. `isFirst` at the beginning of each drag or step. */
  onMove: (toSec: number, isFirst: boolean) => void;
  onMoveEnd?: () => void;
}

/** A whole long clip on one line. Dragging anywhere on it slides the part that is used. */
export const ClipStrip: React.FC<ClipStripProps> = React.memo(({ label, clipSec, start, length, disabled, onMove, onMoveEnd }) => {
  const stripRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ left: number; travel: number; grabbedAt: number; tick: number; moved: boolean } | null>(null);
  const room = Math.max(0, clipSec - length);
  const windowWidth = `max(${SMALLEST_PX}px, ${(length / clipSec) * 100}%)`;

  /** The strip as the finger meets it: where it begins, how wide the part is and how far it can travel. */
  const measure = () => {
    const { left, width } = stripRef.current!.getBoundingClientRect();
    const part = Math.max(SMALLEST_PX, (length / clipSec) * width);
    return { left, part, travel: Math.max(1, width - part) };
  };
  const slideTo = (x: number) => {
    const drag = dragRef.current!;
    const to = Math.min(room, Math.max(0, ((x - drag.left - drag.grabbedAt) / drag.travel) * room));
    if (Math.round(to / 5) !== drag.tick) {
      drag.tick = Math.round(to / 5);
      playDetentClick();
    }
    onMove(to, !drag.moved);
    drag.moved = true;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (disabled) return;
    try {
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    } catch {
      // ignore non-active pointer id
    }
    const { left, part, travel } = measure();
    const at = e.clientX - left - (room ? (start / room) * travel : 0);
    const isOnPart = at >= 0 && at <= part;
    dragRef.current = { left, travel, grabbedAt: isOnPart ? at : part / 2, tick: Math.round(start / 5), moved: false };
    if (!isOnPart) slideTo(e.clientX);
  };
  const endDrag = () => {
    const moved = dragRef.current?.moved;
    dragRef.current = null;
    if (moved) onMoveEnd?.();
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10 };
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? room : steps[e.key] && start + steps[e.key];
    if (to === undefined || disabled) return;
    e.preventDefault();
    onMove(Math.min(room, Math.max(0, to)), true);
    onMoveEnd?.();
  };

  return (
    <div
      ref={stripRef}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={Math.round(room)}
      aria-valuenow={Math.round(start)}
      aria-valuetext={`${formatClock(start)} to ${formatClock(start + length)}`}
      aria-disabled={disabled}
      onPointerDown={onPointerDown}
      onPointerMove={(e) => dragRef.current && slideTo(e.clientX)}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
      className="relative h-11 w-full shrink-0 rounded-[12px] bg-white/10 select-none touch-none cursor-grab active:cursor-grabbing outline-none focus-visible:ring-2 focus-visible:ring-white/70"
    >
      <div
        style={{ width: windowWidth, left: `calc((100% - ${windowWidth}) * ${room ? start / room : 0})` }}
        className="absolute inset-y-0 rounded-[12px] border-2 border-[var(--warm-accent-dark)] bg-[var(--warm-accent-dark)]/25 flex items-center justify-center gap-[3px]"
      >
        {[0, 1, 2].map((i) => (
          <span key={i} className="w-[2.5px] h-4 rounded-full bg-white/85" />
        ))}
      </div>
    </div>
  );
});
