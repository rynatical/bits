// @vitest-environment jsdom
import React, { useRef } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useKeepPlace } from '../../src/utils/useKeepPlace.ts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

interface RowSpec {
  id: string;
  height: number;
  exiting?: boolean;
}

/**
 * Harness simulating a scrollable list with real dynamic row heights, optional viewport clamping,
 * and programmatic scroll events so we can measure exact pixel drift of a row under the reader.
 */
function setupList(initialRows: RowSpec[], opts: { clientHeight?: number } = {}) {
  let rows = initialRows.map((r) => ({ ...r }));
  let keepFn: () => void = () => {};
  let listEl!: HTMLDivElement;

  const List: React.FC<{ items: RowSpec[] }> = ({ items }) => {
    const ref = useRef<HTMLDivElement>(null);
    const { remember, keep } = useKeepPlace(ref);
    keepFn = keep;
    return (
      <div ref={ref} data-testid="list" onScroll={remember}>
        {items.map((item) => (
          <div
            key={item.id}
            data-row={item.id}
            data-exiting={item.exiting ? '' : undefined}
          >
            {item.id}
          </div>
        ))}
      </div>
    );
  };

  // Dynamic offsetTop / offsetHeight driven by `rows`
  const specOf = (el: HTMLElement) => rows.find((r) => r.id === el.dataset.row);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return specOf(this)?.height ?? 0;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
    if (!this.dataset.row) return 0;
    let top = 0;
    for (const r of rows) {
      if (r.id === this.dataset.row) return top;
      top += r.height;
    }
    return top;
  });

  const view = render(<List items={rows} />);
  listEl = view.getByTestId('list') as HTMLDivElement;

  const totalHeight = () => rows.reduce((sum, r) => sum + r.height, 0);
  if (opts.clientHeight !== undefined) {
    const clientHeight = opts.clientHeight;
    let scrollPos = 0;
    Object.defineProperty(listEl, 'clientHeight', { configurable: true, get: () => clientHeight });
    Object.defineProperty(listEl, 'scrollHeight', { configurable: true, get: () => totalHeight() });
    Object.defineProperty(listEl, 'scrollTop', {
      configurable: true,
      get: () => scrollPos,
      set: (v: number) => {
        const max = Math.max(0, totalHeight() - clientHeight);
        scrollPos = Math.max(0, Math.min(max, v));
      },
    });
  }

  const rowEl = (id: string) => listEl.querySelector<HTMLElement>(`[data-row="${id}"]`)!;
  /** Visual distance of `id` from the top edge of the scroll viewport: must stay constant (0 px jump). */
  const visualTop = (id: string) => rowEl(id).offsetTop - listEl.scrollTop;

  const clampIfNeeded = () => {
    if (opts.clientHeight === undefined) return;
    const max = Math.max(0, totalHeight() - opts.clientHeight);
    if (listEl.scrollTop > max) listEl.scrollTop = max;
  };

  return {
    list: listEl,
    rowEl,
    visualTop,
    scrollToByUser(top: number) {
      listEl.scrollTop = top;
      fireEvent.scroll(listEl);
    },
    setRows(next: RowSpec[], { rerender = true } = {}) {
      rows = next.map((r) => ({ ...r }));
      clampIfNeeded();
      if (rerender) view.rerender(<List items={rows} />);
    },
    shrinkWithoutRerender(mutate: (current: RowSpec[]) => RowSpec[]) {
      rows = mutate(rows).map((r) => ({ ...r }));
      clampIfNeeded();
    },
    keep() {
      act(() => keepFn());
    },
    fireQueuedScroll() {
      fireEvent.scroll(listEl);
    },
  };
}

