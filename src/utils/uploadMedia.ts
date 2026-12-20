import { bitsApi } from '../api/client';

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      // Not the first comma: a recorded type such as "video/webm;codecs=vp8,opus" has one of its own.
      resolve(res.slice(res.indexOf(';base64,') + ';base64,'.length));
    };
    reader.onerror = () => reject(new Error('Failed to read media blob'));
    reader.readAsDataURL(blob);
  });
}

const FALLBACK_TYPE = { photo: 'image/jpeg', video: 'video/mp4', audio: 'audio/mp4' } as const;

/** Uploads media that only exists on this phone (data: or blob:), so such a URL never reaches a post. */
export async function uploadLocalMediaIfNeeded(
  url: string | undefined,
  kind: 'photo' | 'video' | 'audio',
  proxyDataUrl?: string,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal
): Promise<{ mediaKey?: string; mediaUrl?: string }> {
  if (!url) return {};
  if (url.startsWith('data:image/')) {
    const comma = url.indexOf(',');
    const mimeType = url.slice(5, comma).split(';')[0] || 'image/jpeg';
    const up = await bitsApi.uploadMedia(
      { kind: 'photo', mimeType, dataBase64: url.slice(comma + 1), proxyDataUrl },
      onProgress,
      signal
    );
    return { mediaKey: up.mediaKey, mediaUrl: up.mediaUrl };
  }
  if (url.startsWith('blob:')) {
    const blob = await fetch(url)
      .then((r) => r.blob())
      .catch(() => {
        throw new Error("This recording can't be read any more. Please make it again.");
      });
    // A recorder reports "audio/mp4;codecs=..."; the server matches the bare type.
    const mimeType = blob.type.split(';')[0] || FALLBACK_TYPE[kind];
    const up = await bitsApi.uploadMedia(
      { kind, mimeType, dataBase64: await blobToBase64(blob), proxyDataUrl },
      onProgress,
      signal
    );
    return { mediaKey: up.mediaKey, mediaUrl: up.mediaUrl };
  }
  return { mediaUrl: url };
}
