import { CommentGif } from '../types';

export interface GifSearchResult {
  provider: 'giphy' | 'klipy' | 'bits-demo';
  items: CommentGif[];
  attribution: string;
}

// Built-in offline dev/test reaction loops (real autoplaying MP4s!) used automatically
// until VITE_GIPHY_API_KEY or VITE_KLIPY_API_KEY is configured in .env.
const DEMO_GIFS: CommentGif[] = [
  {
    provider: 'bits-demo',
    id: 'demo_onmyway',
    mp4Url: '/videos-720p/walk-720p.mp4',
    width: 220,
    height: 165,
    title: 'On My Way',
  },
  {
    provider: 'bits-demo',
    id: 'demo_vibes',
    mp4Url: '/videos-720p/vinyl-720p.mp4',
    width: 220,
    height: 165,
    title: 'Pure Vibes',
  },
  {
    provider: 'bits-demo',
    id: 'demo_rainyday',
    mp4Url: '/videos-720p/walk-720p.mp4',
    width: 220,
    height: 165,
    title: 'Rainy Walk Mood',
  },
  {
    provider: 'bits-demo',
    id: 'demo_chill',
    mp4Url: '/videos-720p/vinyl-720p.mp4',
    width: 220,
    height: 165,
    title: 'Spinning Records',
  },
];

function getEnv(key: string): string {
  try {
    return (import.meta as unknown as { env?: Record<string, string> }).env?.[key] ?? '';
  } catch {
    return '';
  }
}

/**
 * Direct mobile-side GIF search client (zero media load on your Windows PC server!).
 * - Uses GIPHY API by default when VITE_GIPHY_API_KEY is set (recommended, like Instagram)
 * - Supports KLIPY API seamlessly when VITE_GIF_PROVIDER=klipy + VITE_KLIPY_API_KEY is set
 * - Gracefully falls back to verified local demo MP4 loops when no API key is set yet
 */
export async function searchOfficialGifs(
  query: string,
  fetchFn: typeof fetch = fetch
): Promise<GifSearchResult> {
  const providerPref = getEnv('VITE_GIF_PROVIDER').toLowerCase();
  const giphyKey = getEnv('VITE_GIPHY_API_KEY').trim();
  const klipyKey = getEnv('VITE_KLIPY_API_KEY').trim();
  const q = query.trim();

  // 1. KLIPY API (when explicitly selected + key provided)
  if (providerPref === 'klipy' && klipyKey) {
    const endpoint = q
      ? `https://api.klipy.com/api/v1/${encodeURIComponent(klipyKey)}/gifs/search?q=${encodeURIComponent(q)}&per_page=18`
      : `https://api.klipy.com/api/v1/${encodeURIComponent(klipyKey)}/gifs/trending?per_page=18`;
    try {
      const res = await fetchFn(endpoint);
      if (res.ok) {
        const json = (await res.json()) as {
          data?: { data?: Array<{ slug?: string; id?: string | number; title?: string; file?: { sm?: { mp4?: { url?: string; width?: number; height?: number }; webp?: { url?: string } } } }> };
        };
        const raw = json.data?.data ?? [];
        const items: CommentGif[] = raw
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
        if (items.length > 0) {
          return { provider: 'klipy', items, attribution: 'Search KLIPY' };
        }
      }
    } catch {
      // fall back cleanly below
    }
  }

  // 2. GIPHY API (Primary mobile-side provider — official MP4 + WebP renditions)
  if (giphyKey) {
    const base = q
      ? `https://api.giphy.com/v1/gifs/search?api_key=${encodeURIComponent(giphyKey)}&q=${encodeURIComponent(q)}&limit=18&rating=pg-13`
      : `https://api.giphy.com/v1/gifs/trending?api_key=${encodeURIComponent(giphyKey)}&limit=18&rating=pg-13`;
    try {
      const res = await fetchFn(base);
      if (res.ok) {
        const json = (await res.json()) as {
          data?: Array<{
            id: string;
            title?: string;
            images?: {
              fixed_width?: { mp4?: string; webp?: string; width?: string; height?: string };
            };
          }>;
        };
        const items: CommentGif[] = (json.data ?? [])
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
        if (items.length > 0) {
          return { provider: 'giphy', items, attribution: 'Powered By GIPHY' };
        }
      }
    } catch {
      // fall back cleanly below
    }
  }

  // 3. Offline / Pre-Key Dev Catalog (strictly local verified MP4 reaction loops)
  const filtered = q
    ? DEMO_GIFS.filter((g) => g.title.toLowerCase().includes(q.toLowerCase()))
    : DEMO_GIFS;
  return {
    provider: 'bits-demo',
    items: filtered.length > 0 ? filtered : DEMO_GIFS,
    attribution: 'Powered By GIPHY (set VITE_GIPHY_API_KEY for full catalog)',
  };
}
