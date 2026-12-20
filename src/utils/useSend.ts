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

/** What is being sent: which kind, what was made, and the words that can still be changed once it is posted. */
export interface Sendable {
  /** A photo after a Talk is another post; a second photo is a new version of the first. */
  type: string;
  made?: unknown;
  words?: string;
}

/** From one version of something to the next: nothing, only the words, or what was made as well. */
export type Changed = 'nothing' | 'words' | 'more';

export interface SendJob {
  /**
   * Goes along with the post, so the server keeps only one when an answer got lost and it is sent again.
   * Changed versions are "<id>-v2", "<id>-v3" ...: of those it keeps only one as well, and says which.
   */
  clientId: string;
  /** What is different now from the version that went out under this id. */
  changedSince: (clientId: string) => Changed;
  onProgress: (fraction: number) => void;
  /** Aborted when the person does not want to wait any longer. */
  signal: AbortSignal;
  /** Does a step (an upload) once, also when the send has to be tried again. `key` names the file. */
  once: <T>(key: string, step: () => Promise<T>) => Promise<T>;
}

/** The person went back to what they were making, so there is nothing to complain about. */
export class WentBack extends Error {}

/** What all versions of one thing have in common. */
export const attemptOf = (clientId: string) => clientId.replace(/-v\d+$/, '');

interface Attempt {
  id: string;
  type: string;
  versions: { made: string; words: string }[];
}

/**
 * Sends something somebody made. A second tap while it is on its way does nothing, a failure keeps
 * everything and explains itself, and trying again never posts twice.
 */
export function useSend() {
  const [status, setStatus] = useState<SendState>({ kind: 'idle' });
  const sending = useRef(false);
  const stopper = useRef<AbortController | null>(null);
  const attempt = useRef<Attempt | null>(null);
  const finished = useRef(new Map<string, unknown>());

  const send = useCallback(async (what: Sendable, work: (job: SendJob) => Promise<unknown>): Promise<boolean> => {
    if (sending.current) return false;
    sending.current = true;
    setStatus({ kind: 'sending', progress: null });

    const { type, words = '' } = what;
    const made = JSON.stringify(what.made) ?? '';
    const stopping = (stopper.current = new AbortController());
    if (attempt.current?.type !== type) attempt.current = { id: newClientId(), type, versions: [] };
    const { id, versions } = attempt.current;
    const isThis = (v: Attempt['versions'][number]) => v.made === made && v.words === words;
    if (!versions.some(isThis)) versions.push({ made, words });
    const nameOf = (index: number) => (index === 0 ? id : `${id}-v${index + 1}`);
    try {
      await work({
        clientId: nameOf(versions.findIndex(isThis)),
        changedSince: (clientId) => {
          const then = versions.find((_, index) => nameOf(index) === clientId);
          if (then?.made !== made) return 'more';
          return then.words === words ? 'nothing' : 'words';
        },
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
      if (err instanceof WentBack) {
        setStatus({ kind: 'idle' });
        return false;
      }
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
