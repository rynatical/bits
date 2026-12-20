// @vitest-environment jsdom
import React, { useRef } from 'react';
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PullToRefresh, RefreshTitle } from '../../src/components/PullToRefresh.tsx';
import { useRefresh } from '../../src/utils/useRefresh.ts';

const Page: React.FC<{ load: () => Promise<unknown>; children?: React.ReactNode }> = ({ load, children }) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const refresh = useRefresh(load);
  return (
    <div>
      <div data-testid="handle" />
      <RefreshTitle refresh={refresh}>Circle</RefreshTitle>
      <PullToRefresh refresh={refresh} scrollRef={scrollRef} />
      <div ref={scrollRef} data-testid="list" style={{ overflowY: 'auto' }}>
        <p>First row</p>
        {children}
      </div>
    </div>
  );
};

type Point = [x: number, y: number];

/** Moves a finger over `el` and returns, for every step, whether the browser was kept from scrolling. */
function drag(el: Element, points: Point[], { release = true, fingers = 1 } = {}): boolean[] {
  const touches = ([clientX, clientY]: Point) => Array.from({ length: fingers }, () => ({ clientX, clientY }));
  fireEvent.touchStart(el, { touches: touches(points[0]) });
  const stopped = points.slice(1).map((p) => {
    const move = createEvent.touchMove(el, { touches: touches(p), cancelable: true });
    fireEvent(el, move);
    return move.defaultPrevented;
  });
  if (release) fireEvent.touchEnd(el, { touches: [] });
  return stopped;
}
const FAR: Point[] = [[100, 100], [101, 110], [102, 180], [102, 280]];

