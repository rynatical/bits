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
