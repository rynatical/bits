import React, { RefObject, useEffect, useRef, useState } from 'react';
import { animate, motion, useMotionValue, useReducedMotion, useTransform } from 'framer-motion';
import { ArrowDown, Check, CircleAlert, Loader2 } from 'lucide-react';
import { playDetentClick } from '../utils/sound';
import { RefreshControl, useRefresh } from '../utils/useRefresh';

/** How far the indicator has to come down, in px. The finger travels about twice that. */
const FAR_ENOUGH = 62;
const FURTHEST = 96;
const HIDDEN = -44;

interface PullToRefreshProps {
  refresh: RefreshControl;
  /** The list that scrolls. A pull counts only when it starts in there, at the very top. */
  scrollRef: RefObject<HTMLElement | null>;
  /** Where the indicator comes to rest, for pages with a header on top of the list. */
  top?: string;
}

/**
 * Pull down from the very top to load this page again. Put it next to the list, inside the same
 * positioned box; it lies on top and moves nothing that is already there.
 */
export const PullToRefresh: React.FC<PullToRefreshProps> = ({
  refresh,
  scrollRef,
  top = 'env(safe-area-inset-top, 0px)',
}) => {
  const calm = useReducedMotion();
  const y = useMotionValue(HIDDEN);
  const turn = useTransform(y, [0, FAR_ENOUGH], [0, 180], { clamp: true });
  const opacity = useTransform(y, [HIDDEN, 0], [0, 1], { clamp: true });
  const [pulling, setPulling] = useState(false);
  const [farEnough, setFarEnough] = useState(false);
  const latest = useRef(refresh);
  latest.current = refresh;

  // The list may appear later than this component, when a page shows a loading screen first
  const [list, setList] = useState<HTMLElement | null>(null);
  useEffect(() => setList(scrollRef.current));

  useEffect(() => {
    if (!list) return;
    const settle = (to: number) => {
      if (calm) y.set(to);
      else animate(y, to, { type: 'spring', stiffness: 420, damping: 38 });
    };
    return watchPulls(list, {
      mayStart: () => latest.current.phase !== 'refreshing',
      onPull: (distance) => {
        const shown = Math.min(FURTHEST, Math.max(0, distance) * 0.5);
        setPulling(true);
        setFarEnough((was) => {
          const is = shown >= FAR_ENOUGH;
          if (is && !was) playDetentClick();
          return is;
        });
        y.set(HIDDEN + Math.min(1, shown / 24) * -HIDDEN + shown);
      },
      onEnd: (distance) => {
        setPulling(false);
        setFarEnough(false);
        if (distance * 0.5 >= FAR_ENOUGH) latest.current.refresh();
        else settle(HIDDEN);
      },
    });
  }, [list, calm, y]);

  const { phase, message } = refresh;
  useEffect(() => {
    if (pulling) return;
    const to = phase === 'idle' ? HIDDEN : 12;
    if (calm) y.set(to);
    else void animate(y, to, { type: 'spring', stiffness: 420, damping: 38 });
  }, [phase, pulling, calm, y]);

  const Icon = phase === 'refreshing' ? Loader2 : phase === 'failed' ? CircleAlert : phase === 'done' ? Check : ArrowDown;
  return (
    <div className="pointer-events-none absolute inset-x-0 z-40 flex justify-center px-4" style={{ top }}>
      <motion.div
        style={{ y, opacity }}
        className={`glass-pill message-pill max-w-full rounded-full pl-3 pr-4 min-h-9 py-1.5 flex items-center gap-2 text-[13px] font-semibold ${
          pulling && farEnough ? 'text-[var(--warm-accent)]' : 'text-[var(--label-primary)]'
        }`}
      >
        <motion.span style={{ rotate: pulling && !calm ? turn : 0 }} className="shrink-0">
          <Icon className={`w-4 h-4 ${phase === 'refreshing' && !calm ? 'animate-spin' : ''}`} aria-hidden />
        </motion.span>
        {pulling && <span aria-hidden>{farEnough ? 'Let go to refresh' : 'Pull to refresh'}</span>}
        <span role="status" className={pulling ? 'sr-only' : undefined}>
          {message}
        </span>
      </motion.div>
    </div>
  );
};

