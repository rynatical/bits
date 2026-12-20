// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyBitsThemeToRoot, DEFAULT_PALETTE_ID, getPaletteById } from '../../src/theme.ts';
import { isGifSearchConfigured, searchOfficialGifs } from '../../src/utils/gifClient.ts';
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

describe('Theme System (Acid Lime WCAG AA + True OLED / Carbon / Light + iOS Glass / Android Flat)', () => {
  it('defaults to Acid Lime, sets tuned dark/light CSS variables, platform attribute, and syncs theme-color meta', () => {
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);

    expect(DEFAULT_PALETTE_ID).toBe('acid-lime');
    const p = getPaletteById(DEFAULT_PALETTE_ID);
    expect(p.accentDark).toBe('#C8F542');
    expect(p.accentLight).toBe('#3F6A00');

    applyBitsThemeToRoot('acid-lime', 'oled', 'ios');
    expect(document.documentElement.dataset.surface).toBe('oled');
    expect(document.documentElement.dataset.platform).toBe('ios');
    expect(document.documentElement.style.getPropertyValue('--warm-accent')).toBe('#C8F542');
    expect(meta.getAttribute('content')).toBe('#000000');

    applyBitsThemeToRoot('acid-lime', 'carbon', 'ios');
    expect(meta.getAttribute('content')).toBe('#0D0D0D');

    applyBitsThemeToRoot('acid-lime', 'light', 'android');
    expect(document.documentElement.dataset.surface).toBe('light');
    expect(document.documentElement.dataset.platform).toBe('android');
    expect(document.documentElement.style.getPropertyValue('--warm-accent')).toBe('#3F6A00');
    expect(meta.getAttribute('content')).toBe('#F4F4F6');

    meta.remove();
  });
});

describe('Official Mobile GIF Client', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('is switched off, and shows no GIFs of its own, until a provider key is set', async () => {
    const fetchFn = vi.fn();

    expect(isGifSearchConfigured()).toBe(false);
    expect((await searchOfficialGifs('way', fetchFn)).items).toEqual([]);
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

    expect(isGifSearchConfigured()).toBe(true);
    const found = await searchOfficialGifs('way', giphy([hit]));
    expect(found.items).toEqual([expect.objectContaining({ provider: 'giphy', id: 'abc', title: 'On my way' })]);
    expect(found.attribution).toContain('GIPHY');
    expect((await searchOfficialGifs('zzz', giphy([]))).items).toEqual([]);
    await expect(searchOfficialGifs('way', vi.fn().mockRejectedValue(new Error('offline')))).rejects.toThrow();
  });
});
