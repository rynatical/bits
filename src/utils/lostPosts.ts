import { bitsApi, BitsApiError } from '../api/client';
import { SentPost } from '../types';
import { isUnclear } from './attempt';
import { plainError } from './plainError';
import { attemptOf, Changed, SendJob, WentBack } from './useSend';

interface NewPost extends Record<string, unknown> {
  type: string;
  text?: string;
  caption?: string;
  replyingToPostId?: string;
}

/** An earlier version that went out although its answer got lost. */
export interface AlreadyOut {
  name: 'Talk' | 'photo' | 'video' | 'reply';
  changed: Exclude<Changed, 'nothing'>;
  wordsThen: string;
  wordsNow: string;
}

/**
 * words: that one gets the new words. instead: it is deleted, and this one is sent. leave: it stays, and this
 * one is not sent. back: nothing yet, the person goes on with what they were making.
 */
export type WhatToDo = 'words' | 'instead' | 'leave' | 'back';
export type AskWhatToDo = (out: AlreadyOut) => Promise<WhatToDo>;

export interface Settled<T> {
  item: T;
  /** Not there when it went out just now, or before without having been changed since */
  choice?: Exclude<WhatToDo, 'back'>;
  /** The one whose place it took */
  deletedId?: string;
}

/** Goes with what went wrong once it has left the phone: from then on "not posted" would be a guess. */
export function mayBePosted(err: unknown): never {
  if (!isUnclear(err)) throw err;
  throw new BitsApiError(`${plainError(err)} It may already be posted. Trying again never posts it twice.`, 0);
}

/**
 * Sends something once, however often it is tried and changed in between. When an earlier version turns out to
 * be there already, the person chooses what becomes of it.
 */
export async function sendOnce<T extends { id: string }>(
  job: SendJob,
  ask: AskWhatToDo,
  how: {
    name: AlreadyOut['name'];
    /** `sentAs` is the version the server had already */
    create: () => Promise<{ item: T; sentAs?: string }>;
    remove: (id: string) => Promise<unknown>;
    words?: { of: (item: T) => string; now: string; change: (id: string) => Promise<T> };
  }
): Promise<Settled<T>> {
  const { item, sentAs = job.clientId } = await how.create();
  const changed = job.changedSince(sentAs);
  const wordsNow = how.words?.now ?? '';
  const wordsThen = how.words?.of(item) ?? '';
  if (changed === 'nothing' || (changed === 'words' && wordsThen === wordsNow)) return { item };

  const choice = await ask({ name: how.name, changed, wordsThen, wordsNow });
  if (choice === 'back') throw new WentBack();
  if (choice === 'leave') return { item, choice };
  if (choice === 'words') return { item: await how.words!.change(item.id), choice };
  await how.remove(item.id).catch((err: unknown) => {
    if (!(err instanceof BitsApiError && err.status === 404)) throw err; // gone already: fine
  });
  return { ...(await sendOnce(job, ask, how)), choice, deletedId: item.id };
}

/**
 * Trying again settles whether a post is out. Somebody who throws it away instead still has to hear that it was
 * posted after all, because only they can delete it.
 */
export class LostPosts {
  private latest: string | null = null;
  private givenUp: string[] = [];

  async create(post: NewPost, job: SendJob, ask: AskWhatToDo): Promise<Settled<SentPost>> {
    const attempt = attemptOf(job.clientId);
    if (this.latest && this.latest !== attempt) this.giveUp();
    const isTalk = post.type === 'discussion';
    const now = wordsOf(post);
    return sendOnce(job, ask, {
      name: isTalk ? 'Talk' : post.type === 'photo' ? 'photo' : 'video',
      create: async () => {
        try {
          const { post: item, sentAs } = await bitsApi.createPost({ ...post, clientId: job.clientId }, job.signal);
          this.latest = null;
          return { item, sentAs };
        } catch (err) {
          if (post.replyingToPostId && err instanceof BitsApiError && (err.status === 403 || err.status === 404)) {
            throw new BitsApiError('This post is gone.', 410); // the one it replies to
          }
          if (isUnclear(err)) this.latest = attempt;
          return mayBePosted(err);
        }
      },
      remove: bitsApi.deletePost,
      words: {
        of: wordsOf,
        now,
        change: async (id) => (await bitsApi.editPost(id, isTalk ? { text: now } : { caption: now })).post,
      },
    });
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

  /** Asks the server which of them went out. Rejects without a connection, and then still has to ask. */
  async look(): Promise<SentPost[]> {
    const lost = this.givenUp;
    const found = await Promise.all(lost.map((attempt) => bitsApi.getSentPost(attempt)));
    const asked = lost.map((attempt) => this.givenUp.includes(attempt)); // not signed out meanwhile
    this.givenUp = this.givenUp.filter((attempt) => !lost.includes(attempt));
    return found.flatMap(({ post }, i) => (asked[i] && post ? post : []));
  }
}

const wordsOf = (post: { text?: string; caption?: string }) => (post.text ?? post.caption ?? '').trim();
