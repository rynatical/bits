import { useEffect, useState } from 'react';

const HANGS_AFTER_MS = 15_000;

/** Whether something that should move on has not done so for a while. `wait` gives it as long again. */
export function useHangs(isRunning: boolean, progress: number | null): { hangs: boolean; wait: () => void } {
  const [hangs, setHangs] = useState(false);
  const [waits, setWaits] = useState(0);
  useEffect(() => {
    setHangs(false);
    if (!isRunning) return;
    const timer = window.setTimeout(() => setHangs(true), HANGS_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [isRunning, progress, waits]);
  return { hangs, wait: () => setWaits((n) => n + 1) };
}
