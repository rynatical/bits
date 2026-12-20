// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BitsApiError } from '../../src/api/client.ts';
import { heardFromServer, noAnswer } from '../../src/utils/connection.ts';
import { keepTrying, pauseAfter } from '../../src/utils/tryAgain.ts';

let hidden = false;
const after = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const connectionReturns = () => window.dispatchEvent(new Event('online'));
const look = (away: boolean) => {
  hidden = away;
  document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => {
  vi.useFakeTimers();
  hidden = false;
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (hidden ? 'hidden' : 'visible'));
});
afterEach(() => {
  heardFromServer();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the pause before another try', () => {
  it('grows from one second to one minute, with a little chance in it', () => {
    const pauses = (chance: number) => {
      vi.spyOn(Math, 'random').mockReturnValue(chance);
      return [1, 2, 3, 4, 5, 6, 7, 50].map(pauseAfter);
    };
    const [shortest, longest] = [pauses(0), pauses(0.9999)];
    expect(shortest[0]).toBe(1000);
    for (let i = 1; i < 6; i++) expect(shortest[i]).toBeGreaterThan(longest[i - 1]);
    expect(Math.max(...longest)).toBeLessThanOrEqual(60_000);
    expect(shortest.at(-1)).toBeGreaterThan(30_000);
    expect(longest[3]).toBeGreaterThan(shortest[3]);
  });
});

describe('trying until it works', () => {
  const failing = () => vi.fn(async () => Promise.reject(new BitsApiError('no', 500)));

  it('asks less and less often while it keeps failing', async () => {
    const work = failing();
    const trying = keepTrying(work);
    await after(60_000);
    expect(work.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(work.mock.calls.length).toBeLessThanOrEqual(7);
    await after(60_000 * 9);
    expect(work.mock.calls.length).toBeLessThanOrEqual(7 + 12);
    trying.stop();
  });

  it('stops once it worked, and says every time why it did not', async () => {
    const work = vi.fn(async () => {
      if (work.mock.calls.length < 3) throw new BitsApiError(`no ${work.mock.calls.length}`, 502);
    });
    const onFail = vi.fn();
    keepTrying(work, { onFail });
    await after(10 * 60_000);
    connectionReturns();
    await after(1000);
    expect(work).toHaveBeenCalledTimes(3);
    expect(onFail.mock.calls.map(([err]) => err.message)).toEqual(['no 1', 'no 2']);
  });

  it('tries at once when the connection returns, and starts with short pauses again', async () => {
    const work = failing();
    const trying = keepTrying(work);
    await after(5 * 60_000);
    const before = work.mock.calls.length;
    connectionReturns();
    await after(0);
    expect(work).toHaveBeenCalledTimes(before + 1);
    await after(1300);
    expect(work).toHaveBeenCalledTimes(before + 2);
    trying.stop();
  });

  it('tries at once when asked, but a person tapping does not make the pauses short again', async () => {
    const work = failing();
    const trying = keepTrying(work);
    await after(5 * 60_000);
    const before = work.mock.calls.length;
    void trying.now();
    await after(0);
    expect(work).toHaveBeenCalledTimes(before + 1);
    await after(20_000);
    expect(work).toHaveBeenCalledTimes(before + 1);
    trying.stop();
  });

  it('never does two at a time, whatever happens meanwhile', async () => {
    let running = 0;
    let most = 0;
    const work = vi.fn(async () => {
      most = Math.max(most, ++running);
      await new Promise((done) => setTimeout(done, 3000));
      running--;
      throw new Error('slow and no use');
    });
    const trying = keepTrying(work);
    for (let i = 0; i < 20; i++) {
      connectionReturns();
      void trying.now();
      await after(700);
    }
    expect(most).toBe(1);
    trying.stop();
  });

  it('does nothing more after it was told to stop, also when an answer is still on its way', async () => {
    const onFail = vi.fn();
    const work = vi.fn(async () => {
      await new Promise((done) => setTimeout(done, 3000));
      throw new Error('late');
    });
    const trying = keepTrying(work, { onFail });
    await after(1000);
    trying.stop();
    await after(60_000);
    connectionReturns();
    void trying.now();
    await after(60_000);
    expect(work).toHaveBeenCalledOnce();
    expect(onFail).not.toHaveBeenCalled();
  });

  it('tries again at once when the connection returned while a try was still stuck', async () => {
    const work = vi.fn(async () => {
      await new Promise((done) => setTimeout(done, 5000));
      throw new Error('stuck');
    });
    const trying = keepTrying(work);
    await after(3000);
    connectionReturns();
    expect(work).toHaveBeenCalledOnce();
    await after(2100);
    expect(work).toHaveBeenCalledTimes(2);
    await after(5500); // once, not again and again
    expect(work).toHaveBeenCalledTimes(2);
    trying.stop();
  });

  it('can begin with a pause, which a tap ends', async () => {
    const work = failing();
    const trying = keepTrying(work, { firstAfterMs: 10_000 });
    await after(9000);
    expect(work).not.toHaveBeenCalled();
    void trying.now();
    expect(work).toHaveBeenCalledOnce();
    trying.stop();
  });

  it('never asks more often than usual for what is asked all the time', async () => {
    const work = failing();
    const trying = keepTrying(work, { shortestMs: 5000 });
    await after(14_000);
    expect(work).toHaveBeenCalledTimes(3);
    trying.stop();
  });

  it('waits at least as long as a busy server asks for', async () => {
    const work = vi.fn(async () => Promise.reject(new BitsApiError('busy', 429, undefined, undefined, 30_000)));
    const trying = keepTrying(work);
    await after(29_000);
    expect(work).toHaveBeenCalledOnce();
    await after(2000);
    expect(work).toHaveBeenCalledTimes(2);
    trying.stop();
  });

  it('rests while nobody looks, and goes on at once when somebody does', async () => {
    const work = failing();
    const trying = keepTrying(work);
    await after(0);
    look(true);
    await after(10 * 60_000);
    expect(work).toHaveBeenCalledOnce();
    look(false);
    await after(0);
    expect(work).toHaveBeenCalledTimes(2);
    trying.stop();
  });
});

describe('a server that answers again', () => {
  it('is worth another try at once, after a longer silence', async () => {
    const work = vi.fn(async () => Promise.reject(new Error('no')));
    const trying = keepTrying(work);
    noAnswer();
    await after(5 * 60_000);
    noAnswer();
    const before = work.mock.calls.length;
    heardFromServer();
    await after(0);
    expect(work).toHaveBeenCalledTimes(before + 1);
    trying.stop();
  });

  it('is not when only every second answer gets lost: a struggling server must not be asked more', async () => {
    const work = vi.fn(async () => Promise.reject(new Error('no')));
    const trying = keepTrying(work);
    await after(5 * 60_000);
    const before = work.mock.calls.length;
    for (let i = 0; i < 6; i++) {
      noAnswer();
      await after(4000);
      heardFromServer();
    }
    await after(0);
    expect(work.mock.calls.length - before).toBeLessThanOrEqual(1);
    trying.stop();
  });
});
