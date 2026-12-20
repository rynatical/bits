import { useCallback, useEffect, useState } from 'react';
import { plainError } from './plainError';
import { RefreshControl, useRefresh } from './useRefresh';

export interface LoadedList<T> {
  /** null until the first answer is there */
  items: T[] | null;
  setItems: React.Dispatch<React.SetStateAction<T[] | null>>;
  /** Why there is nothing to show. Once something is on screen, a failed refresh leaves it there. */
  error: string | null;
  retry: () => void;
  refresh: RefreshControl;
}

/** A list that loads when it opens and can be refreshed. `load` must not change between renders. */
export function useList<T>(load: () => Promise<T[]>): LoadedList<T> {
  const [items, setItems] = useState<T[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    setItems(await load());
    setError(null);
  }, [load]);
  const retry = useCallback(() => {
    setError(null);
    reload().catch((err: unknown) => setError(plainError(err)));
  }, [reload]);
  useEffect(retry, [retry]);
  return { items, setItems, error, retry, refresh: useRefresh(reload) };
}
