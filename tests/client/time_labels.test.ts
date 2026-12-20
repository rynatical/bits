import { describe, expect, it } from 'vitest';
import { freshPosts, freshPrompt, isFromEarlierDay, isPostOlder } from '../../src/utils/timeLabels.ts';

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

  it('treats posts from yesterday evening as earlier even when fewer than 18 hours old', () => {
    const morning = new Date(2026, 11, 20, 9, 45, 0).getTime();
    const lastNight = new Date(2026, 11, 19, 22, 30, 0).getTime(); // 11h15m ago, yesterday
    const earlyToday = new Date(2026, 11, 20, 0, 5, 0).getTime(); // today
    const lateTonight = new Date(2026, 11, 20, 22, 30, 0).getTime();

    expect(isFromEarlierDay(lastNight, morning)).toBe(true);
    expect(isPostOlder({ createdAt: lastNight, isOlder: false }, morning)).toBe(true);
    expect(isFromEarlierDay(earlyToday, morning)).toBe(false);
    expect(isFromEarlierDay(earlyToday, lateTonight)).toBe(false);
    expect(isPostOlder({ createdAt: earlyToday, isOlder: true }, lateTonight)).toBe(false);
  });

  it('flips isOlder after midnight while the app stays open and updates video reply times', () => {
    const yesterday = new Date(2026, 11, 19, 21, 0, 0).getTime();
    const nextMorning = new Date(2026, 11, 20, 9, 0, 0).getTime();
    const posts = [
      {
        id: 'p1',
        authorId: 'kim',
        type: 'photo',
        timestamp: 'Just now',
        createdAt: yesterday,
        isOlder: false,
        replies: [],
        videoReplies: [{ id: 'vr1', authorId: 'kim', timestamp: 'Just now', createdAt: yesterday }],
      },
    ] as never;

    const updated = freshPosts(posts, nextMorning);
    expect(updated[0].isOlder).toBe(true);
    expect(updated[0].timestamp).toBe('12h ago');
    expect(updated[0].videoReplies?.[0].timestamp).toBe('12h ago');
  });
});
