import type { SubtitleCue } from '../types';

/**
 * Returns the subtitle cue active at `timeSec` (in seconds), or null during silent gaps.
 * Handles unsorted inputs gracefully and keeps cue boundaries crisp while scrubbing.
 */
export function activeSubtitleAt(cues: readonly SubtitleCue[] | undefined, timeSec: number): SubtitleCue | null {
  if (!cues || cues.length === 0 || !Number.isFinite(timeSec) || timeSec < 0) return null;
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (timeSec >= cue.start && timeSec <= cue.end) {
      return cue;
    }
  }
  return null;
}
