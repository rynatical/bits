import type { Request } from 'express';
import { RETRY_MS } from './replacedTokens.ts';

/** Made up by the app for one attempt, and the same each time it sends that again. */
export function attemptIdOf(req: Request): string | undefined {
  const id = req.body?.attemptId;
  return typeof id === 'string' && /^[\w-]{16,64}$/.test(id) ? id : undefined;
}

/** What was done for an attempt, in case its answer got lost. In memory only, and nothing that opens anything. */
export class Attempts<Done> {
  private readonly finished = new Map<string, { done: Done; until: number }>();
  private readonly running = new Map<string, Promise<unknown>>();

  get(key: string | undefined): Done | undefined {
    const attempt = key ? this.finished.get(key) : undefined;
    return attempt && attempt.until >= Date.now() ? attempt.done : undefined;
  }

  set(key: string | undefined, done: Done) {
    for (const [old, { until }] of this.finished) if (until < Date.now()) this.finished.delete(old);
    if (key) this.finished.set(key, { done, until: Date.now() + RETRY_MS });
  }

  /** The same attempt can arrive again while it is still being worked on. Then it waits for that. */
  async inTurn(key: string | undefined, work: () => Promise<void>): Promise<void> {
    if (!key) return work();
    const mine = Promise.resolve(this.running.get(key)).then(work);
    const over = mine.catch(() => {});
    this.running.set(key, over);
    try {
      await mine;
    } finally {
      if (this.running.get(key) === over) this.running.delete(key);
    }
  }
}
