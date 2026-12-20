import React from 'react';
import { motion } from 'framer-motion';

interface PanelButton {
  label: string;
  onClick: () => void;
  primary?: boolean;
}

/** Covers the studio's controls while a video is being made, or to ask something. */
export const StudioPanel: React.FC<{
  title: string;
  detail?: string;
  /** 0 to 1; shows a bar. */
  progress?: number;
  buttons: PanelButton[];
}> = ({ title, detail, progress, buttons }) => (
  <motion.div
    initial={{ opacity: 0 }}
    animate={{ opacity: 1 }}
    exit={{ opacity: 0 }}
    role="dialog"
    aria-label={title}
    className="absolute inset-0 z-30 flex items-end bg-black/45"
  >
    <motion.div
      initial={{ y: 40 }}
      animate={{ y: 0 }}
      exit={{ y: 40 }}
      transition={{ type: 'spring', stiffness: 420, damping: 36 }}
      className="w-full rounded-t-[28px] bg-[#1b1b1a] border-t border-white/12 px-5 pt-5 pb-5 safe-bottom space-y-4"
    >
      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="text-[16px] font-semibold text-white">{title}</h3>
          {progress !== undefined && (
            <span className="text-[13px] text-white/65 tabular-nums">{Math.floor(progress * 100)}%</span>
          )}
        </div>
        {detail && <p className="text-[13px] leading-snug text-white/65">{detail}</p>}
      </div>
      {progress !== undefined && (
        <div
          role="progressbar"
          aria-valuenow={Math.floor(progress * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
          className="h-1.5 rounded-full bg-white/12 overflow-hidden"
        >
          <div
            className="h-full rounded-full bg-[var(--warm-accent-dark)] transition-[width] duration-200 ease-linear"
            style={{ width: `${progress * 100}%` }}
          />
        </div>
      )}
      {buttons.length > 0 && (
        <div className="flex gap-2">
          {buttons.map(({ label, onClick, primary }) => (
            <motion.button
              key={label}
              type="button"
              whileTap={{ scale: 0.96 }}
              onClick={onClick}
              className={`flex-1 h-11 rounded-full text-[14px] font-semibold cursor-pointer ${
                primary ? 'bg-white text-[#141413]' : 'bg-white/14 text-white'
              }`}
            >
              {label}
            </motion.button>
          ))}
        </div>
      )}
    </motion.div>
  </motion.div>
);
