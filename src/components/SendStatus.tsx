import React from 'react';
import { RotateCw } from 'lucide-react';
import { SendState } from '../utils/useSend';
import { SaveButton } from './SaveButton';

interface SendStatusProps {
  status: SendState;
  onRetry: () => void;
  /** What can at least be kept when no other try can help */
  made?: { url: string; kind: 'photo' | 'video'; onShowToast: (message: string) => void };
}

/** The same as a card of its own, readable over a photo or video. */
export const SendCard: React.FC<Omit<SendStatusProps, 'status'> & { status?: SendState }> = ({ status, ...rest }) =>
  status && status.kind !== 'idle' ? (
    <div className="rounded-[20px] bg-[var(--bg-card)] border border-[var(--separator)] px-3.5 py-3">
      <SendStatus status={status} {...rest} />
    </div>
  ) : null;

const WAY_OUT =
  'shrink-0 h-11 px-4 rounded-full bg-[var(--bg-secondary)] text-[13px] font-semibold text-[var(--label-primary)] flex items-center gap-1.5 cursor-pointer';

/** Sits next to the send button: how far it is, or what went wrong and a way to try again. */
export const SendStatus: React.FC<SendStatusProps> = ({ status, onRetry, made }) => {
  if (status.kind === 'idle') return null;

  if (status.kind === 'failed') {
    return (
      <div
        role="alert"
        className="min-h-14 flex items-center justify-between gap-3 rounded-[14px] bg-[#ef4444]/10 pl-3.5 pr-1.5 py-1.5"
      >
        <p className="text-[13px] font-medium text-[var(--danger)]">{status.message}</p>
        {status.final && made && (
          <SaveButton {...made} iconClass="w-3.5 h-3.5" className={WAY_OUT}>
            Save your {made.kind}
          </SaveButton>
        )}
        {!status.final && (
          <button type="button" onClick={onRetry} className={WAY_OUT}>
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
