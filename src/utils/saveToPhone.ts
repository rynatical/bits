import { detectPlatformStyle } from '../theme';

/** Gets an uploaded photo or video as a file named after the day it was shared. */
export async function fetchForSaving(url: string, madeAt = Date.now()): Promise<File> {
  const res = await fetch(url);
  if (!res.ok) throw new Error('not available');
  const blob = await res.blob();
  const date = new Date(madeAt).toISOString().slice(0, 19).replace(/[:T]/g, '-');
  return new File([blob], `bits-${date}.${url.split('.').pop()}`, { type: blob.type });
}

/**
 * Hands a photo or video to the phone. An iPhone puts it into Photos only from its share sheet, and
 * opens that only shortly after a tap: "tap-again" means the file took too long to arrive.
 */
export async function saveToPhone(file: File): Promise<'shared' | 'saved' | 'cancelled' | 'tap-again'> {
  if (detectPlatformStyle() === 'ios' && navigator.maxTouchPoints > 0 && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return 'shared';
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return 'cancelled';
      if (err instanceof DOMException && err.name === 'NotAllowedError') return 'tap-again';
    }
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return 'saved';
}
