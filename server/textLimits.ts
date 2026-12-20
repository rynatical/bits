import type { Response } from 'express';
import { isTooLong, TEXT_LIMITS } from '../src/utils/textLimits.ts';
import { findWritten } from './handles.ts';

const LIMITS = { ...TEXT_LIMITS, onVideo: 120 };

const NAMES: Record<keyof typeof LIMITS, string> = {
  comment: 'Your comment',
  talk: 'Your Talk',
  caption: 'The caption',
  name: 'Your name',
  bio: 'Your text about you',
  vibe: 'Your vibe',
  onVideo: 'The text on your video',
};

/** Refuses what is longer than the app has room for and says why. Nobody's words are cut without a word. */
export function refuseTooLong(res: Response, texts: { [what in keyof typeof LIMITS]?: unknown }): boolean {
  for (const [what, text] of Object.entries(texts) as Array<[keyof typeof LIMITS, unknown]>) {
    if (typeof text !== 'string' || !isTooLong(text, LIMITS[what])) continue;
    const over = text.trim().length - LIMITS[what];
    const error = `${NAMES[what]} is ${over} ${over === 1 ? 'character' : 'characters'} too long. The most is ${LIMITS[what]}.`;
    res.status(400).json({ error });
    return true;
  }
  return false;
}

/**
 * The start of a longer text, which shows that it is only the start. A handle on the cut goes as a whole:
 * nobody recognises half of one, so it could not be hidden later, when its owner has left the circle or bits.
 * Half of a mail address would look like a handle.
 */
export function startOf(text: string, max: number): string {
  if (text.length <= max) return text;
  let start = '';
  for (const character of text) {
    if (start.length + character.length > max - 1) break;
    start += character;
  }
  const onTheCut = findWritten(text).find(
    ({ kind, start: from, end }) => kind !== 'link' && from < start.length && end > start.length
  );
  return `${start.slice(0, onTheCut?.start).trimEnd()}…`;
}
