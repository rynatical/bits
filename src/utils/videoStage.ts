import { pauseVoicePlayback } from './voicePlayback';

/**
 * Everything that decides which video may be heard.
 *
 * - One sound choice for the whole visit: turn sound on once and the next videos have it too.
 * - One video on stage at a time: whichever starts pauses the one before it, and any voice message.
 * - One small set of <video> elements, reused from card to card. iPhones allow sound per element,
 *   and only after a tap, so a fresh element on every card would fall silent on every swipe.
 */

// --- Sound choice -----------------------------------------------------------

/** null until the person taps a sound button. */
let soundChoice: boolean | null = null;
const listeners = new Set<() => void>();

export const getSoundChoice = () => soundChoice;

export function setSoundChoice(choice: boolean | null) {
  soundChoice = choice;
  listeners.forEach((fn) => fn());
}

export function subscribeSoundChoice(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

// --- Stage ------------------------------------------------------------------

let onStage: HTMLVideoElement | null = null;

export function takeStage(el: HTMLVideoElement) {
  if (onStage && onStage !== el) onStage.pause();
  pauseVoicePlayback();
  onStage = el;
}

if (typeof document !== 'undefined') {
  // Straight on the event: a locking phone may freeze the page before React gets to run.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') onStage?.pause();
  });
}

// --- Shared <video> elements ------------------------------------------------

/** Feed cards mounted at once (the open one and two either side), plus one opened on top. */
const POOL_SIZE = 6;
const idle: HTMLVideoElement[] = [];
const inUse = new Set<HTMLVideoElement>();

function createVideo(): HTMLVideoElement {
  const el = document.createElement('video');
  el.muted = true;
  el.loop = true;
  el.playsInline = true;
  el.setAttribute('playsinline', '');
  el.disablePictureInPicture = true;
  return el;
}

export function acquireVideo(): HTMLVideoElement {
  const el = idle.pop() ?? createVideo();
  inUse.add(el);
  return el;
}

/** Stops the video, frees its decoder and keeps the element for the next card. */
export function releaseVideo(el: HTMLVideoElement) {
  if (onStage === el) onStage = null;
  inUse.delete(el);
  el.pause();
  el.muted = true;
  el.removeAttribute('src');
  el.removeAttribute('poster');
  el.load();
  el.remove();
  if (idle.length < POOL_SIZE) idle.push(el);
}

/** Call inside a tap: from then on every shared element may start with sound on an iPhone. */
export function allowSoundOnEveryVideo() {
  while (idle.length + inUse.size < POOL_SIZE) idle.push(createVideo());
  for (const el of [...idle, ...inUse]) {
    if (el === onStage) continue;
    el.muted = false;
    el.muted = true;
  }
  idle.forEach((el) => el.load());
}
