import { detectPlatformStyle } from '../theme';

const ENDINGS: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm',
};

/** Gets a photo or video, uploaded or still only in the app, as a file named after the day it was made. */
export async function fetchForSaving(url: string, madeAt = Date.now()): Promise<File> {
  const res = await fetch(url);
  if (!res.ok) throw new Error('not available');
  const blob = await res.blob();
  const date = new Date(madeAt).toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const ending = /^(data|blob):/.test(url) ? ENDINGS[blob.type.split(';')[0]] ?? 'mp4' : url.split('.').pop();
  return new File([blob], `bits-${date}.${ending}`, { type: blob.type });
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
