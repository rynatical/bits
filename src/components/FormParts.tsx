import React from 'react';
import { Loader2 } from 'lucide-react';

export const PrimaryButton: React.FC<{
  busy?: boolean;
  disabled?: boolean;
  danger?: boolean;
  onClick?: () => void;
  type?: 'button' | 'submit';
  children: React.ReactNode;
}> = ({ busy = false, disabled = false, danger = false, onClick, type = 'button', children }) => (
  <button
    type={type}
    disabled={disabled || busy}
    onClick={onClick}
    className={`w-full h-12 rounded-full text-[15px] font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:cursor-default ${
      disabled
        ? 'bg-[var(--bg-secondary)] text-[var(--label-secondary)]'
        : danger
          ? 'bg-[#c62828] text-white'
          : 'bg-[var(--warm-accent)] text-[var(--warm-accent-fg)]'
    }`}
  >
    {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden />}
    {children}
  </button>
);

export const TextField: React.FC<
  { label: string; hint?: string } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'className'>
> = ({ label, hint, ...input }) => (
  <label className="block space-y-1.5">
    <span className="block px-1 text-[13px] font-semibold text-[var(--label-secondary)]">{label}</span>
    <input
      {...input}
      aria-label={label}
      className="w-full h-12 px-3.5 rounded-[14px] bg-[var(--bg-secondary)] text-[16px] text-[var(--label-primary)] placeholder:text-[var(--label-tertiary)] outline-none focus:ring-2 focus:ring-[var(--warm-accent)]"
    />
    {hint && <span className="block px-1 text-[12.5px] text-[var(--label-secondary)]">{hint}</span>}
  </label>
);

/**
 * How much still fits, from shortly before the end. Text fields have no `maxLength`: it cuts what
 * somebody pastes without a word. Too much simply cannot be sent until it is shorter.
 */
export const CharactersLeft: React.FC<{ text: string; max: number; overPicture?: boolean }> = ({
  text,
  max,
  overPicture = false,
}) => {
  const left = max - text.trim().length;
  if (left > Math.max(10, Math.min(100, max * 0.15))) return null;
  const amount = Math.abs(left);
  return (
    <p
      role={left < 0 ? 'alert' : undefined}
      className={`text-[12.5px] tabular-nums ${
        overPicture
          ? `w-fit px-3 py-1 rounded-full text-white ${left < 0 ? 'bg-[#c62828] font-semibold' : 'bg-black/60'}`
          : `px-1 ${left < 0 ? 'font-semibold text-[var(--danger)]' : 'text-[var(--label-secondary)]'}`
      }`}
    >
      {`${amount} ${amount === 1 ? 'character' : 'characters'} ${left < 0 ? 'too many' : 'left'}`}
    </p>
  );
};

/** Shown in place of a list that could not be loaded. */
export const LoadFailed: React.FC<{ message: string; onRetry: () => void }> = ({ message, onRetry }) => (
  <div className="py-12 px-6 flex flex-col items-center text-center gap-4">
    <p className="text-[14px] text-[var(--label-secondary)]">{message}</p>
    <button
      type="button"
      onClick={onRetry}
      className="h-11 px-6 rounded-full bg-[var(--bg-secondary)] text-[14px] font-semibold text-[var(--label-primary)] cursor-pointer"
    >
      Try again
    </button>
  </div>
);

export const Loading: React.FC = () => (
  <div className="py-14 flex justify-center text-[var(--warm-accent)]">
    <Loader2 className="w-5 h-5 animate-spin" aria-hidden />
    <span className="sr-only">Loading</span>
  </div>
);

/** A setting that is on or off. The whole row can be tapped. */
export const SwitchRow: React.FC<{
  label: string;
  detail?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: () => void;
}> = ({ label, detail, checked, disabled = false, onChange }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    onClick={onChange}
    className="w-full min-h-14 px-4 py-2 flex items-center gap-3 text-left cursor-pointer disabled:cursor-default"
  >
    <span className="flex-1 min-w-0">
      <span className="block text-[15px] font-semibold text-[var(--label-primary)]">{label}</span>
      {detail && <span className="block text-[12.5px] text-[var(--label-secondary)]">{detail}</span>}
    </span>
    <span
      aria-hidden
      className={`shrink-0 w-[48px] h-[28px] p-[2px] rounded-full transition-colors duration-200 ${
        checked ? 'bg-[var(--warm-accent)]' : 'bg-[var(--bg-tertiary)]'
      } ${disabled ? 'opacity-50' : ''}`}
    >
      <span
        className={`block w-[24px] h-[24px] rounded-full shadow-md transition-transform duration-200 motion-reduce:transition-none ${
          checked ? 'translate-x-[20px] bg-[var(--warm-accent-fg)]' : 'bg-white'
        }`}
      />
    </span>
  </button>
);
