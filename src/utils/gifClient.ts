import { CommentGif } from '../types';

export interface GifProvider {
  name: 'KLIPY' | 'GIPHY';
  /** Both providers require this mark where their search is used. */
  attribution: string;
}

/** The provider's hourly limit for the whole app is used up. */
export class GifBusyError extends Error {}

function assertAnswered(res: Response, provider: string): void {
  if (res.status === 429) throw new GifBusyError(`${provider} is over its hourly limit`);
  if (!res.ok) throw new Error(`${provider} answered ${res.status}`);
}

function gifProviderKeys() {
  // Written out in full: Vite fills these in when the app is built.
  const { VITE_GIF_PROVIDER, VITE_GIPHY_API_KEY, VITE_KLIPY_API_KEY } = import.meta.env;
  return {
    klipyKey: VITE_GIF_PROVIDER?.toLowerCase() === 'klipy' ? (VITE_KLIPY_API_KEY ?? '').trim() : '',
    giphyKey: (VITE_GIPHY_API_KEY ?? '').trim(),
  };
}

/** null until a provider key is built in; the app then offers no GIF button at all. */
export function gifProvider(): GifProvider | null {
  const { klipyKey, giphyKey } = gifProviderKeys();
  if (klipyKey) return { name: 'KLIPY', attribution: 'Powered by KLIPY' };
  if (giphyKey) return { name: 'GIPHY', attribution: 'Powered By GIPHY' };
  return null;
}

/**
 * Direct mobile-side GIF search client (no GIF traffic on the server).
 * - Uses the GIPHY API when VITE_GIPHY_API_KEY is set
 * - Uses the KLIPY API when VITE_GIF_PROVIDER=klipy + VITE_KLIPY_API_KEY is set
 * Returns an empty list when nothing matches and throws when the provider cannot be reached.
 */
export async function searchOfficialGifs(
  query: string,
  fetchFn: typeof fetch = fetch
): Promise<CommentGif[]> {
  const { klipyKey, giphyKey } = gifProviderKeys();
  const q = query.trim();

  // 1. KLIPY API (when explicitly selected + key provided)
  if (klipyKey) {
    const endpoint = q
      ? `https://api.klipy.com/api/v1/${encodeURIComponent(klipyKey)}/gifs/search?q=${encodeURIComponent(q)}&per_page=18`
      : `https://api.klipy.com/api/v1/${encodeURIComponent(klipyKey)}/gifs/trending?per_page=18`;
    const res = await fetchFn(endpoint);
    assertAnswered(res, 'KLIPY');
    const json = (await res.json()) as {
      data?: { data?: Array<{ slug?: string; id?: string | number; title?: string; file?: { sm?: { mp4?: { url?: string; width?: number; height?: number }; webp?: { url?: string } } } }> };
    };
    return (json.data?.data ?? [])
      .map((g) => ({
        provider: 'klipy' as const,
        id: String(g.id ?? g.slug ?? 'klipy'),
        mp4Url: g.file?.sm?.mp4?.url,
        webpUrl: g.file?.sm?.webp?.url,
        width: g.file?.sm?.mp4?.width ?? 200,
        height: g.file?.sm?.mp4?.height ?? 160,
        title: g.title || 'GIF',
      }))
      .filter((g) => Boolean(g.mp4Url || g.webpUrl));
  }

  // 2. GIPHY API (Primary mobile-side provider — official MP4 + WebP renditions)
  if (giphyKey) {
    const base = q
      ? `https://api.giphy.com/v1/gifs/search?api_key=${encodeURIComponent(giphyKey)}&q=${encodeURIComponent(q)}&limit=18&rating=pg-13`
      : `https://api.giphy.com/v1/gifs/trending?api_key=${encodeURIComponent(giphyKey)}&limit=18&rating=pg-13`;
    const res = await fetchFn(base);
    assertAnswered(res, 'GIPHY');
    const json = (await res.json()) as {
      data?: Array<{
        id: string;
        title?: string;
        images?: {
          fixed_width?: { mp4?: string; webp?: string; width?: string; height?: string };
        };
      }>;
    };
    return (json.data ?? [])
      .map((g) => ({
        provider: 'giphy' as const,
        id: g.id,
        mp4Url: g.images?.fixed_width?.mp4,
        webpUrl: g.images?.fixed_width?.webp,
        width: Number.parseInt(g.images?.fixed_width?.width ?? '200', 10) || 200,
        height: Number.parseInt(g.images?.fixed_width?.height ?? '160', 10) || 160,
        title: g.title || 'GIF',
      }))
      .filter((g) => Boolean(g.mp4Url || g.webpUrl));
  }

  return [];
}
