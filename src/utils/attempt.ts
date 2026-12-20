import { useRef } from 'react';
import { BitsApiError } from '../api/client';
import { newClientId } from './useSend';

/** Nobody knows whether it was done: only an answer from bits itself says so for certain. */
export const isUnclear = (err: unknown): boolean =>
  !(err instanceof BitsApiError) || err.status === 0 || err.status >= 500;

export const pause = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/** Sends the same once more by itself when no answer came back. Only for what the server does once. */
export async function sendAgainIfUnclear<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (err) {
    if (!isUnclear(err)) throw err;
    await pause(1500);
    return request();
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
