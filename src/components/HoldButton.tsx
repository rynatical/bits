import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { plainError } from '../utils/plainError';
import { ErrorNote } from './ConfirmDialog';
import { PrimaryButton, TextField } from './FormParts';

const HOLD_MS = 2000;

interface HoldButtonProps {
  /** Says what holding does: "Hold to remove Ben" */
  label: string;
  /** Shown after letting go too early: "Keep holding to remove" */
  hint: string;
  /** What people type who cannot hold, such as a handle */
  word: string;
  /** The button next to that field: "Remove" */
  shortLabel: string;
  disabled?: boolean;
  /** Runs once. After a failure it takes another whole hold. */
  onConfirm: () => Promise<unknown>;
}

/** For what must never happen by accident: press and hold for two seconds while the button fills. */
export const HoldButton: React.FC<HoldButtonProps> = ({ label, hint, word, shortLabel, disabled = false, onConfirm }) => {
  const [holding, setHolding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showHint, setShowHint] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState('');
  const running = useRef(false);
  const stopHold = useRef<(() => void) | null>(null);

  const run = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setShowHint(false);
    setError(null);
    try {
      await onConfirm(); // it stays busy after this: the sheet is about to go away
    } catch (err) {
      running.current = false;
      setBusy(false);
      setError(plainError(err));
    }
  };
  const latestRun = useRef(run);
  latestRun.current = run;

  const cancel = useCallback(() => stopHold.current?.(), []);
  useEffect(() => cancel, [cancel]);

  const start = (e: React.PointerEvent) => {
    if (disabled || running.current || stopHold.current || !e.isPrimary || e.button !== 0) return;
    const finger = e.pointerId;
    const timer = window.setTimeout(() => {
      stopHold.current?.();
      void latestRun.current();
    }, HOLD_MS);
    const onOtherFinger = (other: PointerEvent) => {
      if (other.pointerId !== finger) cancel();
    };
    document.addEventListener('pointerdown', onOtherFinger, true);
    document.addEventListener('visibilitychange', cancel);
    window.addEventListener('blur', cancel);
    stopHold.current = () => {
      stopHold.current = null;
      window.clearTimeout(timer);
      document.removeEventListener('pointerdown', onOtherFinger, true);
      document.removeEventListener('visibilitychange', cancel);
      window.removeEventListener('blur', cancel);
      setHolding(false);
    };
    setError(null);
    setHolding(true);
  };

  // A touch keeps reporting to the button it began on, so leaving has to be measured
  const move = (e: React.PointerEvent) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) cancel();
  };

  const matches = typed.trim().replace(/^@/, '').toLowerCase() === word.toLowerCase();
  const filled = holding || busy;

  return (
    <div className="space-y-2">
      {error && <ErrorNote>{error}</ErrorNote>}
      <button
        type="button"
        disabled={disabled || busy}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={cancel}
        onPointerLeave={cancel}
        onPointerCancel={cancel}
        onClick={() => {
          if (!running.current) setShowHint(true); // let go too early, or pressed without touch
        }}
        onContextMenu={(e) => e.preventDefault()} // a long press opens one on Android
        style={{ touchAction: 'none', WebkitTouchCallout: 'none' }}
        className={`relative w-full h-12 rounded-full overflow-hidden select-none bg-[var(--bg-secondary)] text-[15px] font-semibold ${
          disabled ? 'text-[var(--label-secondary)]' : 'text-[var(--danger)] cursor-pointer'
        }`}
      >
        {label}
        {/* A second, white copy of the words is uncovered along with the red, so they stay readable */}
        <span
          aria-hidden
          data-testid="hold-fill"
          style={{
            clipPath: filled ? 'inset(0 0% 0 0)' : 'inset(0 100% 0 0)',
            transition: `clip-path ${holding ? HOLD_MS : 180}ms linear`,
          }}
          className="absolute inset-0 rounded-full bg-[#c62828] text-white flex items-center justify-center gap-2 pointer-events-none"
        >
          {busy && <Loader2 className="absolute left-4 w-4 h-4 animate-spin" />}
          {label}
        </span>
      </button>
      <p role="status" className="min-h-5 text-center text-[13px] text-[var(--label-secondary)]">
        {showHint && !busy ? hint : ''}
      </p>
      {typing ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (matches && !disabled) void run();
          }}
        >
          <TextField
            label={`Type ${word} to confirm`}
            autoFocus
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
          <PrimaryButton type="submit" danger busy={busy} disabled={disabled || !matches}>
            {shortLabel}
          </PrimaryButton>
        </form>
      ) : (
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => setTyping(true)}
          className="w-full h-11 text-[13.5px] font-medium text-[var(--label-secondary)] underline underline-offset-2 cursor-pointer disabled:opacity-50"
        >
          Can&apos;t hold? Type instead
        </button>
      )}
    </div>
  );
};
