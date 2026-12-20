export type GifProvider = 'giphy' | 'klipy' | 'bits-demo';

export interface ValidatedCommentGif {
  provider: GifProvider;
  id: string;
  mp4Url?: string;
  webpUrl?: string;
  width: number;
  height: number;
  title: string;
}

const GIPHY_HOST_RE = /^(?:media\d*|i)\.giphy\.com$/i;
const KLIPY_HOST_RE = /^(?:static|media\d*|cdn)\.klipy\.com$/i;
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{2,64}$/;

function isAllowedProviderUrl(provider: GifProvider, rawUrl?: string): boolean {
  if (!rawUrl) return false;
  if (rawUrl.length > 512) return false;

  // Built-in offline dev/demo reaction loops served locally from /videos-720p or /gifs-demo
  if (provider === 'bits-demo') {
    return /^\/(?:gifs-demo|videos-720p)\/[a-zA-Z0-9._-]+\.(?:mp4|webp|gif)$/.test(rawUrl);
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password || parsed.port) return false;

  if (provider === 'giphy') {
    return GIPHY_HOST_RE.test(parsed.hostname);
  }
  if (provider === 'klipy') {
    return KLIPY_HOST_RE.test(parsed.hostname);
  }
  return false;
}

/**
 * Strictly validates GIF comment attachments so ONLY official GIPHY/KLIPY CDN renditions
 * (or local dev demo GIFs) can ever appear in comments — blocks arbitrary external image URLs.
 */
export function validateOfficialGifPayload(input: unknown): {
  ok: true;
  gif: ValidatedCommentGif;
} | {
  ok: false;
  error: string;
} {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'Missing GIF payload' };
  }
  const obj = input as Record<string, unknown>;
  const provider = obj.provider;
  if (provider !== 'giphy' && provider !== 'klipy' && provider !== 'bits-demo') {
    return { ok: false, error: 'Only official GIPHY or KLIPY GIFs are permitted in comments' };
  }

  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!SAFE_ID_RE.test(id)) {
    return { ok: false, error: 'Invalid official GIF identifier' };
  }

  const mp4Url = typeof obj.mp4Url === 'string' ? obj.mp4Url.trim() : undefined;
  const webpUrl = typeof obj.webpUrl === 'string' ? obj.webpUrl.trim() : undefined;

  if (!mp4Url && !webpUrl) {
    return { ok: false, error: 'GIF must include an official MP4 or WebP rendition URL' };
  }
  if (mp4Url && !isAllowedProviderUrl(provider, mp4Url)) {
    return { ok: false, error: `Blocked non-official GIF MP4 URL for provider ${provider}` };
  }
  if (webpUrl && !isAllowedProviderUrl(provider, webpUrl)) {
    return { ok: false, error: `Blocked non-official GIF WebP URL for provider ${provider}` };
  }

  const width =
    typeof obj.width === 'number' && Number.isFinite(obj.width)
      ? Math.max(64, Math.min(800, Math.round(obj.width)))
      : 220;
  const height =
    typeof obj.height === 'number' && Number.isFinite(obj.height)
      ? Math.max(64, Math.min(800, Math.round(obj.height)))
      : 165;
  const title =
    typeof obj.title === 'string' && obj.title.trim().length > 0
      ? obj.title.trim().slice(0, 80)
      : 'GIF';

  return {
    ok: true,
    gif: {
      provider,
      id,
      mp4Url,
      webpUrl,
      width,
      height,
      title,
    },
  };
}
