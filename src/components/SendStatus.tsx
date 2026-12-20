import React from 'react';
import { RotateCw } from 'lucide-react';
import { SendState } from '../utils/useSend';

/** The same as a card of its own, readable over a photo or video. */
export const SendCard: React.FC<{ status?: SendState; onRetry: () => void }> = ({ status, onRetry }) =>
  status && status.kind !== 'idle' ? (
    <div className="rounded-[20px] bg-[var(--bg-card)] border border-[var(--separator)] px-3.5 py-3">
      <SendStatus status={status} onRetry={onRetry} />
    </div>
  ) : null;

/** Sits next to the send button: how far it is, or what went wrong and a way to try again. */
export const SendStatus: React.FC<{ status: SendState; onRetry: () => void }> = ({ status, onRetry }) => {
  if (status.kind === 'idle') return null;

  if (status.kind === 'failed') {
    return (
      <div
        role="alert"
        className="min-h-14 flex items-center justify-between gap-3 rounded-[14px] bg-[#ef4444]/10 pl-3.5 pr-1.5 py-1.5"
      >
        <p className="text-[13px] font-medium text-[var(--danger)]">{status.message}</p>
        {!status.final && (
          <button
            type="button"
            onClick={onRetry}
            className="shrink-0 h-11 px-4 rounded-full bg-[var(--bg-secondary)] text-[13px] font-semibold text-[var(--label-primary)] flex items-center gap-1.5 cursor-pointer"
          >
            {status.retry === 'own' ? (
              'Post on its own'
            ) : (
              <>
                <RotateCw className="w-3.5 h-3.5" aria-hidden />
                Try again
              </>
            )}
          </button>
        )}
      </div>
    );
  }

  const percent = status.progress === null ? null : Math.round(status.progress * 100);
  // Everything has left the phone; the server still has to answer
  const text = percent === null ? 'Sending' : percent >= 100 ? 'Almost there' : `Sending ${percent}%`;
  return (
    <div className="space-y-1.5">
      <p className="text-[12.5px] font-medium text-[var(--label-secondary)] tabular-nums">{text}</p>
      <div
        role="progressbar"
        aria-label="Sending"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        className="h-1.5 rounded-full bg-[var(--bg-tertiary)] overflow-hidden"
      >
        <div
          className={`h-full rounded-full bg-[var(--warm-accent)] transition-[width] duration-200 ${
            percent === null ? 'w-1/4 animate-pulse' : ''
          }`}
          style={percent === null ? undefined : { width: `${percent}%` }}
        />
      </div>
    </div>
  );
};
