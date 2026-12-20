/** A server that misses an answer now and then is struggling, not back. Only after a silence this long is it news. */
const LONG_SILENCE_MS = 10_000;

const listeners = new Set<() => void>();
let silentSince: number | null = null;

const tellEverybody = () => [...listeners].forEach((fn) => fn());

/**
 * Calls back when whatever failed is worth another try at once: the phone is connected again, the server answers
 * after a longer silence, or the person has come back to the app.
 */
export function onWorthTrying(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** bits itself has answered, whatever it said. */
export function heardFromServer() {
  const wasSilent = silentSince !== null && Date.now() - silentSince >= LONG_SILENCE_MS;
  silentSince = null;
  if (wasSilent) tellEverybody();
}

/** Nothing came back, or only a page from something in front of the server. */
export function noAnswer() {
  silentSince ??= Date.now();
}

/** True only when the phone itself says that it has no connection. False proves nothing. */
export const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

export const isLookedAt = () => document.visibilityState !== 'hidden';

if (typeof window !== 'undefined') {
  window.addEventListener('online', tellEverybody);
  document.addEventListener('visibilitychange', () => {
    if (isLookedAt()) tellEverybody();
  });
}
