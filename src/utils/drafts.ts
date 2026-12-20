import { SetStateAction, useCallback, useRef, useState } from 'react';

/** Unsent words, kept in memory until they are sent, dropped on purpose, or the app is closed. */
const drafts = new Map<string, unknown>();

export const clearDrafts = () => drafts.clear();

/** State that is still there when the same screen opens again. Without a key it is ordinary state. */
export function useDraft<T>(key: string | undefined, empty: T): [T, (next: SetStateAction<T>) => void] {
  const [value, setValue] = useState<T>(() =>
    key !== undefined && drafts.has(key) ? (drafts.get(key) as T) : empty
  );
  const latest = useRef(value);
  const emptyRef = useRef(empty);

  // Written at once, not in an effect: a comment can finish sending after its sheet was closed
  const update = useCallback(
    (next: SetStateAction<T>) => {
      latest.current = next instanceof Function ? next(latest.current) : next;
      if (key !== undefined) {
        if (latest.current === emptyRef.current) drafts.delete(key);
        else drafts.set(key, latest.current);
      }
      setValue(latest.current);
    },
    [key]
  );
  return [value, update];
}
