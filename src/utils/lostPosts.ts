import { bitsApi, BitsApiError } from '../api/client';
import { SentPost } from '../types';
import { isUnclear } from './attempt';
import { plainError } from './plainError';

interface NewPost extends Record<string, unknown> {
  clientId: string;
  type: string;
  text?: string;
  caption?: string;
  replyingToPostId?: string;
}

/** A post whose answer got lost: friends see it or they don't. */
interface Lost {
  clientId: string;
  type: string;
  words: string;
  /** What was in the feed before, so an older post with the same words is not taken for it */
  before: Set<string>;
}

/** Goes with what went wrong once it has left the phone: from then on "not posted" would be a guess. */
export function mayBePosted(err: unknown): never {
  if (!isUnclear(err)) throw err;
  throw new BitsApiError(`${plainError(err)} It may already be posted. Trying again never posts it twice.`, 0);
}

/**
 * Trying again settles whether a post is out. Somebody who throws it away or changes it instead still has to
 * hear that it was posted after all, because only they can delete it.
 */
export class LostPosts {
  private latest: Lost | null = null;
  private givenUp: Lost[] = [];

  async create(post: NewPost, feed: SentPost[]): Promise<{ post: SentPost }> {
    const { clientId, type } = post;
    if (this.latest && this.latest.clientId !== clientId) this.giveUp();
    try {
      const sent = await bitsApi.createPost(post);
      this.latest = null;
      return sent;
    } catch (err) {
      if (post.replyingToPostId && err instanceof BitsApiError && (err.status === 403 || err.status === 404)) {
        throw new BitsApiError("The bit you're replying to isn't available any more, so your video wasn't posted.", 410);
      }
      if (isUnclear(err)) {
        this.latest ??= { clientId, type, words: wordsOf(post), before: new Set(feed.map((p) => p.id)) };
      }
      return mayBePosted(err);
    }
  }

  giveUp() {
    if (this.latest) this.givenUp.push(this.latest);
    this.latest = null;
  }

  hasQuestions = () => this.givenUp.length > 0;

  clear() {
    this.latest = null;
    this.givenUp = [];
  }

  /** Looks for them among the newest posts. Rejects without a connection, and then still has to look. */
  async look(me: string, newest: () => Promise<{ posts: SentPost[] }>): Promise<SentPost[]> {
    const lost = this.givenUp;
    if (lost.length === 0) return [];
    const { posts } = await newest();
    const asked = lost.filter((l) => this.givenUp.includes(l)); // not signed out meanwhile
    this.givenUp = this.givenUp.filter((l) => !lost.includes(l));
    return asked.flatMap(
      ({ type, words, before }) =>
        posts.find((p) => p.authorId === me && p.type === type && wordsOf(p) === words && !before.has(p.id)) ?? []
    );
  }
}

const wordsOf = (post: { text?: string; caption?: string }) => (post.text ?? post.caption ?? '').trim();
