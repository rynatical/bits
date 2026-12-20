import React from 'react';
import { Loader2 } from 'lucide-react';
import { TryAgainButton } from './TryAgainButton';

/** Behind the last post, for as long as there are older ones that are not here yet. */
export const FeedEnd: React.FC<{ failed: boolean; onTry: () => Promise<unknown> }> = ({ failed, onTry }) => (
  <div role="status" className="h-full w-full px-8 pt-20 pb-24 flex flex-col items-center justify-center gap-3 text-center">
    {failed ? (
      <>
        <div className="space-y-1.5">
          <p className="text-[16px] font-semibold text-[var(--label-primary)]">Couldn&apos;t load older posts</p>
          <p className="text-[13.5px] leading-snug text-[var(--label-secondary)]">bits keeps trying by itself.</p>
        </div>
        <TryAgainButton onTry={onTry} className="h-11 px-6 bg-[var(--accent)] text-[var(--accent-fg)] text-[14.5px]" />
      </>
    ) : (
      <>
        <Loader2 className="w-5 h-5 animate-spin text-[var(--warm-accent)]" aria-hidden />
        <p className="text-[13.5px] text-[var(--label-secondary)]">Loading older posts</p>
      </>
    )}
  </div>
);
