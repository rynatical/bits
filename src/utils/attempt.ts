import { useEffect, useRef, useState } from 'react';
import { BitsApiError } from '../api/client';
import { plainError } from './plainError';
import { newClientId } from './useSend';

/** Nobody knows whether it was done: only an answer from bits itself says so for certain. */
export const isUnclear = (err: unknown): boolean =>
  !(err instanceof BitsApiError) || err.status === 0 || err.status >= 500;

export const pause = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

const ANSWER_WITHIN_MS = 20_000;

/** On a bad line a phone can wait for minutes for an answer that was lost long ago. */
export async function inTime<T>(request: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  let timer = 0;
  const tooLate = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => {
      stop.abort();
      reject(new TypeError('No answer'));
    }, ANSWER_WITHIN_MS);
  });
  try {
    return await Promise.race([request(stop.signal), tooLate]);
  } finally {
    window.clearTimeout(timer);
  }
}

/** Sends the same once more by itself when no answer came back. Only for what the server does once. */
export async function sendAgainIfUnclear<T>(request: (signal: AbortSignal) => Promise<T>): Promise<T> {
  try {
    return await inTime(request);
  } catch (err) {
    if (!isUnclear(err)) throw err;
    await pause(1500);
    return inTime(request);
  }
}

/**
 * An id for one attempt: the same whenever the same is sent again, so the server can tell a repeat from
 * something new, and another one as soon as anything in it was changed.
 */
export function useAttemptId(): (...what: unknown[]) => string {
  const last = useRef<{ what: string; id: string } | null>(null);
  return (...what) => {
    const key = JSON.stringify(what);
    if (last.current?.what !== key) last.current = { what: key, id: newClientId() };
    return last.current.id;
  };
}

/**
 * Runs one request at a time and says in plain words why it failed. The request can hand back something
 * that is still to be said although it was done.
 */
export function useRequest(words: (err: unknown) => string = plainError) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** No answer came back, so it may be done or not */
  const [unsure, setUnsure] = useState(false);
  const running = useRef(false);
  const pending = useRef<{ request: () => Promise<string | void>; quietly: boolean } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      pending.current = null;
    };
  }, []);
  const run = async (request: () => Promise<string | void>, { quietly = false } = {}) => {
    if (!quietly) {
      setBusy(true);
      setError(null);
    }
    if (running.current) {
      // If a quiet attempt on a dead line is in flight when online/Try again arrives, try once more if it fails.
      pending.current = { request, quietly };
      return;
    }
    running.current = true;
    let failedUnclear = false;
    try {
      const toSay = await request();
      pending.current = null;
      if (!alive.current) return;
      setUnsure(false);
      setError(toSay || null);
    } catch (err) {
      failedUnclear = isUnclear(err);
      if (!alive.current) return;
      const isForLater = err instanceof BitsApiError && err.status === 429;
      setUnsure((was) => failedUnclear || (was && isForLater));
      setError(words(err));
    } finally {
      running.current = false;
      const next = failedUnclear && alive.current ? pending.current : null;
      pending.current = null;
      if (next) {
        void run(next.request, { quietly: next.quietly });
      } else if (alive.current) {
        setBusy(false);
      }
    }
  };
  const reset = () => {
    pending.current = null;
    setError(null);
    setUnsure(false);
  };
  return { busy, error, unsure, run, reset };
}

/** Finds out by itself what nobody knows: at once when the connection is back, and now and then before that. */
export function useFindOut(unsure: boolean, sendAgain: () => void) {
  const latest = useRef(sendAgain);
  latest.current = sendAgain;
  useEffect(() => {
    if (!unsure) return;
    let timer = 0;
    const ask = () => latest.current();
    const askIn = (ms: number) => {
      timer = window.setTimeout(() => {
        ask();
        askIn(Math.min(ms * 1.5, 15_000));
      }, ms);
    };
    askIn(4000);
    window.addEventListener('online', ask);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', ask);
    };
  }, [unsure]);
}
