/**
 * Sign-in tokens that a device got a new one for. The answer with the new one can get lost, so until it
 * is used for the first time the old one is not quite dead. Kept in memory only: after a restart of bits
 * a device that never heard of its new token has to sign in again.
 */

/** What an old token still opens. `retry`: sending the same password change again, and reading who is signed in. */
export type StillOpens = 'nothing' | 'retry' | 'everything';

/** How long something can be sent again when its answer got lost */
export const RETRY_MS = 15 * 60_000;
/** Until then the app, which may have sent it before it heard of the new one, is not told that it is signed out */
const ON_ITS_WAY_MS = 60_000;

const replaced = new Map<string, { next: string; at: number; opens: StillOpens }>();

export function rememberReplaced(hash: string, next: string, opens: StillOpens) {
  const old = Date.now() - RETRY_MS;
  for (const [key, r] of replaced) if (r.at < old && r.opens !== 'everything') replaced.delete(key);
  replaced.set(hash, { next, at: Date.now(), opens });
}

/** The token that this device has by now, or should have. */
export function latestOf(hash: string): string {
  while (replaced.has(hash)) hash = replaced.get(hash)!.next;
  return hash;
}

/** A token opens as much as the least of what happened since. One that was never replaced opens everything. */
export function stillOpens(hash: string): StillOpens {
  let opens: StillOpens = 'everything';
  for (let r = replaced.get(hash); r; r = replaced.get(r.next)) {
    if (r.opens === 'nothing' || (r.opens === 'retry' && r.at < Date.now() - RETRY_MS)) return 'nothing';
    if (r.opens === 'retry') opens = 'retry';
  }
  return opens;
}

/** The device has its new token, so the ones before it are of no use to it any more. */
export function newTokenArrived(hash: string) {
  for (const r of replaced.values()) if (r.opens !== 'nothing' && latestOf(r.next) === hash) r.opens = 'nothing';
}

export function mayBeOnItsWay(hash: string): boolean {
  const r = replaced.get(hash);
  return Boolean(r) && (stillOpens(hash) !== 'nothing' || r!.at >= Date.now() - ON_ITS_WAY_MS);
}