describe('useKeepPlace', () => {
  const ten = (height = 60): RowSpec[] => Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, height }));

  it('does not jump when a conversation above folds across animation frames with queued scroll events', () => {
    const h = setupList(ten(60));
    h.scrollToByUser(310); // r5 is at offsetTop 300 -> visual top -10, r6 at +50
    expect(h.visualTop('r5')).toBe(-10);

    // Simulate folding 3 replies (r1, r2, r3 = 180 px total) over 6 frames (10 px per row per frame),
    // where each frame's programmatic scrollTop write queues a scroll event that fires AFTER the next
    // frame has already mutated heights in the DOM (the exact browser interleaving that caused 178 px jumps).
    const heights = [60, 50, 40, 30, 20, 10, 0];
    for (let step = 1; step < heights.length; step++) {
      const nextH = heights[step];
      h.shrinkWithoutRerender((cur) =>
        cur.map((r) => (['r1', 'r2', 'r3'].includes(r.id) ? { ...r, height: nextH, exiting: true } : r))
      );
      if (step > 1) {
        // Queued scroll event from the previous step's list.scrollTop adjustment arrives right here!
        h.fireQueuedScroll();
      }
      h.keep();
      expect(h.visualTop('r5')).toBe(-10);
    }

    // Final unmount of the 3 folded rows + trailing queued scroll event
    h.fireQueuedScroll();
    h.setRows(ten(60).filter((r) => !['r1', 'r2', 'r3'].includes(r.id)));
    expect(h.visualTop('r5')).toBe(-10);
    expect(h.list.scrollTop).toBe(130);
  });

  it('does not jump when two comments above are deleted back-to-back with a queued scroll event between them', () => {
    const h = setupList(ten(60));
    h.scrollToByUser(310); // r5 at 300 -> visual top -10

    // Delete r1 -> keep() adjusts scrollTop from 310 to 250 (queues scroll event at 250)
    h.setRows(ten(60).filter((r) => r.id !== 'r1'));
    expect(h.visualTop('r5')).toBe(-10);
    expect(h.list.scrollTop).toBe(250);

    // Before the queued scroll event arrives, r2 shrinks/disappears in DOM
    h.shrinkWithoutRerender((cur) => cur.map((r) => (r.id === 'r2' ? { ...r, height: 0, exiting: true } : r)));
    h.fireQueuedScroll(); // still at scrollTop 250 (our own scroll!)
    h.keep();

    expect(h.visualTop('r5')).toBe(-10);
    expect(h.list.scrollTop).toBe(190);
  });

  it('does not jump when folding above shrinks scrollHeight and clamps scrollTop near the bottom', () => {
    // 10 rows * 60 = 600px total, viewport = 300px, maxScrollTop = 300
    const h = setupList(ten(60), { clientHeight: 300 });
    h.scrollToByUser(290); // near bottom: r4 at 240 (visual -50), r5 at 300 (visual +10)
    expect(h.visualTop('r4')).toBe(-50);
    expect(h.visualTop('r5')).toBe(10);

    // Fold 3 rows above (180px): scrollHeight becomes 420, maxScrollTop becomes 120.
    // Browser clamps scrollTop from 290 to 120 before useLayoutEffect(keep) runs!
    h.setRows(ten(60).filter((r) => !['r1', 'r2', 'r3'].includes(r.id)));
    expect(h.list.scrollTop).toBe(110);
    expect(h.visualTop('r4')).toBe(-50);
    expect(h.visualTop('r5')).toBe(10);
  });

  it('keeps the comment below steady when an exiting reply is partially visible at the top edge', () => {
    const initial = ten(60);
    const h = setupList(initial);
    // r3 is at 180..240, r4 is at 240..300 (only 10px visible), r5 is at 300..360 (visual +10)
    h.scrollToByUser(290);
    expect(h.visualTop('r5')).toBe(10);

    // Fold r1..r4 (r4 was partially visible at top edge and now exits)
    h.setRows(
      initial.map((r) => (['r1', 'r2', 'r3', 'r4'].includes(r.id) ? { ...r, height: 30, exiting: true } : r))
    );
    expect(h.visualTop('r5')).toBe(10);

    h.setRows(initial.filter((r) => !['r1', 'r2', 'r3', 'r4'].includes(r.id)));
    expect(h.visualTop('r5')).toBe(10);
  });

  it('still updates the reference point when the user genuinely scrolls after an adjustment', () => {
    const h = setupList(ten(60));
    h.scrollToByUser(310);

    // First deletion adjusts scrollTop from 310 -> 250
    const afterOne = ten(60).filter((r) => r.id !== 'r1');
    h.setRows(afterOne);
    expect(h.list.scrollTop).toBe(250);

    // Now the user genuinely scrolls further down to 370 (r7 at 360 -> visual top -10)
    h.scrollToByUser(370);
    expect(h.visualTop('r7')).toBe(-10);

    // Another deletion above r7 keeps r7 at -10
    h.setRows(afterOne.filter((r) => r.id !== 'r2'));
    expect(h.visualTop('r7')).toBe(-10);
    expect(h.list.scrollTop).toBe(310);
  });
});
