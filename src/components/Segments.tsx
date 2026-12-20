import React from 'react';
import { motion } from 'framer-motion';
import { playSoftTap } from '../utils/sound';

interface SegmentsProps<T extends string> {
  options: { id: T; label: string }[];
  value: T;
  onChoose: (id: T) => void;
  disabled?: boolean;
  /** Drawn over the camera or a picture, which is dark in every appearance. */
  overPicture?: boolean;
}

/** A row of tabs with a sliding pill under the chosen one. */
export function Segments<T extends string>({ options, value, onChoose, disabled, overPicture = false }: SegmentsProps<T>) {
  const look = overPicture
    ? { row: 'rounded-full bg-black/45 backdrop-blur-md', tab: 'h-9 px-2 min-[360px]:px-3.5', pill: 'rounded-full bg-white', on: 'text-[#141413]', off: 'text-white' }
    : {
        row: 'rounded-[14px] bg-[var(--bg-secondary)]',
        tab: 'h-8',
        pill: 'rounded-[10px] bg-[var(--bg-card)] shadow-2xs',
        on: 'text-[var(--label-primary)]',
        off: 'text-[var(--label-secondary)]',
      };
  return (
    <div className={`relative grid auto-cols-fr grid-flow-col p-1 ${look.row}`}>
      {options.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          disabled={disabled}
          aria-pressed={value === id}
          onClick={() => {
            playSoftTap();
            onChoose(id);
          }}
          className={`relative z-10 text-[13px] font-semibold transition-colors cursor-pointer after:absolute after:-inset-y-1.5 after:inset-x-0 ${
            look.tab
          } ${value === id ? look.on : look.off}`}
        >
          {value === id && (
            <motion.span
              layoutId={`segment-pill-${options.map((o) => o.id).join('-')}${overPicture ? '-picture' : ''}`}
              transition={{ type: 'spring', stiffness: 480, damping: 34 }}
              className={`absolute inset-0 -z-10 ${look.pill}`}
            />
          )}
          {label}
        </button>
      ))}
    </div>
  );
}
