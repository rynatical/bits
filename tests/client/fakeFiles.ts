import { vi } from 'vitest';
import { server } from './standIn.ts';

type Media = HTMLImageElement | HTMLMediaElement;
interface Size {
  width: number;
  height: number;
}

/**
 * Loads photos, videos and recordings for jsdom, which loads none itself: over the same line as everything else
 * the stand-in answers, so they break off, take long or are gone when that does. Undo with vi.restoreAllMocks().
 */
export function installFiles() {
  const files = {
    /** The address of every file that was asked for, in order. */
    loads: [] as string[],
    /** How big a file says it is. Everything else is a tall photo or video. */
    sizes: {} as Record<string, Size>,
    /** There, but nothing this phone can show or play. */
    unusable: new Set<string>(),
    /** Begins like any other video, and then breaks: 3 for a fault in the file, 2 when it is the line every time. */
    breaksWith: {} as Record<string, 2 | 3>,
    /** How long a file takes, in ms. */
    takes: 30,
    /** The line breaks while a video plays: it stops moving, and then the browser gives up. */
    cut(el: HTMLMediaElement) {
      el.dispatchEvent(new Event('waiting'));
      fail(el, 2);
    },
  };
  const turn = new WeakMap<Media, number>();
  const underWay = new WeakMap<Media, string>();
  const cache = new Set<string>();

  function fail(el: Media, code: number) {
    if (el instanceof HTMLMediaElement) {
      Object.defineProperty(el, 'error', { configurable: true, value: { code } });
      el.pause();
    } else {
      give(el, { complete: true });
    }
    el.dispatchEvent(new Event('error'));
  }
  const give = (el: Media, values: Record<string, unknown>) => {
    for (const [name, value] of Object.entries(values)) {
      Object.defineProperty(el, name, { configurable: true, value });
    }
  };

  function load(el: Media, src: string) {
    if (src && underWay.get(el) === src) return; // React says it twice, which a browser takes as once
    underWay.set(el, src);
    const mine = (turn.get(el) ?? 0) + 1;
    turn.set(el, mine);
    const isImage = el instanceof HTMLImageElement;
    give(el, isImage ? { complete: !src, naturalWidth: 0, naturalHeight: 0 } : { error: null, videoWidth: 0, videoHeight: 0 });
    if (!isImage) (el as HTMLMediaElement).currentTime = 0;
    if (!src) return;
    const local = /^(data|blob):/.test(src) || cache.has(src);
    if (!local) files.loads.push(src);
    setTimeout(() => {
      if (turn.get(el) !== mine) return;
      underWay.delete(el);
      if (!local) {
        if (server.silent) return;
        const refused = server.offline || server.restarting || server.failing || server.captured || !server.signedIn;
        if (refused || server.files[src]) return fail(el, 4);
      }
      if (files.unusable.has(src)) return fail(el, 4);
      const { width, height } = files.sizes[src] ?? { width: 720, height: 1280 };
      if (isImage) {
        cache.add(src);
        give(el, { complete: true, naturalWidth: width, naturalHeight: height });
        el.dispatchEvent(new Event('load'));
      } else {
        give(el, { videoWidth: width, videoHeight: height });
        for (const name of ['loadedmetadata', 'loadeddata', 'canplay']) el.dispatchEvent(new Event(name));
        if (files.breaksWith[src]) setTimeout(() => turn.get(el) === mine && fail(el, files.breaksWith[src]), 300);
      }
    }, files.takes);
  }

  for (const kind of [HTMLImageElement, HTMLMediaElement]) {
    const proto = kind.prototype;
    const own = Object.getOwnPropertyDescriptor(proto, 'src')!;
    vi.spyOn(proto as HTMLImageElement, 'src', 'set').mockImplementation(function (this: Media, src: string) {
      own.set!.call(this, src);
      load(this, src);
    } as never);
    vi.spyOn(proto as HTMLImageElement, 'setAttribute').mockImplementation(function (this: Media, name: string, value: string) {
      Element.prototype.setAttribute.call(this, name, value);
      if (name === 'src') load(this, value);
    } as never);
  }
  return files;
}
