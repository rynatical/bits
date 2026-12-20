import { RefObject, useCallback, useLayoutEffect, useRef } from 'react';

/**
 * Keeps what somebody is reading where it is while rows above it come and go. iPhones do not do
 * this by themselves. Rows carry `data-row`, and the list is their positioned parent.
 */
export function useKeepPlace(listRef: RefObject<HTMLElement | null>) {
  /** The first row on screen, and where it was in the list */
  const reading = useRef<{ row: HTMLElement; top: number } | null>(null);

  const remember = useCallback(() => {
    const list = listRef.current;
    const rows = list ? [...list.querySelectorAll<HTMLElement>('[data-row]')] : [];
    const row = rows.find((el) => el.offsetTop + el.offsetHeight > list!.scrollTop);
    reading.current = row ? { row, top: row.offsetTop } : null;
  }, [listRef]);

  const keep = useCallback(() => {
    const list = listRef.current;
    const was = reading.current;
    if (list && was?.row.isConnected && list.scrollTop > 0) {
      const moved = was.row.offsetTop - was.top;
      if (moved !== 0) list.scrollTop += moved;
    }
    remember();
  }, [listRef, remember]);

  useLayoutEffect(keep); // after every change, before it is on screen
  return { remember, keep };
}
