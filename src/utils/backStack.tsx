import React, { useEffect, useRef } from 'react';
import { useIsPresent } from 'framer-motion';

/**
 * Everything that lies over the feed, lowest first: tabs, opened posts, sheets, questions. Each has
 * one step in the browser's history, so Android's back button and the back swipe close the top one,
 * and only leave the app when nothing is open. The address is the one of the topmost screen.
 */
interface Layer {
  /** When it opened. The higher one lies on top. */
  order: number;
  goBack: () => void;
  path?: string;
  /** Can stay where it is when something else is opened on top */
  screen: boolean;
}

const layers: Layer[] = [];
/** The layer each step in the browser's history was made for */
const steps: Layer[] = [];
const watchers = new Set<() => void>();
let opened = 0;
let at = 0;
/** While the browser moves because we asked it to: where to, and how long we wait for it */
let moving: { to: number; timer: number } | undefined;
let settling = false;
let listening = false;

const here = (): number => (Number.isInteger(window.history.state?.bits) ? window.history.state.bits : 0);
const address = () => [...layers].reverse().find((layer) => layer.path)?.path ?? '/';

/** Puts the address and the history right after something opened or closed. */
export function settleAddress(): void {
  if (!listening) {
    listening = true;
    at = here();
    window.addEventListener('popstate', onPopState);
  }
  if (settling) return;
  settling = true;
  window.setTimeout(settle, 0); // what closes and opens at the same moment is one change
}

function settle(): void {
  settling = false;
  if (typeof window === 'undefined') return; // a test is over before its last step
  if (moving !== undefined) return; // comes back here when it has arrived
  at = here();
  const want = layers.length;
  if (at > want) return move(want - at);
  // Somebody went back but it stayed open, with a question. Forward again instead of a new step:
  // Chrome skips steps that were added without a tap
  if (at < want && steps[at] === layers[at]) return move(1);
  while (at < want) {
    steps.length = at;
    steps.push(layers[at]);
    at += 1;
    window.history.pushState({ bits: at }, '', address());
  }
  if (want > 0) steps[want - 1] = layers[want - 1];
  if (window.location.pathname + window.location.search !== address()) {
    window.history.replaceState({ bits: at }, '', address());
  }
}

function move(by: number): void {
  const timer = window.setTimeout(() => {
    // The browser has no such step, as in a restored window: go on from where we are
    moving = undefined;
    if (typeof window === 'undefined') return;
    if (by > 0) steps.length = at;
    else window.history.replaceState({ bits: layers.length }, '', address());
    settleAddress();
  }, 1500);
  moving = { to: at + by, timer };
  window.history.go(by);
}

function onPopState(): void {
  const expected = moving?.to ?? at;
  window.clearTimeout(moving?.timer);
  moving = undefined;
  // Also when we were on our way: the browser makes one jump out of our step and one that follows at once
  if (here() < expected && layers.length > here()) layers[layers.length - 1].goBack();
  at = here();
  settleAddress();
}

const changed = () => {
  settleAddress();
  for (const tell of [...watchers]) tell();
};

interface LayerOptions {
  path?: string;
  screen?: boolean;
  open?: boolean;
}

/** Registers what this component shows. `goBack` is what its own close button does, question included. */
export function useBackLayer(goBack: () => void, { path, screen = false, open = true }: LayerOptions = {}): void {
  const isPresent = useIsPresent(); // no longer there as soon as it starts to slide away
  const latest = useRef(goBack);
  latest.current = goBack;
  const on = open && isPresent;
  // Given out while rendering, where the outer one comes first. Effects run the other way round.
  const order = useRef(0);
  if (!on) order.current = 0;
  else if (order.current === 0) order.current = ++opened;
  useEffect(() => {
    if (!on) return;
    const layer: Layer = { order: order.current, goBack: () => latest.current(), path, screen };
    layers.push(layer);
    layers.sort((a, b) => a.order - b.order);
    changed();
    return () => {
      layers.splice(layers.indexOf(layer), 1);
      changed();
    };
  }, [on, path, screen]);
}

/** The same for something without a component of its own: put it inside. */
export const BackLayer: React.FC<LayerOptions & { onBack: () => void }> = ({ onBack, ...options }) => {
  useBackLayer(onBack, options);
  return null;
};

/**
 * Closes the sheets that lie over the screens, so something else can open. Whatever is unsaved asks
 * first. Resolves to false when the person would rather stay.
 */
export async function closeSheets(): Promise<boolean> {
  for (;;) {
    const top = layers[layers.length - 1];
    if (!top || top.screen) return true;
    const closed = hasClosed(top);
    top.goBack();
    if (!(await closed)) return false;
  }
}

/** Waits for it to go. Something that came on top of it and went again was its question: it stays. */
function hasClosed(layer: Layer): Promise<boolean> {
  return new Promise((resolve) => {
    let asked = false;
    const finish = (closed: boolean) => {
      watchers.delete(look);
      window.clearTimeout(limit);
      resolve(closed);
    };
    const look = () => {
      const isOnTop = () => layers[layers.length - 1] === layer;
      if (layers.includes(layer) && !isOnTop()) asked = true;
      // A moment later: the question and the sheet under it may go together
      window.setTimeout(() => {
        if (!layers.includes(layer)) finish(true);
        else if (asked && isOnTop()) finish(false);
      }, 0);
    };
    const limit = window.setTimeout(() => finish(false), 60_000); // still busy sending: leave it alone
    watchers.add(look);
  });
}
