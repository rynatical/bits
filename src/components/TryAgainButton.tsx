import React, { useEffect, useRef, useState } from 'react';
import { RotateCw } from 'lucide-react';
import { playSoftTap } from '../utils/sound';

/** Shorter than this, nobody could see that the tap did something. */
const SHORTEST_MS = 600;

interface TryAgainButtonProps {
  /** Resolves when the try is over, whether it worked or not. */
  onTry: () => Promise<unknown>;
  className: string;
}

/** Turns while it tries: without a connection the answer is the same as before, and the tap would look lost. */
export const TryAgainButton: React.FC<TryAgainButtonProps> = ({ onTry, className }) => {
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);

  const handleTap = async (e: React.MouseEvent) => {
    e.stopPropagation(); // what lies behind it plays, opens or closes at a tap
    if (busy) return;
    playSoftTap();
    setBusy(true);
    await Promise.allSettled([onTry(), new Promise((done) => window.setTimeout(done, SHORTEST_MS))]);
    if (mounted.current) setBusy(false);
  };

  return (
    <button
      type="button"
      aria-busy={busy}
      onClick={(e) => void handleTap(e)}
      className={`rounded-full font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer ${className}`}
    >
      <RotateCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} aria-hidden />
      Try again
    </button>
  );
};
