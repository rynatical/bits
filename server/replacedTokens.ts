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

/** `arrived`: the new one was used, so the device has it, and whoever still comes with the old one is somebody else. */
const replaced = new Map<string, { next: string; at: number; opens: StillOpens; arrived: boolean }>();

/** `keptMs` is how long the sign-in can last that the device may never have heard of */
export function rememberReplaced(hash: string, next: string, opens: StillOpens, keptMs: number) {
  const now = Date.now();
  for (const [key, r] of replaced) if (r.at < now - (r.arrived ? RETRY_MS : keptMs)) replaced.delete(key);
  replaced.set(hash, { next, at: now, opens, arrived: false });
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

/**
 * The device has its new token, so the ones before it are of no use to it any more. Returns since when
 * somebody with a copy of the one before could still do everything with it.
 */
export function newTokenArrived(hash: string): number | undefined {
  let since: number | undefined;
  for (const r of replaced.values()) {
    if (r.arrived || latestOf(r.next) !== hash) continue;
    // Across chained rotations (H1 -> H2 -> H3), keep the earliest 'everything' window start
    if (r.opens === 'everything') since = since === undefined ? r.at : Math.min(since, r.at);
    Object.assign(r, { opens: 'nothing', arrived: true });
  }
  return since;
}

/** Whether a device has the newest token that anybody used. Its answers can have got lost since. */
export function isNewestInUse(hash: string): boolean {
  for (let r = replaced.get(hash); r; r = replaced.get(r.next)) if (r.arrived) return false;
  return true;
}

export function mayBeOnItsWay(hash: string): boolean {
  if (stillOpens(hash) !== 'nothing') return replaced.has(hash);
  for (let r = replaced.get(hash); r; r = replaced.get(r.next)) if (r.at >= Date.now() - ON_ITS_WAY_MS) return true;
  return false;
}
