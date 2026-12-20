import { useState } from 'react';
import { fetchForSaving, saveToPhone } from './saveToPhone';

/** Saves an uploaded photo or video to the phone. After "tap-again" it is `ready`, and one more tap will do. */
export function useSaveToPhone(url: string | undefined, madeAt?: number) {
  const [waiting, setWaiting] = useState<{ url?: string; file: File } | null>(null);
  const ready = waiting?.url === url ? waiting?.file : undefined;
  const save = async () => {
    const file = ready ?? (await fetchForSaving(url!, madeAt));
    const result = await saveToPhone(file);
    setWaiting(result === 'tap-again' ? { url, file } : null);
    return result;
  };
  return { ready: ready !== undefined, save };
}
