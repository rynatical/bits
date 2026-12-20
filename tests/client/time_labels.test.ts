import { describe, expect, it } from 'vitest';
import { freshPosts, freshPrompt } from '../../src/utils/timeLabels.ts';

const HOUR_AGO = Date.now() - 3_600_000;

describe('turning the clock of what is on the screen', () => {
  it('also says how long ago for a post whose comments never came', () => {
    const raw = { id: 'p1', authorId: 'kim', type: 'photo', timestamp: 'Just now', createdAt: HOUR_AGO } as never;
    expect(freshPosts([raw])[0].timestamp).toBe('1h ago');
  });

  it('also does so for an answer to the Daily Prompt without its replies', () => {
    const raw = { id: 'a1', authorId: 'kim', mediaType: 'photo', mediaUrl: '', timestamp: 'Just now', createdAt: HOUR_AGO };
    const prompt = freshPrompt({ id: 'q1', question: 'What now?', responses: [raw as never] });
    expect(prompt!.responses[0].timestamp).toBe('1h ago');
  });

  it('returns the very same list when nothing changed, so nothing is drawn again', () => {
    const posts = [{ id: 'p1', authorId: 'kim', type: 'photo', timestamp: '1h ago', createdAt: HOUR_AGO, replies: [] }] as never;
    expect(freshPosts(posts)).toBe(posts);
  });
});
