// Makes a video that is too large to post smaller, without showing the studio: the same player and
// recorder, on a spot of the page behind everything else.
import { FinishedVideo, MakeError, StudioEngine } from './engine';

interface Options {
  signal: AbortSignal;
  onProgress: (done: number) => void;
  /** Asked when this phone cannot play the video's sound. */
  goOnWithoutSound: () => Promise<boolean>;
}

/** Call from a tap: phones only let sound run then. Rejects with a MakeError, or the reason a file is refused. */
export async function makeSmaller(file: Blob, { signal, onProgress, goOnWithoutSound }: Options): Promise<FinishedVideo> {
  const place = document.createElement('div');
  place.setAttribute('aria-hidden', 'true');
  place.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;overflow:hidden;pointer-events:none;z-index:-1';
  const canvas = document.createElement('canvas');
  place.append(canvas);
  // On the page, because phones stop playing videos that are not.
  document.body.append(place);
  const engine = new StudioEngine(canvas, place, { onTime: () => {}, onPlaying: () => {} });
  const cancelled = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(new MakeError('cancelled')), { once: true });
  });
  cancelled.catch(() => {});
  try {
    void engine.wake();
    await Promise.race([engine.open(file), cancelled]);
    if (engine.soundLost && !(await Promise.race([goOnWithoutSound(), cancelled]))) throw new MakeError('cancelled');
    if (engine.broken) throw new MakeError('broken', engine.broken);
    return await engine.make({ signal, onProgress });
  } finally {
    engine.dispose();
    place.remove();
  }
}
