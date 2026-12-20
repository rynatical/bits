import { useCallback, useEffect, useRef, useState } from 'react';
import { plainError } from './plainError';

/** Shorter than this, the spinner would only flicker. */
const SHORTEST_MS = 500;

export interface RefreshControl {
  phase: 'idle' | 'refreshing' | 'done' | 'failed';
  /** What to say about it, empty when there is nothing to say */
  message: string;
  refresh: () => void;
}

/**
 * Loads one page's data again. `load` has to reject when it fails, and must leave what is on
 * screen alone until it has something newer.
 */
export function useRefresh(load: () => Promise<unknown>): RefreshControl {
  const [state, setState] = useState<Pick<RefreshControl, 'phase' | 'message'>>({ phase: 'idle', message: '' });
  const latestLoad = useRef(load);
  latestLoad.current = load;
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (state.phase !== 'done' && state.phase !== 'failed') return;
    const timer = window.setTimeout(
      () => setState({ phase: 'idle', message: '' }),
      state.phase === 'failed' ? 4000 : 1200
    );
    return () => window.clearTimeout(timer);
  }, [state]);

  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setState({ phase: 'refreshing', message: 'Refreshing' });
    const waited = new Promise((resolve) => window.setTimeout(resolve, SHORTEST_MS));
    const problem = await latestLoad.current().then(
      () => null,
      (err: unknown) => plainError(err)
    );
    await waited;
    busy.current = false;
    if (!mounted.current) return;
    setState(problem ? { phase: 'failed', message: problem } : { phase: 'done', message: 'Up to date' });
  }, []);

  return { ...state, refresh };
}
