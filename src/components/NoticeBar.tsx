import React from 'react';
import { motion } from 'framer-motion';
import { X } from 'lucide-react';

/** Something that went wrong out of sight. It stays until somebody has dealt with it. */
export const NoticeBar: React.FC<{
  text: string;
  action?: { label: string; onTap: () => void };
  onDismiss: () => void;
}> = ({ text, action, onDismiss }) => (
  <motion.div
    role="alert"
    initial={{ opacity: 0, y: -18 }}
    animate={{ opacity: 1, y: 0 }}
    exit={{ opacity: 0, y: -14 }}
    transition={{ type: 'spring', stiffness: 460, damping: 32 }}
    className="pointer-events-auto w-full max-w-[380px] flex items-center gap-1.5 rounded-[22px] bg-[var(--bg-card)] border border-[var(--separator)] shadow-[var(--shadow-float)] pl-4 pr-1.5 py-1.5"
  >
    <p className="flex-1 min-w-0 py-1.5 text-[13.5px] leading-snug font-semibold text-[var(--label-primary)]">{text}</p>
    {action && (
      <button
        type="button"
        onClick={action.onTap}
        className="shrink-0 h-11 px-4 whitespace-nowrap rounded-full bg-[var(--accent)] text-[var(--accent-fg)] text-[13.5px] font-semibold cursor-pointer"
      >
        {action.label}
      </button>
    )}
    <button
      type="button"
      onClick={onDismiss}
      aria-label="Dismiss"
      className="shrink-0 w-11 h-11 rounded-full text-[var(--label-secondary)] flex items-center justify-center cursor-pointer"
    >
      <X className="w-4 h-4" />
    </button>
  </motion.div>
);
