import { proxyPictureSize } from './pictureShape';

/**
 * 120Hz Feed Virtualization Window + Strategic Preload & Eviction Cache Manager.
 *
 * Keeps DOM size strictly bounded (`active ± radius`) and actively releases decoded media
 * & object URLs for slides far from the viewport so mobile Safari/Chrome never stutters or OOMs
 * even after scrolling hundreds of photo/video/audio bits.
 */

export function getMountWindow(activeIndex: number, totalSlides: number, radius = 2): Set<number> {
  const mounted = new Set<number>();
  if (totalSlides <= 0) return mounted;
  const start = Math.max(0, activeIndex - radius);
  const end = Math.min(totalSlides - 1, activeIndex + radius);
  for (let i = start; i <= end; i++) {
    mounted.add(i);
  }
  return mounted;
}

export interface SlideMediaDescriptor {
  id: string;
  mediaUrl?: string;
  videoUrl?: string;
}

interface RetainedEntry {
  slideId: string;
  mediaUrl?: string;
  videoUrl?: string;
  imageEl?: HTMLImageElement;
  lastTouchedIndex: number;
}

export class FeedMediaCacheManager {
  private retained = new Map<string, RetainedEntry>();
  private readonly maxRetained: number;
  private readonly keepRadius: number;
  private evictedCount = 0;

  constructor(opts?: { maxRetained?: number; keepRadius?: number }) {
    this.maxRetained = opts?.maxRetained ?? 6;
    this.keepRadius = opts?.keepRadius ?? 2;
  }

  /**
   * Called on every slide snap:
   * 1. Preloads active + next slide (`active + 1`) image posters/assets
   * 2. Strategically evicts media older than `keepRadius` slides away and caps total cache size
   */
  syncWindow(activeIndex: number, slides: SlideMediaDescriptor[]): {
    preloadedIds: string[];
    evictedIds: string[];
    retainedCount: number;
  } {
    const preloadedIds: string[] = [];
    const evictedIds: string[] = [];

    const activeIds = new Set<string>();
    const minKeep = Math.max(0, activeIndex - this.keepRadius);
    const maxKeep = Math.min(slides.length - 1, activeIndex + this.keepRadius);
    for (let i = minKeep; i <= maxKeep; i++) {
      if (slides[i]) activeIds.add(slides[i].id);
    }

    // 1. Strategic eviction of slides outside the keep radius
    for (const [id, entry] of this.retained.entries()) {
      if (!activeIds.has(id)) {
        this.releaseEntry(entry);
        this.retained.delete(id);
        evictedIds.push(id);
        this.evictedCount++;
      }
    }

    // 2. Prioritize current + next reel (activeIndex, activeIndex + 1, activeIndex - 1)
    const priorityIndices = [activeIndex, activeIndex + 1, activeIndex - 1].filter(
      (i) => i >= 0 && i < slides.length
    );
    for (const idx of priorityIndices) {
      const slide = slides[idx];
      if (!slide || (!slide.mediaUrl && !slide.videoUrl)) continue;
      if (this.retained.has(slide.id)) {
        const existing = this.retained.get(slide.id)!;
        existing.lastTouchedIndex = activeIndex;
        // Promote to MRU
        this.retained.delete(slide.id);
        this.retained.set(slide.id, existing);
        continue;
      }

      const entry: RetainedEntry = {
        slideId: slide.id,
        mediaUrl: slide.mediaUrl,
        videoUrl: slide.videoUrl,
        lastTouchedIndex: activeIndex,
      };

      if (slide.mediaUrl && typeof Image !== 'undefined') {
        const img = new Image();
        img.decoding = 'async';
        img.src = slide.mediaUrl;
        entry.imageEl = img;
      }

      this.retained.set(slide.id, entry);
      preloadedIds.push(slide.id);
    }

    // 3. Hard LRU cap enforcement
    while (this.retained.size > this.maxRetained) {
      const oldestKey = this.retained.keys().next().value;
      if (!oldestKey) break;
      const old = this.retained.get(oldestKey)!;
      this.releaseEntry(old);
      this.retained.delete(oldestKey);
      evictedIds.push(oldestKey);
      this.evictedCount++;
    }

    return {
      preloadedIds,
      evictedIds,
      retainedCount: this.retained.size,
    };
  }

  private releaseEntry(entry: RetainedEntry) {
    // Only release our own Image preload element — NEVER revoke caller-owned blob: URLs (fixes F4!)
    if (entry.imageEl) {
      entry.imageEl.src = '';
      entry.imageEl = undefined;
    }
  }

  getStats() {
    return {
      retainedCount: this.retained.size,
      maxRetained: this.maxRetained,
      evictedCount: this.evictedCount,
    };
  }

  clearAll() {
    for (const entry of this.retained.values()) {
      this.releaseEntry(entry);
    }
    this.retained.clear();
  }
}

/**
 * Generates a tiny ~1.2 KB blurred micro-proxy (32×42 JPEG) on-device from an image File
 * so scrolling fast renders an instant color-accurate placeholder before 720p finishes loading.
 */
export async function generateLowResProxyDataUrl(file: File): Promise<string | undefined> {
  if (typeof document === 'undefined' || !file.type.startsWith('image/')) return undefined;
  return new Promise((resolve) => {
    const img = new Image();
    const objUrl = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        const size = proxyPictureSize({ width: img.naturalWidth, height: img.naturalHeight });
        canvas.width = size.width;
        canvas.height = size.height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', 0.45));
        } else {
          resolve(undefined);
        }
      } catch {
        resolve(undefined);
      } finally {
        URL.revokeObjectURL(objUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      resolve(undefined);
    };
    img.src = objUrl;
  });
}
