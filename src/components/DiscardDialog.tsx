import React, { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { BackLayer } from '../utils/backStack';
import { useTapOutside } from '../utils/useTapOutside';

export interface Question {
  title?: string;
  text: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red, for anything that cannot be brought back. */
  danger?: boolean;
  onConfirm: () => void;
}

/** A question over the whole screen, asked before something is lost. Fills its positioned parent. */
export const DiscardDialog: React.FC<Question & { onCancel: () => void }> = ({
  title = 'Discard this?',
  text,
  confirmLabel = 'Discard',
  cancelLabel = 'Keep editing',
  danger = true,
  onConfirm,
  onCancel,
}) => {
  const tapOutside = useTapOutside(onCancel);
  return (
    <motion.div
      role="alertdialog"
      aria-label={title}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={(e) => {
        e.stopPropagation();
        tapOutside();
      }}
      className="absolute inset-0 z-[80] bg-black/60 backdrop-blur-sm flex items-center justify-center p-6"
    >
      <BackLayer onBack={onCancel} />
      <motion.div
        initial={{ scale: 0.94, y: 8 }}
        animate={{ scale: 1, y: 0 }}
        exit={{ scale: 0.94, y: 8 }}
        transition={{ type: 'spring', stiffness: 420, damping: 32 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[320px] rounded-[28px] bg-[var(--bg-card)] border border-[var(--separator)] p-5 text-center shadow-2xl space-y-4"
      >
        <div className="space-y-1.5">
          <h3 className="font-display text-[18px] font-bold text-[var(--label-primary)]">{title}</h3>
          <p className="text-[13.5px] leading-relaxed text-[var(--label-secondary)]">{text}</p>
        </div>
        <div className="space-y-2">
          <button
            type="button"
            onClick={onConfirm}
            className={`w-full h-11 rounded-full text-[14.5px] font-semibold cursor-pointer ${
              danger ? 'bg-[#c62828] text-white' : 'bg-[var(--accent)] text-[var(--accent-fg)]'
            }`}
          >
            {confirmLabel}
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="w-full h-11 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[14.5px] font-semibold cursor-pointer"
          >
            {cancelLabel}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
};

/** Leaves at once when there is nothing to lose, otherwise asks first. Render `question` in the sheet's outer layer. */
export function useAskBeforeLeaving(
  somethingToLose: boolean,
  text: string,
  cancelLabel?: string
): {
  leave: (go: () => void) => void;
  question: React.ReactNode;
  /** Answers the question with no. Null while there is none. */
  stay: (() => void) | null;
} {
  const [pending, setPending] = useState<(() => void) | null>(null);
  return {
    leave: (go) => (somethingToLose ? setPending(() => go) : go()),
    stay: pending && (() => setPending(null)),
    question: (
      <AnimatePresence>
        {pending && (
          <DiscardDialog
            text={text}
            cancelLabel={cancelLabel}
            onCancel={() => setPending(null)}
            onConfirm={() => {
              setPending(null);
              pending();
            }}
          />
        )}
      </AnimatePresence>
    ),
  };
}
