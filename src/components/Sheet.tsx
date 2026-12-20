import React, { RefObject, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, useDragControls, useReducedMotion } from 'framer-motion';
import { ChevronLeft, X } from 'lucide-react';
import { useBackLayer } from '../utils/backStack';
import { useTapOutside } from '../utils/useTapOutside';

const ROUND_BUTTON =
  'tap-area w-8 h-8 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] flex items-center justify-center cursor-pointer';

interface SheetProps {
  title: string;
  /** Left out while the sheet must not be closed, for example while something is being sent. */
  onClose?: () => void;
  onBack?: () => void;
  /** Nearly full height: for lists, and for forms, where the keyboard takes the lower half. */
  tall?: boolean;
  scrollRef?: RefObject<HTMLDivElement | null>;
  /** Lies on top of the list, such as the pull-to-refresh indicator. */
  overlay?: React.ReactNode;
  children: React.ReactNode;
}

/** A sheet from the bottom, over everything else. Wrap it in AnimatePresence to let it slide out. */
export const Sheet: React.FC<SheetProps> = ({ title, onClose, onBack, tall, scrollRef, overlay, children }) => {
  const calm = useReducedMotion();
  const drag = useDragControls();
  const box = useOverlayFocus(onClose);
  useBackLayer(() => onClose?.());
  useBackLayer(() => onBack?.(), { open: Boolean(onBack) }); // from an inner page to the first one
  const hidden = calm ? { opacity: 0 } : { y: '100%' };

  return (
    <Overlay onTapOutside={onClose} className="items-end">
      <motion.div
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        initial={hidden}
        animate={{ y: 0, opacity: 1 }}
        exit={hidden}
        transition={{ type: 'spring', stiffness: 360, damping: 34 }}
        drag={onClose ? 'y' : false}
        dragControls={drag}
        dragListener={false}
        dragConstraints={{ top: 0, bottom: 0 }}
        dragElastic={{ top: 0, bottom: 0.45 }}
        onDragEnd={(_, info) => {
          if (info.offset.y > 110 || info.velocity.y > 500) onClose?.();
        }}
        onClick={(e) => e.stopPropagation()}
        className={`relative w-full max-h-[calc(100%-env(safe-area-inset-top,0px)-12px)] ${
          tall ? 'h-[92%]' : ''
        } rounded-t-[32px] bg-[var(--bg-grouped)] border-t border-[var(--glass-border)] shadow-2xl flex flex-col overflow-hidden outline-none`}
      >
        {/* Only the top closes the sheet by dragging; the list below keeps its own gestures */}
        <div onPointerDown={(e) => drag.start(e)} style={{ touchAction: 'none' }} className="shrink-0 select-none">
          <div className="w-10 h-1 mx-auto mt-2.5 rounded-full bg-[var(--label-tertiary)]/45" />
          <div className="min-h-12 px-4 pt-2 pb-2 flex items-center gap-3">
            {onBack && (
              <button type="button" onClick={onBack} aria-label="Back" className={ROUND_BUTTON}>
                <ChevronLeft className="w-4.5 h-4.5" />
              </button>
            )}
            <h3 className="flex-1 min-w-0 line-clamp-2 leading-snug break-words font-display text-[18px] font-bold text-[var(--label-primary)]">
              {title}
            </h3>
            {onClose && (
              <button type="button" onClick={onClose} aria-label="Close" className={ROUND_BUTTON}>
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
        <div className="relative flex-1 min-h-0 flex flex-col">
          {overlay}
          <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-4 pt-1 safe-bottom">
            {children}
          </div>
        </div>
      </motion.div>
    </Overlay>
  );
};

/** The dimmed layer behind a sheet or question, as wide as the app and above everything in it. */
export const Overlay: React.FC<{
  onTapOutside?: () => void;
  className?: string;
  children: React.ReactNode;
}> = ({ onTapOutside, className = '', children }) => {
  const tapOutside = useTapOutside(onTapOutside);
  return createPortal(
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      // React passes events on to the sheet this was opened from, even though it lies elsewhere on the page
      onClick={(e) => {
        e.stopPropagation();
        tapOutside();
      }}
      onPointerDown={(e) => e.stopPropagation()}
      className={`fixed inset-0 z-[80] mx-auto w-full max-w-app flex justify-center bg-black/55 backdrop-blur-xs text-[var(--label-primary)] ${className}`}
    >
      {children}
    </motion.div>,
    document.body
  );
};

const openOverlays: object[] = [];

/** Moves the focus in (to `first` if there is one) and back out again, and lets Escape close whatever lies on top. */
export function useOverlayFocus(onClose?: () => void, first?: RefObject<HTMLElement | null>) {
  const box = useRef<HTMLDivElement>(null);
  const [opener] = useState(() => document.activeElement as HTMLElement | null); // before a field in here takes the focus
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const me = {};
    openOverlays.push(me);
    const focused = document.activeElement as HTMLElement | null;
    const isInside = Boolean(box.current?.contains(focused));
    const before = isInside ? opener : focused;
    if (!isInside) (first?.current ?? box.current)?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && openOverlays[openOverlays.length - 1] === me) close.current?.();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      openOverlays.splice(openOverlays.indexOf(me), 1);
      document.removeEventListener('keydown', onKey);
      before?.focus?.({ preventScroll: true });
    };
  }, []);
  return box;
}
