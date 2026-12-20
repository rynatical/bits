import { RefObject, useCallback, useLayoutEffect, useRef } from 'react';

interface ReadingPlace {
  /** The scroll position when these anchors were recorded. */
  scrollTop: number;
  /** Visible (and following) non-exiting rows and their offsetTop at that moment. */
  anchors: Array<{ row: HTMLElement; top: number }>;
}

/**
 * Keeps what somebody is reading where it is while rows above it come and go. iPhones do not do
 * this by themselves. Rows carry `data-row`, and the list is their positioned parent.
 */
export function useKeepPlace(listRef: RefObject<HTMLElement | null>) {
  const reading = useRef<ReadingPlace | null>(null);

  const record = useCallback(() => {
    const list = listRef.current;
    if (!list) {
      reading.current = null;
      return;
    }
    const scrollTop = list.scrollTop;
    const rows = [...list.querySelectorAll<HTMLElement>('[data-row]')].filter(
      (el) => !el.hasAttribute('data-exiting')
    );
    const first = rows.findIndex((el) => el.offsetTop + el.offsetHeight > scrollTop);
    reading.current = {
      scrollTop,
      anchors: first === -1 ? [] : rows.slice(first).map((row) => ({ row, top: row.offsetTop })),
    };
  }, [listRef]);

  const remember = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    // Our own scrollTop adjustment in keep() queues an async scroll event that can arrive after
    // another frame has already moved rows in the DOM. Ignore it so it never resets our anchor.
    if (reading.current && Math.abs(list.scrollTop - reading.current.scrollTop) < 0.5) return;
    record();
  }, [listRef, record]);

  const keep = useCallback(() => {
    const list = listRef.current;
    const was = reading.current;
    const anchor = was?.anchors.find((a) => a.row.isConnected && !a.row.hasAttribute('data-exiting'));
    if (list && was && was.scrollTop > 0 && anchor) {
      const moved = anchor.row.offsetTop - anchor.top;
      if (moved !== 0) {
        // If shrinking content above already caused the browser to clamp scrollTop to the new
        // bottom, compute from the pre-clamp scrollTop instead of double-subtracting.
        const clamped =
          list.scrollTop < was.scrollTop &&
          moved < 0 &&
          list.scrollHeight > 0 &&
          list.clientHeight > 0 &&
          list.scrollTop >= list.scrollHeight - list.clientHeight - 1;
        const next = Math.max(0, (clamped ? was.scrollTop : list.scrollTop) + moved);
        if (next !== list.scrollTop) list.scrollTop = next;
      }
    }
    record();
  }, [listRef, record]);

  useLayoutEffect(keep); // after every change, before it is on screen
  return { remember, keep };
}
