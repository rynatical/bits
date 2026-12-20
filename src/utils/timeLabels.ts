import { DailyPrompt, FeedPost } from '../types';

/** Local midnight at the start of `now`'s calendar day. */
export function startOfToday(now = Date.now()): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** True when `at` falls before today's local midnight (yesterday or earlier). */
export function isFromEarlierDay(at: number, now = Date.now()): boolean {
  return at < startOfToday(now);
}

/** Whether a post belongs below "You're all caught up" in the viewer's local day. */
export function isPostOlder(post: { createdAt?: number; isOlder?: boolean }, now = Date.now()): boolean {
  return post.createdAt !== undefined ? isFromEarlierDay(post.createdAt, now) : Boolean(post.isOlder);
}

/** The same wording as the server's relativeTimeLabel: its labels are only right at the moment they are sent. */
export function timeAgo(at: number, now = Date.now()): string {
  const sec = Math.max(0, Math.floor((now - at) / 1000));
  if (sec < 60) return 'Just now';
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  const days = Math.floor(sec / 86400);
  return days === 1 ? 'Yesterday' : `${days}d ago`;
}

interface Dated {
  timestamp: string;
  createdAt?: number;
}

/** Returns the very same list when no label changed, so nothing is drawn again. */
function freshList<T extends Dated>(list: T[], inside: (item: T) => T = (item) => item, now = Date.now()): T[] {
  const next = list.map((item) => {
    const timestamp = item.createdAt === undefined ? item.timestamp : timeAgo(item.createdAt, now);
    const fresh = inside(item);
    return timestamp === item.timestamp ? fresh : { ...fresh, timestamp };
  });
  return next.some((item, i) => item !== list[i]) ? next : list;
}

// A list inside may be missing from another version's answer: turning a clock must not take the app down
export const freshPosts = (posts: FeedPost[], now = Date.now()): FeedPost[] =>
  freshList(
    posts,
    (post) => {
      const replies = post.replies && freshList(post.replies, undefined, now);
      const videoReplies = post.videoReplies && freshList(post.videoReplies, undefined, now);
      let next = post;
      if (replies !== post.replies) next = { ...next, replies };
      if (videoReplies !== post.videoReplies) next = { ...next, videoReplies };
      if (post.createdAt !== undefined && post.isOlder !== undefined) {
        const isOlder = isFromEarlierDay(post.createdAt, now);
        if (isOlder !== post.isOlder) next = { ...next, isOlder };
      }
      return next;
    },
    now
  );

export function freshPrompt(prompt: DailyPrompt | null, now = Date.now()): DailyPrompt | null {
  if (!prompt) return prompt;
  const responses = freshList(
    prompt.responses,
    (answer) => {
      const visualReplies = answer.visualReplies && freshList(answer.visualReplies, undefined, now);
      return visualReplies === answer.visualReplies ? answer : { ...answer, visualReplies };
    },
    now
  );
  return responses === prompt.responses ? prompt : { ...prompt, responses };
}
