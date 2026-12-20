import { useCallback, useEffect, useRef, useState } from 'react';
import { isLookedAt, onWorthTrying } from './connection';

const SHORTEST_MS = 1000;
const LONGEST_MS = 60_000;

/**
 * How long to wait after so many failures in a row: 1, 2, 4 ... up to 60 seconds. Each is up to a quarter
 * longer by chance, so that not every phone comes back to a struggling server in the same moment.
 */
export function pauseAfter(failures: number): number {
  return Math.min(LONGEST_MS / 1.25, SHORTEST_MS * 2 ** (failures - 1)) * (1 + Math.random() / 4);
}

export interface Trying {
  /** Tries at once, unless a try is under way. Resolves when that one is over. */
  now: () => Promise<void>;
  stop: () => void;
}

interface TryingOptions {
  onFail?: (err: unknown) => void;
  /** For what is asked all the time anyway: while it fails, never more often than usual. */
  shortestMs?: number;
  /** Begins with a pause instead of at once. */
  firstAfterMs?: number;
}

/**
 * Does `work` now, and again for as long as it fails: with growing pauses, at once when that is worth it
 * (see `onWorthTrying`), never two at a time, and not while nobody looks at the app.
 */
export function keepTrying(work: () => Promise<unknown>, { onFail, shortestMs = 0, firstAfterMs = 0 }: TryingOptions = {}): Trying {
  let failures = 0;
  let timer = 0;
  let stopped = false;
  let worthTrying = false;
  let underWay: Promise<void> | null = null;

  const attempt = async () => {
    window.clearTimeout(timer);
    try {
      await work();
      stop();
    } catch (err) {
      if (stopped) return;
      onFail?.(err);
      const asked = (err as { retryAfterMs?: number } | null)?.retryAfterMs ?? 0;
      const pause = Math.max(asked, shortestMs, pauseAfter(++failures));
      // What it waited for may have come while this try was still stuck in the dead line
      tryIn(worthTrying ? 0 : pause);
    }
  };
  const tryIn = (ms: number) => {
    timer = window.setTimeout(() => isLookedAt() && void now(), ms);
  };
  const now = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    worthTrying = underWay !== null;
    underWay ??= attempt().finally(() => (underWay = null));
    return underWay;
  };
  const stopListening = onWorthTrying(() => {
    failures = 0;
    void now();
  });
  const stop = () => {
    stopped = true;
    window.clearTimeout(timer);
    stopListening();
  };

  if (firstAfterMs > 0) tryIn(firstAfterMs);
  else void now();
  return { now, stop };
}

/**
 * Keeps trying to fetch something for as long as `what` names it, and starts over when that changes.
 * null: nothing to fetch.
 */
export function useTrying(what: string | number | null, work: () => Promise<unknown>) {
  const [failed, setFailed] = useState(false);
  const trying = useRef<Trying | null>(null);
  const latestWork = useRef(work);
  latestWork.current = work;
  useEffect(() => {
    setFailed(false);
    if (what === null) return;
    const now = keepTrying(() => latestWork.current(), { onFail: () => setFailed(true) });
    trying.current = now;
    return now.stop;
  }, [what]);
  const tryNow = useCallback(() => trying.current?.now() ?? Promise.resolve(), []);
  return { failed, tryNow };
}
