import { DailyPrompt, FeedPost } from '../types';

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
function freshList<T extends Dated>(list: T[], inside: (item: T) => T = (item) => item): T[] {
  const next = list.map((item) => {
    const timestamp = item.createdAt === undefined ? item.timestamp : timeAgo(item.createdAt);
    const fresh = inside(item);
    return timestamp === item.timestamp ? fresh : { ...fresh, timestamp };
  });
  return next.some((item, i) => item !== list[i]) ? next : list;
}

// A list inside may be missing from another version's answer: turning a clock must not take the app down
export const freshPosts = (posts: FeedPost[]): FeedPost[] =>
  freshList(posts, (post) => {
    const replies = post.replies && freshList(post.replies);
    return replies === post.replies ? post : { ...post, replies };
  });

export function freshPrompt(prompt: DailyPrompt | null): DailyPrompt | null {
  if (!prompt) return prompt;
  const responses = freshList(prompt.responses, (answer) => {
    const visualReplies = answer.visualReplies && freshList(answer.visualReplies);
    return visualReplies === answer.visualReplies ? answer : { ...answer, visualReplies };
  });
  return responses === prompt.responses ? prompt : { ...prompt, responses };
}