/** One thing that fills the screen, without a list of its own: pulled down, it is loaded again. */
export const PullArea: React.FC<{ load: () => Promise<unknown>; top?: string; children: React.ReactNode }> = ({
  load,
  top,
  children,
}) => {
  const area = useRef<HTMLDivElement>(null);
  return (
    <div ref={area} className="relative h-full">
      <PullToRefresh refresh={useRefresh(load)} scrollRef={area} top={top} />
      {children}
    </div>
  );
};

/** A page title that refreshes the page when tapped: the way without pulling. */
export const RefreshTitle: React.FC<{
  refresh: RefreshControl;
  children: React.ReactNode;
  as?: 'h1' | 'h2' | 'h3';
  className?: string;
}> = ({ refresh, children, as: Heading = 'h2', className }) => (
  <Heading className={className}>
    <button type="button" title="Refresh" onClick={refresh.refresh} className="tap-area max-w-full cursor-pointer text-left">
      {children}
      <span className="sr-only">, refresh</span>
    </button>
  </Heading>
);

interface PullHandlers {
  mayStart: () => boolean;
  onPull: (distance: number) => void;
  onEnd: (distance: number) => void;
}

/** Calls back only for a one-finger drag down that starts in `list` while it is at its very top. */
function watchPulls(list: HTMLElement, { mayStart, onPull, onEnd }: PullHandlers): () => void {
  let startX = 0;
  let startY = 0;
  let distance = 0;
  let tracking = false;
  let pulling = false;

  const start = (e: TouchEvent) => {
    if (pulling) return;
    tracking =
      e.touches.length === 1 && list.scrollTop <= 0 && mayStart() && !isDraggedItself(e.target, list);
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    distance = 0;
  };
  const move = (e: TouchEvent) => {
    if (!tracking) return;
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;
    if (!pulling && (e.touches.length > 1 || dy <= 0 || Math.abs(dx) >= dy)) {
      // A tiny wobble decides nothing yet
      if (e.touches.length > 1 || Math.hypot(dx, dy) > 5) tracking = false;
      return;
    }
    // Ours from the first step on: once the browser has started to scroll, it can't be stopped
    if (e.cancelable) e.preventDefault();
    distance = dy;
    if (dy > 5) pulling = true;
    if (pulling) onPull(distance);
  };
  const end = () => {
    tracking = false;
    if (pulling) onEnd(distance);
    pulling = false;
  };

  // The browser waits for this listener before it scrolls, so it is there only while the list is at
  // its top. Adding it when the finger lands would be too late: iPhones have decided by then.
  let listening = false;
  const listenAtTop = () => {
    const atTop = list.scrollTop <= 0;
    if (atTop === listening) return;
    listening = atTop;
    if (atTop) list.addEventListener('touchmove', move, { passive: false });
    else list.removeEventListener('touchmove', move);
  };

  const before = list.style.overscrollBehaviorY;
  list.style.overscrollBehaviorY = 'contain';
  listenAtTop();
  list.addEventListener('scroll', listenAtTop, { passive: true });
  list.addEventListener('touchstart', start, { passive: true });
  list.addEventListener('touchend', end);
  list.addEventListener('touchcancel', end);
  return () => {
    list.style.overscrollBehaviorY = before;
    list.removeEventListener('scroll', listenAtTop);
    list.removeEventListener('touchstart', start);
    list.removeEventListener('touchmove', move);
    list.removeEventListener('touchend', end);
    list.removeEventListener('touchcancel', end);
  };
}

/** Sliders, recordings being scrubbed, text fields, inner lists and sheets have their own use for a drag. */
function isDraggedItself(target: EventTarget | null, list: HTMLElement): boolean {
  for (let el = target as HTMLElement | null; el && el !== list; el = el.parentElement) {
    if (el.matches('input, textarea, [contenteditable="true"], [role="slider"], [role="dialog"], [data-no-pull]')) {
      return true;
    }
    const style = getComputedStyle(el);
    if (style.touchAction === 'none') return true;
    if (el.scrollTop > 0 && el.scrollHeight > el.clientHeight && /auto|scroll/.test(style.overflowY)) return true;
  }
  return false;
}
