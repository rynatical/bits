import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { bitsApi } from '../api/client';
import { keepTrying, pauseAfter, Trying } from './tryAgain';

/**
 * What becomes of a photo, video or recording that the browser could not load.
 *
 * The browser only says that it failed, never why, so the server is asked whether the file is still there.
 * Everything that is missing waits in one line: one question at a time for all of it, with growing pauses,
 * so a page full of missing pictures asks no more than a single one.
 */

export type MediaKind = 'photo' | 'video' | 'recording';

/**
 * waiting: not here yet, and tried again by itself. gone: the server has it no more, or not for you.
 * unusable: the file is here, but this phone can't show or play it.
 */
export type MediaTrouble = 'waiting' | 'gone' | 'unusable';

export function mediaWords(kind: MediaKind, trouble: MediaTrouble): string {
  if (trouble === 'waiting') return `This ${kind} hasn't loaded yet.`;
  if (trouble === 'gone') return `This ${kind} isn't available any more.`;
  return kind === 'photo' ? "This photo can't be shown on this phone." : `This ${kind} can't play on this phone.`;
}

/** MediaError.MEDIA_ERR_NETWORK: it had begun to load. */
export const NETWORK_ERROR = 2;

/** How long a file may take without a sign of life before the person hears about it. */
const LONGEST_WAIT_MS = 20_000;

/** A file that breaks again this soon after it was fetched anew is not simply fetched once more. */
const SOON_MS = 60_000;

/** cut: the line broke, which says nothing about the file. slow: nothing has happened at all. */
type Outcome = 'loaded' | 'failed' | 'cut' | 'slow';

const missing = new Set<MediaFile>();
let line: Trying | null = null;
let lineIs: object | null = null;
let serverIsSilent = false;
let isAsking = false;

async function askForAll(mine: object) {
  const [first] = missing;
  if (!first) return;
  let answer: 'there' | 'gone';
  isAsking = true;
  try {
    answer = await bitsApi.checkMedia(first.url);
  } catch (err) {
    if (lineIs === mine) {
      serverIsSilent = true;
      missing.forEach((file) => file.hearNothing());
    }
    throw err;
  } finally {
    if (lineIs === mine) isAsking = false;
  }
  if (lineIs !== mine) return;
  // What was still under way when the server fell silent is not coming any more
  const wasSilent = serverIsSilent;
  serverIsSilent = false;
  await Promise.all([...missing].map((file) => file.look(file === first ? answer : undefined, wasSilent)));
  if (missing.size > 0) throw new Error('Some are still missing');
}

function wait(file: MediaFile, pause: number) {
  const isFirst = missing.size === 0;
  missing.add(file);
  if (pause > 0) file.say('waiting');
  if (isFirst) {
    line?.stop();
    serverIsSilent = false;
    const mine = (lineIs = {});
    line = keepTrying(() => askForAll(mine), { firstAfterMs: pause });
  } else if (serverIsSilent) {
    file.say('waiting');
  } else if (!isAsking && pause === 0) {
    void file.look(); // otherwise the answer that is on its way is for this one too
  }
}

class MediaFile {
  private loading = true;
  private here = true;
  /** When it last came after being fetched anew, and how often it broke again soon after that */
  private cameAt = -Infinity;
  private relapses = 0;
  /** It failed although the server had just sent it. Once more, and it is the file, or this phone. */
  private suspect = false;
  private settle: ((came: Outcome) => void) | null = null;

  constructor(
    readonly url: string,
    readonly say: (trouble: MediaTrouble | null) => void,
    private readonly load: () => void
  ) {}

  enter() {
    this.here = true;
  }

  leave() {
    this.here = false;
    missing.delete(this);
    this.settle?.('slow');
  }

  hearNothing() {
    this.suspect = false; // it may all have been the line
    this.say('waiting');
  }

  /** What the browser says about it. */
  report(came: Outcome) {
    if (came !== 'slow') this.loading = false;
    if (this.settle) this.settle(came);
    else if (came === 'loaded') this.over(null);
    else if (/^(data|blob):/.test(this.url)) this.over('unusable'); // it is on the phone already
    else if (!missing.has(this)) {
      if (came === 'slow') this.say('waiting');
      this.relapses = Date.now() - this.cameAt < SOON_MS ? this.relapses + 1 : 0;
      this.suspect = came === 'failed' && this.relapses > 0;
      wait(this, this.relapses > 0 && !this.suspect ? pauseAfter(this.relapses) : 0);
    }
  }

  /** Finds out what is the matter, and loads it again if that can help. `anew`: also when it is still under way. */
  async look(answer?: 'there' | 'gone', anew = false) {
    if (this.settle || (this.loading && !anew)) return;
    try {
      for (;;) {
        const state = answer ?? (await bitsApi.checkMedia(this.url));
        answer = undefined;
        if (!this.here) return;
        if (state === 'gone') return this.over('gone');
        if (this.suspect) return this.over('unusable');
        const came = await this.loadAgain();
        if (!this.here) return;
        if (came === 'loaded') {
          this.cameAt = Date.now();
          return this.over(null);
        }
        if (came !== 'failed') break;
        this.suspect = true;
      }
    } catch {
      // No answer: it keeps waiting in line
    }
    if (this.here) this.hearNothing();
  }

  private loadAgain(): Promise<Outcome> {
    this.say(null);
    this.loading = true;
    return new Promise<Outcome>((done) => {
      const timer = window.setTimeout(() => this.settle?.('slow'), LONGEST_WAIT_MS);
      this.settle = (came) => {
        window.clearTimeout(timer);
        this.settle = null;
        done(came);
      };
      this.load();
    });
  }

  private over(trouble: MediaTrouble | null) {
    missing.delete(this);
    this.say(trouble);
  }
}

interface MediaFileOptions {
  /** It should be here by now: after a long time without a sign of life the person hears about it. */
  expected: boolean;
  /** For what reports its progress: then no sign of life means that the line is dead, and it is fetched anew. */
  showsLife?: boolean;
}

/**
 * Follows one file. Whatever shows it reports what the browser says, and loads it again whenever `round` goes up
 * (for an <img>, use that as its key).
 */
export function useMediaFile(url: string | undefined, { expected, showsLife = false }: MediaFileOptions) {
  const [trouble, setTrouble] = useState<MediaTrouble | null>(null);
  const [round, setRound] = useState(0);
  const lastSign = useRef(0);
  const file = useMemo(() => (url ? new MediaFile(url, setTrouble, () => setRound((n) => n + 1)) : null), [url]);

  useLayoutEffect(() => {
    setTrouble(null);
    file?.enter();
    return () => file?.leave();
  }, [file]);

  useEffect(() => {
    if (!file || !expected || trouble) return;
    let timer = 0;
    const check = () => {
      const quietFor = Date.now() - lastSign.current;
      if (quietFor >= LONGEST_WAIT_MS) file.report(showsLife ? 'cut' : 'slow');
      else timer = window.setTimeout(check, LONGEST_WAIT_MS - quietFor);
    };
    lastSign.current = Date.now();
    check();
    return () => window.clearTimeout(timer);
  }, [file, expected, trouble, round, showsLife]);

  return {
    trouble,
    round,
    loaded: useCallback(() => file?.report('loaded'), [file]),
    failed: useCallback((lineBroke = false) => file?.report(lineBroke ? 'cut' : 'failed'), [file]),
    alive: useCallback(() => void (lastSign.current = Date.now()), []),
    tryAgain: useCallback(() => line?.now() ?? Promise.resolve(), []),
  };
}
