import React, { useRef, useState } from 'react';
import { motion, useIsPresent } from 'framer-motion';
import { Loader2 } from 'lucide-react';
import { useBackLayer } from '../utils/backStack';
import { plainError } from '../utils/plainError';
import { Overlay, useOverlayFocus } from './Sheet';

interface ConfirmDialogProps {
  title: string;
  /** Says exactly what will happen. */
  text: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** Red, for anything that cannot be brought back. */
  danger?: boolean;
  /** The question stays open until this is done, and explains itself if it fails. */
  onConfirm: () => Promise<unknown> | void;
  onClose: () => void;
  /** For a second button that does more than staying here, which a tap beside the question always does. */
  onKeep?: () => void;
}

/** Every question in the app looks like this, "Discard this?" too. */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  title,
  text,
  confirmLabel,
  cancelLabel = 'Cancel',
  danger = true,
  onConfirm,
  onClose,
  onKeep = onClose,
}) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const leave = busy ? undefined : onClose;
  const no = useRef<HTMLButtonElement>(null);
  const box = useOverlayFocus(leave, no);
  useBackLayer(() => leave?.());

  const confirmed = useRef(false); // `busy` shows a moment later, too late for a quick second tap
  const isPresent = useIsPresent();
  const wasPresent = useRef(isPresent);
  if (isPresent && !wasPresent.current) confirmed.current = false; // AnimatePresence re-entered before exit finished
  wasPresent.current = isPresent;
  const confirm = async () => {
    if (confirmed.current) return;
    confirmed.current = true;
    setError(null);
    try {
      const work = onConfirm();
      if (work) {
        setBusy(true);
        await work;
      }
      onClose();
    } catch (err) {
      confirmed.current = false;
      setError(plainError(err));
      setBusy(false);
    }
  };

  return (
    <Overlay onTapOutside={leave} className="items-center p-6">
      <motion.div
        ref={box}
        tabIndex={-1}
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        initial={{ scale: 0.94, y: 8 }}
        animate={{ scale: 1, y: 0 }}
        exit={{ scale: 0.94, y: 8 }}
        transition={{ type: 'spring', stiffness: 420, damping: 32 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[320px] rounded-[28px] bg-[var(--bg-card)] border border-[var(--separator)] p-5 text-center shadow-2xl space-y-4 outline-none"
      >
        <div className="space-y-1.5">
          <h3 className="font-display text-[18px] font-bold text-[var(--label-primary)]">{title}</h3>
          <p className="text-[13.5px] leading-relaxed text-[var(--label-secondary)]">{text}</p>
        </div>
        {error && <ErrorNote>{error}</ErrorNote>}
        <div className="space-y-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void confirm()}
            className={`w-full h-11 rounded-full text-[14.5px] font-semibold flex items-center justify-center gap-2 cursor-pointer ${
              danger ? 'bg-[#c62828] text-white' : 'bg-[var(--accent)] text-[var(--accent-fg)]'
            }`}
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden />}
            {confirmLabel}
          </button>
          <button
            ref={no}
            type="button"
            disabled={busy}
            onClick={onKeep}
            className="w-full h-11 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[14.5px] font-semibold cursor-pointer disabled:opacity-50"
          >
            {cancelLabel}
          </button>
        </div>
      </motion.div>
    </Overlay>
  );
};

export const ErrorNote: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p role="alert" className="text-[13px] font-medium text-[var(--danger)] bg-[#ef4444]/10 rounded-[12px] px-3 py-2">
    {children}
  </p>
);
