import { useCallback, useRef, useState } from 'react';
import { BitsApiError } from '../api/client';
import { plainError } from './plainError';

export type SendState =
  | { kind: 'idle' }
  /** progress runs from 0 to 1; null while it is unknown */
  | { kind: 'sending'; progress: number | null }
  /** final: what it belongs to is closed or gone, so another try can't help either */
  | {
      kind: 'failed';
      message: string;
      final: boolean;
      /** own: the comment that was answered is gone, so this can only be posted on its own */
      retry?: 'own';
    };

export interface SendJob {
  /** Goes along with the post, so the server keeps only one when an answer got lost and it is sent again. */
  clientId: string;
  onProgress: (fraction: number) => void;
  /** Aborted when the person does not want to wait any longer. */
  signal: AbortSignal;
  /** Does a step (an upload) once, also when the send has to be tried again. `key` names the file. */
  once: <T>(key: string, step: () => Promise<T>) => Promise<T>;
}

/**
 * Sends something somebody made. A second tap while it is on its way does nothing, a failure keeps
 * everything and explains itself, and trying again never posts twice.
 */
export function useSend() {
  const [status, setStatus] = useState<SendState>({ kind: 'idle' });
  const sending = useRef(false);
  const stopper = useRef<AbortController | null>(null);
  const attempt = useRef<{ content: string; clientId: string } | null>(null);
  const finished = useRef(new Map<string, unknown>());

  /** `content` is what is being sent. Changed words make a new post instead of repeating the old one. */
  const send = useCallback(async (content: unknown, work: (job: SendJob) => Promise<unknown>): Promise<boolean> => {
    if (sending.current) return false;
    sending.current = true;
    setStatus({ kind: 'sending', progress: null });

    const key = JSON.stringify(content) ?? '';
    const stopping = (stopper.current = new AbortController());
    if (attempt.current?.content !== key) attempt.current = { content: key, clientId: newClientId() };
    try {
      await work({
        clientId: attempt.current.clientId,
        signal: stopping.signal,
        onProgress: (progress) => {
          if (sending.current && !stopping.signal.aborted) setStatus({ kind: 'sending', progress });
        },
        once: async (name, step) => {
          if (!finished.current.has(name)) finished.current.set(name, await step());
          return finished.current.get(name) as Awaited<ReturnType<typeof step>>;
        },
      });
      attempt.current = null;
      finished.current.clear();
      setStatus({ kind: 'idle' });
      return true;
    } catch (err) {
      const final = err instanceof BitsApiError && [404, 409, 410].includes(err.status);
      setStatus({ kind: 'failed', message: plainError(err), final });
      return false;
    } finally {
      sending.current = false;
    }
  }, []);

  /** Gives up what is on its way. It can be sent again, and is still posted only once. */
  const stop = useCallback(() => stopper.current?.abort(), []);

  /** What was being sent has been thrown away. */
  const forget = useCallback(() => {
    attempt.current = null;
    finished.current.clear();
    setStatus({ kind: 'idle' });
  }, []);

  return { status, send, stop, forget };
}

export function newClientId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
}