describe('Pull to refresh', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const row = () => screen.getByText('First row');
  const status = () => screen.getByRole('status').textContent;

  it('follows the finger, says when it is far enough, and refreshes on letting go', async () => {
    const load = vi.fn(async () => {});
    render(<Page load={load} />);

    const stopped = drag(row(), FAR.slice(0, 3), { release: false });
    expect(stopped).toEqual([true, true]);
    expect(screen.getByText('Pull to refresh')).toBeInTheDocument();
    fireEvent.touchMove(row(), { touches: [{ clientX: 102, clientY: 280 }] });
    expect(screen.getByText('Let go to refresh')).toBeInTheDocument();
    expect(load).not.toHaveBeenCalled();

    fireEvent.touchEnd(row(), { touches: [] });
    expect(load).toHaveBeenCalledTimes(1);
    expect(status()).toBe('Refreshing');
    expect(row()).toBeInTheDocument(); // what was there stays

    // The answer was there at once, but a flash of half a second would look like an error
    await later(300);
    expect(status()).toBe('Refreshing');
    await later(400);
    expect(status()).toBe('Up to date');
    await later(3000);
    expect(status()).toBe('');
  });

  it('spins until the new data is really there', async () => {
    let finish!: () => void;
    const load = vi.fn(() => new Promise<void>((r) => (finish = r)));
    render(<Page load={load} />);
    drag(row(), FAR);
    await later(5000);
    expect(status()).toBe('Refreshing');
    drag(row(), FAR); // not twice at the same time
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(status()).toBe('Up to date');
  });

  it('says so when there is no connection, keeps the page, and can be tried again', async () => {
    const load = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(undefined);
    render(<Page load={load} />);
    drag(row(), FAR);
    await later(600);
    expect(status()).toBe('No connection. Check your internet and try again.');
    expect(row()).toBeInTheDocument();
    drag(row(), FAR);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('does not point at the internet when bits itself is the problem', async () => {
    const { container } = render(<Page load={vi.fn().mockRejectedValue(new Error('500'))} />);
    drag(row(), FAR);
    await later(600);
    expect(status()).toBe('Something went wrong. Please try again.');
    expect(container.querySelector('svg')).toHaveClass('lucide-circle-alert');
  });

  it('does nothing for a short pull, or one that is taken back', () => {
    const load = vi.fn(async () => {});
    render(<Page load={load} />);
    drag(row(), [[100, 100], [100, 120], [100, 150]]);
    drag(row(), [...FAR, [102, 150], [102, 110]]);
    expect(load).not.toHaveBeenCalled();
  });

  it('leaves scrolling, sideways swipes and two fingers to the browser', () => {
    const load = vi.fn(async () => {});
    render(<Page load={load} />);
    const list = screen.getByTestId('list');
    const down: Point[] = [[100, 100], [100, 200], [100, 300]];

    list.scrollTop = 40;
    expect(drag(row(), down)).toEqual([false, false]);
    list.scrollTop = 0;
    expect(drag(row(), [[100, 300], [100, 280], [100, 100]])).toEqual([false, false]); // up
    expect(drag(row(), [[100, 100], [130, 104], [200, 320]])).toEqual([false, false]); // sideways first
    expect(drag(row(), down, { fingers: 2 })).toEqual([false, false]);
    expect(load).not.toHaveBeenCalled();
  });

  it('starts only in the list, never on the handle of a sheet', () => {
    const load = vi.fn(async () => {});
    render(<Page load={load} />);
    expect(drag(screen.getByTestId('handle'), FAR)).toEqual([false, false, false]);
    expect(load).not.toHaveBeenCalled();
  });

  it('keeps out of the way of things that are dragged themselves', () => {
    const load = vi.fn(async () => {});
    render(
      <Page load={load}>
        <div role="slider" aria-valuenow={1} data-testid="scrub" />
        <input type="range" data-testid="range" />
        <textarea data-testid="words" />
        <div data-testid="timeline" style={{ touchAction: 'none' }}>
          <span data-testid="clip" />
        </div>
        <div data-testid="inner" style={{ overflowY: 'auto' }} />
        <div role="dialog" data-testid="dialog" />
      </Page>
    );
    const inner = screen.getByTestId('inner');
    Object.defineProperty(inner, 'scrollHeight', { value: 900 });
    Object.defineProperty(inner, 'clientHeight', { value: 100 });
    inner.scrollTop = 30;
    for (const id of ['scrub', 'range', 'words', 'clip', 'inner', 'dialog']) {
      expect([id, ...drag(screen.getByTestId(id), FAR)]).toEqual([id, false, false, false]);
    }
    expect(load).not.toHaveBeenCalled();
  });

  it('listens before the finger lands, as iPhones need, but only while the list is at its top', () => {
    const add = vi.spyOn(HTMLElement.prototype, 'addEventListener');
    const remove = vi.spyOn(HTMLElement.prototype, 'removeEventListener');
    render(<Page load={async () => {}} />);
    const list = screen.getByTestId('list');
    const moves = (spy: typeof add | typeof remove) =>
      spy.mock.calls.filter(([type], i) => type === 'touchmove' && spy.mock.contexts[i] === list);
    expect(moves(add).map((call) => call[2])).toEqual([{ passive: false }]);

    remove.mockClear();
    list.scrollTop = 300;
    fireEvent.scroll(list);
    expect(moves(remove)).toHaveLength(1);
    list.scrollTop = 0;
    fireEvent.scroll(list);
    expect(moves(add)).toHaveLength(2);
    add.mockRestore();
    remove.mockRestore();
  });

  it("turns off the browser's own pull to refresh on that list", () => {
    render(<Page load={async () => {}} />);
    expect(screen.getByTestId('list').style.overscrollBehaviorY).toBe('contain');
  });

  it('offers the page title as another way, for screen readers, keyboard and mouse', async () => {
    const load = vi.fn(async () => {});
    render(<Page load={load} />);
    const title = screen.getByRole('button', { name: 'Circle, refresh' });
    expect(screen.getByRole('heading')).toContainElement(title);
    fireEvent.click(title);
    fireEvent.click(title);
    expect(load).toHaveBeenCalledTimes(1);
    expect(status()).toBe('Refreshing');
    await later(600);
    expect(status()).toBe('Up to date');
  });

  it('does not complain when the page is left while it refreshes', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { unmount } = render(<Page load={async () => {}} />);
    drag(row(), FAR);
    unmount();
    await later(1000);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
