import React from 'react';
import { motion } from 'framer-motion';

/**
 * What the app draws over a full-screen camera or the picture just taken. The camera's own layout leaves room for it:
 * a 44 px row at the top (its "Flip camera" button sits at the right end) and the line above the shutter.
 */
export const CaptureTop: React.FC<{
  leaveLabel: string;
  /** A word, or an icon in a round button. */
  leave: string | React.ReactElement;
  onLeave: () => void;
  disabled?: boolean;
  /** In the middle of the row. */
  children?: React.ReactNode;
  /** Under the row. */
  below?: React.ReactNode;
  /** Skip the default dark pill box around `below` when the child draws its own card. */
  plainBelow?: boolean;
}> = ({ leaveLabel, leave, onLeave, disabled, children, below, plainBelow }) => (
  <div className="pointer-events-none absolute inset-x-0 top-0 z-20 safe-top">
    <div className="h-11 px-2 grid grid-cols-[1fr_auto_minmax(44px,1fr)] items-center gap-2 [&>*]:pointer-events-auto">
      <button
        type="button"
        disabled={disabled}
        onClick={onLeave}
        aria-label={leaveLabel}
        className={`justify-self-start h-11 rounded-full bg-black/45 backdrop-blur-md text-white text-[13.5px] font-semibold flex items-center justify-center cursor-pointer disabled:opacity-50 ${
          typeof leave === 'string' ? 'px-3.5' : 'w-11'
        }`}
      >
        {leave}
      </button>
      {children}
    </div>
    {below && (
      <div className={plainBelow ? 'mt-2.5 mx-3' : 'mt-2.5 mx-4 px-3.5 py-2.5 rounded-[18px] bg-black/45 backdrop-blur-md'}>
        {below}
      </div>
    )}
  </div>
);

/** One small line just above the shutter. */
export const CaptureNote: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="pointer-events-none absolute inset-x-0 bottom-[calc(env(safe-area-inset-bottom,0px)+106px)] z-10 px-8 text-center text-[12px] leading-snug text-white/85 [text-shadow:0_1px_3px_rgb(0_0_0/0.7)]">
    {children}
  </p>
);

export const overPictureButton =
  'h-12 px-4 rounded-full bg-black/45 backdrop-blur-md border border-white/18 text-white text-[13.5px] font-semibold flex items-center justify-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50';

export const PostButton: React.FC<{
  busy: boolean;
  disabled?: boolean;
  label: string;
  busyLabel: string;
  onClick: () => void;
}> = ({
  busy,
  disabled = false,
  label,
  busyLabel,
  onClick,
}) => (
  <motion.button
    type="button"
    disabled={busy || disabled}
    whileTap={{ scale: 0.96 }}
    onClick={onClick}
    className={`flex-1 h-12 rounded-full bg-[var(--warm-accent-dark)] text-[var(--warm-accent-dark-fg)] text-[15px] font-bold cursor-pointer ${
      disabled ? 'opacity-50' : 'disabled:opacity-80'
    }`}
  >
    {busy ? busyLabel : label}
  </motion.button>
);
