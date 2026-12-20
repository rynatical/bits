// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyBitsThemeToRoot, DEFAULT_PALETTE_ID, getPaletteById } from '../../src/theme.ts';
import { GifBusyError, gifProvider, searchOfficialGifs } from '../../src/utils/gifClient.ts';
import { FeedMediaCacheManager, getMountWindow } from '../../src/utils/mediaCache.ts';

describe('120Hz Virtualization Window & Strategic Media Cache Manager', () => {
  it('bounds mounted DOM slides to active ± radius even on a 500-post feed', () => {
    const winStart = getMountWindow(0, 500, 2);
    expect([...winStart]).toEqual([0, 1, 2]);

    const winMid = getMountWindow(240, 500, 2);
    expect([...winMid]).toEqual([238, 239, 240, 241, 242]);

    const winEnd = getMountWindow(499, 500, 2);
    expect([...winEnd]).toEqual([497, 498, 499]);
  });

  it('preloads next reel (active+1), strategically evicts slides outside ±2, and NEVER revokes caller-owned blob URLs (F4)', () => {
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const cache = new FeedMediaCacheManager({ maxRetained: 6, keepRadius: 2 });

    const slides = Array.from({ length: 12 }, (_, i) => ({
      id: `slide-${i}`,
      mediaUrl: i === 0 ? 'blob:http://localhost/slide-0' : `/media/p-${i}.jpg`,
    }));

    // At slide 0 -> preloads slide 0 and next reel slide 1
    const r0 = cache.syncWindow(0, slides);
    expect(r0.preloadedIds).toContain('slide-0');
    expect(r0.preloadedIds).toContain('slide-1');

    // Scroll forward to slide 4 -> slide 0 and slide 1 are >2 away -> strategically evicted!
    const r4 = cache.syncWindow(4, slides);
    expect(r4.evictedIds).toContain('slide-0');
    expect(r4.evictedIds).toContain('slide-1');
    expect(r4.preloadedIds).toContain('slide-5'); // next reel preloaded!
    // Must NEVER revoke caller-owned blob: URLs (prevents blank images when scrolling back!)
    expect(revokeSpy).not.toHaveBeenCalled();

    // Cache stays strictly bounded across rapid scrolling
    for (let i = 5; i < slides.length; i++) {
      const res = cache.syncWindow(i, slides);
      expect(res.retainedCount).toBeLessThanOrEqual(6);
    }
    expect(cache.getStats().evictedCount).toBeGreaterThan(0);
    revokeSpy.mockRestore();
  });
});

describe('Theme System (Matcha Oat WCAG AA + Warm Dark / Carbon / Light + iOS Glass / Android Flat)', () => {
  it('defaults to Matcha Oat, sets tuned dark/light CSS variables, platform attribute, and syncs theme-color meta', () => {
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);

    expect(DEFAULT_PALETTE_ID).toBe('matcha-oat');
    const p = getPaletteById(DEFAULT_PALETTE_ID);
    expect(p.accentDark).toBe('#9AB38E');
    expect(p.accentLight).toBe('#57704F');

    applyBitsThemeToRoot('matcha-oat', 'oled', 'ios');
    expect(document.documentElement.dataset.surface).toBe('oled');
    expect(document.documentElement.dataset.platform).toBe('ios');
    expect(document.documentElement.style.getPropertyValue('--warm-accent')).toBe('#9AB38E');
    expect(meta.getAttribute('content')).toBe('#1B1A17');

    applyBitsThemeToRoot('matcha-oat', 'carbon', 'ios');
    expect(meta.getAttribute('content')).toBe('#201E1A');

    applyBitsThemeToRoot('matcha-oat', 'light', 'android');
    expect(document.documentElement.dataset.surface).toBe('light');
    expect(document.documentElement.dataset.platform).toBe('android');
    expect(document.documentElement.style.getPropertyValue('--warm-accent')).toBe('#57704F');
    expect(meta.getAttribute('content')).toBe('#F4F0E7');

    meta.remove();
  });
});

describe('Official Mobile GIF Client', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('is switched off, and shows no GIFs of its own, until a provider key is set', async () => {
    const fetchFn = vi.fn();

    expect(gifProvider()).toBeNull();
    expect(await searchOfficialGifs('way', fetchFn)).toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('returns what GIPHY returns, and an empty list when nothing matches or the request fails', async () => {
    vi.stubEnv('VITE_GIPHY_API_KEY', 'test-key');
    const giphy = (data: unknown[]) => vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data }) });
    const hit = {
      id: 'abc',
      title: 'On my way',
      images: { fixed_width: { mp4: 'https://media.giphy.com/media/abc/200w.mp4', width: '200', height: '150' } },
    };

    expect(gifProvider()).toEqual({ name: 'GIPHY', attribution: 'Powered By GIPHY' });
    const found = await searchOfficialGifs('way', giphy([hit]));
    expect(found).toEqual([expect.objectContaining({ provider: 'giphy', id: 'abc', title: 'On my way' })]);
    expect(await searchOfficialGifs('zzz', giphy([]))).toEqual([]);
    await expect(searchOfficialGifs('way', vi.fn().mockRejectedValue(new Error('offline')))).rejects.toThrow();
  });

  it('asks KLIPY when it is the chosen provider, and tells a used-up hourly limit apart from other failures', async () => {
    vi.stubEnv('VITE_GIPHY_API_KEY', 'giphy-key');
    vi.stubEnv('VITE_KLIPY_API_KEY', 'klipy-key');
    vi.stubEnv('VITE_GIF_PROVIDER', 'klipy');
    const fetchFn = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: { data: [] } }) });

    expect(gifProvider()).toEqual({ name: 'KLIPY', attribution: 'Powered by KLIPY' });
    await searchOfficialGifs('way', fetchFn);
    expect(String(fetchFn.mock.calls[0][0])).toMatch(/^https:\/\/api\.klipy\.com\//);

    const answering = (status: number) => vi.fn().mockResolvedValue({ ok: false, status });
    await expect(searchOfficialGifs('way', answering(429))).rejects.toBeInstanceOf(GifBusyError);
    await expect(searchOfficialGifs('way', answering(500))).rejects.not.toBeInstanceOf(GifBusyError);
  });
});
