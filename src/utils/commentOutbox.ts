import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { bitsApi, BitsApiError } from '../api/client';
import { CommentGif, Reply } from '../types';
import { draftKeys, getDraft, setDraft } from './drafts';
import { plainError } from './plainError';
import { uploadLocalMediaIfNeeded } from './uploadMedia';
import { newClientId, SendState } from './useSend';

/** The comment being answered. The name is the one on the screen. */
export interface Answered {
  commentId: string;
  displayName: string;
}

export type CommentContent =
  | { type: 'text'; text: string }
  | { type: 'gif'; gif: CommentGif }
  /** Without its sound once the app was closed: a recording is only kept while bits is open */
  | { type: 'audio'; audioUrl?: string; audioDurationSec: number; audioBars: number[] };

export interface Outgoing {
  content: CommentContent;
  /** idle: it is there, but nobody has sent it yet */
  status: SendState;
  attempt?: {
    /** What is sent, and what it answers. Anything else is a comment of its own. */
    what: string;
    /** The same for every try, so the server never keeps two */
    clientId: string;
    answers?: string;
    /** Your comments that were there before, so that one of them is not taken for this one. Missing until known. */
    before?: string[];
  };
  /** It left the phone and no answer came back, so it may be posted or not */
  uncertain?: boolean;
  /** Thrown away, but perhaps already posted */
  discarded?: boolean;
  /** It failed where nobody could see it */
  untold?: boolean;
  /** From before the app was closed, and not looked into yet */
  restored?: boolean;
  audioKey?: string;
}

/** What somebody has not posted yet under one post. */
export interface Unsent {
  text: string;
  answers: Answered | null;
  /** The text on its way, or what became of it */
  words: Outgoing | null;
  /** A recording or a GIF */
  extra: Outgoing | null;
}
type Part = 'words' | 'extra';
const PARTS: Part[] = ['words', 'extra'];

const NOTHING: Unsent = { text: '', answers: null, words: null, extra: null };
const isEmpty = (u: Unsent) => !u.text && !u.answers && !u.words && !u.extra;
const KEY = 'comment:';

export interface Notice {
  id: string;
  text: string;
  /** Where "Open" leads, if there is anything to open */
  postId?: string;
}

type Outcome = { posted: Reply } | { error: unknown; uncertain: boolean };
interface Job {
  stop: AbortController;
  outcome: Promise<Outcome>;
}

/** What the rest of the app does when something happens to a comment. */
export interface OutboxEvents {
  /** The comments as they are now */
  listed: (postId: string, comments: Reply[]) => void;
  posted: (postId: string, comment: Reply, about: { name: string; standsAlone: boolean }) => void;
  deleted: (postId: string, commentId: string) => void;
  /** The post is deleted, or not for you any more. Leads to `postGone`. */
  gone: (postId: string) => void;
}

const NAMES = { text: 'comment', gif: 'GIF', audio: 'voice comment' } as const;
const nameOf = (o: Outgoing) => NAMES[o.content.type];
const ANSWERED_GONE = "The comment you're replying to isn't there any more.";
const RECORDING_GONE = "Your voice comment wasn't posted. bits only keeps a recording while it is open.";
const ANSWER_WITHIN_MS = 20_000;

class AnsweredGone extends Error {}

const isGone = (err: unknown) => err instanceof BitsApiError && (err.status === 403 || err.status === 404);
/** Only an answer from bits itself says for certain that nothing was posted. */
const isUnclear = (err: unknown) => !(err instanceof BitsApiError) || err.status === 0 || err.status >= 500;
const pause = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/** On a dead line a request can hang for minutes. */
const inTime = <T>(request: Promise<T>): Promise<T> =>
  Promise.race([request, pause(ANSWER_WITHIN_MS).then(() => Promise.reject(new TypeError('No answer')))]);

const sameContent = (a: CommentContent, b: Reply) =>
  a.type === b.type &&
  (a.type === 'text'
    ? a.text === b.text
    : a.type === 'gif'
      ? a.gif.id === b.gif?.id
      : a.audioDurationSec === b.audioDurationSec && JSON.stringify(a.audioBars) === JSON.stringify(b.audioBars));

/**
 * Everything written or recorded under a post until it is posted: typed words, a recording, a GIF. It lives
 * outside the sheet, so sending goes on when the sheet closes, and what failed is still there later.
 * It never says that something was posted, or was not, before it knows.
 */
export class CommentOutbox {
  events: OutboxEvents | null = null;
  private me = '';
  private byPost = new Map<string, Unsent>();
  private jobs = new Map<string, Job>();
  /** Your own comments under each post, as last seen */
  private mine = new Map<string, string[]>();
  private notes: Notice[] = [];
  private noticeNow: Notice | null = null;
  private openPostId: string | null = null;
  private checking = false;
  /** Posts with something from before the app was closed. They may be gone since. */
  private unseen = new Set<string>();
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  of = (postId: string): Unsent => this.byPost.get(postId) ?? NOTHING;
  notice = (): Notice | null => this.noticeNow;

  /** Somebody signed in, or the app starts: brings back what they had not posted. */
  open(me: string) {
    if (this.me === me) return;
    this.clear();
    this.me = me;
    for (const key of draftKeys().filter((k) => k.startsWith(KEY))) {
      const { text, answers, words, extra } = { ...NOTHING, ...(getDraft(key) as Partial<Unsent>) };
      this.byPost.set(key.slice(KEY.length), { text, answers, words: restore(words), extra: restore(extra) });
    }
    this.unseen = new Set(this.byPost.keys());
    this.changed();
  }

  /** Signed out: nothing is sent any further, and nothing stays. The drafts on the phone are cleared with it. */
  clear() {
    for (const job of this.jobs.values()) job.stop.abort();
    for (const unsent of this.byPost.values()) release(unsent.extra);
    this.me = '';
    this.byPost = new Map();
    this.jobs = new Map();
    this.mine = new Map();
    this.notes = [];
    this.unseen = new Set();
    this.changed();
  }

  write(postId: string, next: string | ((text: string) => string)) {
    const now = this.of(postId);
    const text = typeof next === 'string' ? next : next(now.text);
    const givenUp = !text.trim() && !this.isSending(postId, 'words'); // an empty field has nothing to try again
    this.update(postId, { text, words: givenUp ? null : now.words });
  }

  answer(postId: string, answers: Answered | null) {
    this.update(postId, { answers });
  }

  /** A recording or a GIF, shown above the field. It is not sent by that. */
  attach(postId: string, content: CommentContent) {
    release(this.of(postId).extra);
    this.update(postId, { extra: { content, status: { kind: 'idle' } } });
  }

  isSending(postId: string, part: Part) {
    return this.jobs.has(`${postId} ${part}`);
  }

  /** `onItsOwn`: without the comment it was meant to answer, because that one is gone. */
  async send(postId: string, part: Part, onItsOwn = false): Promise<void> {
    if (this.isSending(postId, part)) return;
    if (onItsOwn) this.update(postId, { answers: null });
    const now = this.of(postId);
    const content: CommentContent | undefined =
      part === 'words' ? { type: 'text', text: now.text.trim() } : now.extra?.content;
    if (!content || (content.type === 'text' && !content.text)) return;

    const answers = now.answers?.commentId;
    const what = JSON.stringify([content, answers]);
    const last = now[part]?.attempt;
    const attempt =
      last?.what === what ? last : { what, clientId: newClientId(), answers, before: this.mine.get(postId) };
    const outgoing: Outgoing = {
      content,
      attempt,
      audioKey: now[part]?.audioKey,
      status: { kind: 'sending', progress: null },
    };
    this.update(postId, { [part]: outgoing });
    const job = this.start(postId, part, outgoing);
    const outcome = await job.outcome;
    if (this.jobs.get(`${postId} ${part}`) !== job) return; // signed out, or the post is gone
    this.jobs.delete(`${postId} ${part}`);
    if (this.of(postId)[part]?.discarded) return; // `discard` goes on from here
    this.settle(postId, part, outcome);
  }

  /**
   * Throws a recording or a GIF away, also while it is being sent. If it was already posted it is deleted,
   * and only then it counts as discarded.
   */
  async discard(postId: string, byItself = false): Promise<void> {
    const { extra } = this.of(postId);
    if (!extra) return;
    const job = this.jobs.get(`${postId} extra`);
    if (!job && !extra.uncertain) {
      release(extra);
      this.update(postId, { extra: null });
      return;
    }
    if (extra.discarded && extra.status.kind === 'sending') return; // already at it
    const going: Outgoing = { ...extra, discarded: true, uncertain: true, status: { kind: 'sending', progress: null } };
    this.update(postId, { extra: going });
    job?.stop.abort();
    const outcome = job ? await job.outcome : await this.lookFor(postId, going, new TypeError('unknown'));
    const current = () => this.of(postId).extra;
    if (!current()?.discarded) return; // signed out, or the post is gone

    const failed = (message: string) =>
      this.update(postId, {
        extra: {
          ...going,
          status: { kind: 'failed', message, final: false },
          untold: byItself ? extra.untold : this.openPostId !== postId,
        },
      });
    if ('posted' in outcome) {
      const commentId = outcome.posted.id;
      try {
        await bitsApi.deleteComment(postId, commentId);
      } catch (err) {
        if (!isGone(err)) return failed(`We couldn't delete your ${nameOf(going)}. It may still be posted.`);
      }
      this.events?.deleted(postId, commentId);
    } else if (outcome.uncertain) {
      return failed(`No connection, so we couldn't check. Your ${nameOf(going)} may still be posted.`);
    }
    release(extra);
    this.update(postId, { extra: null });
  }

  /** Asks the server about everything nobody knows the end of. Called whenever there is a connection. */
  async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      for (const postId of [...this.byPost.keys()]) {
        for (const part of PARTS) {
          const asked = this.of(postId)[part];
          if (!asked || !(asked.uncertain || asked.restored) || this.isSending(postId, part)) continue;
          if (asked.discarded) {
            await this.discard(postId, true);
            continue;
          }
          const outcome = await this.lookFor(postId, asked, null);
          if (this.of(postId)[part] === asked) this.settle(postId, part, outcome);
        }
      }
      for (const postId of this.unseen) {
        await this.load(postId).catch((err: unknown) => {
          if (!isGone(err)) throw err;
          this.events?.gone(postId);
        });
      }
    } catch {
      // No connection: the next time will tell
    } finally {
      this.checking = false;
    }
  }
  hasQuestions = () =>
    this.unseen.size > 0 ||
    [...this.byPost.values()].some((u) => PARTS.some((part) => u[part]?.uncertain || u[part]?.restored));

  /** The comments of a post were loaded: something nobody was sure about may be among them. */
  saw(postId: string, comments: Reply[]) {
    this.unseen.delete(postId);
    this.mine.set(postId, comments.filter((c) => c.authorId === this.me).map((c) => c.id));
    for (const part of PARTS) {
      const outgoing = this.of(postId)[part];
      if (!outgoing?.uncertain || outgoing.discarded || this.isSending(postId, part)) continue;
      const own = this.findIn(comments, outgoing);
      if (own) this.settle(postId, part, { posted: own });
    }
  }

  /** The comments on the screen. What goes wrong there needs no message. */
  look(postId: string | null) {
    const before = this.openPostId;
    this.openPostId = postId;
    if (postId !== null) this.told(postId);
    if (before === null || before === postId) return;
    const { text, words, extra } = this.of(before);
    if (!text.trim() && !words && !extra) this.update(before, NOTHING); // "Reply" was tapped, and nothing written
  }

  dismiss(notice: Notice) {
    this.notes = this.notes.filter((n) => n !== notice);
    if (notice.postId) this.told(notice.postId);
    this.changed();
  }

  /** Nothing can be posted there any more. `quietly`: it was you who deleted it. */
  postGone(postId: string, quietly = false) {
    this.unseen.delete(postId);
    const unsent = this.byPost.get(postId);
    if (!unsent) return;
    for (const part of PARTS) {
      this.jobs.get(`${postId} ${part}`)?.stop.abort();
      this.jobs.delete(`${postId} ${part}`);
    }
    const last = unsent.extra ?? unsent.words;
    const name = last ? nameOf(last) : 'comment';
    if (!quietly && (last || unsent.text.trim()) && !last?.discarded) {
      this.note(`That post isn't available any more, so your ${name} wasn't posted.`);
    }
    release(unsent.extra);
    this.update(postId, NOTHING);
  }

  /** A recording that would be lost if the app closed now. */
  hasRecording = () => [...this.byPost.values()].some(({ extra }) => extra?.content.type === 'audio' && !extra.discarded);

  /** The app is about to close, and they know. */
  forgetRecordings() {
    for (const [postId, { extra }] of this.byPost) {
      if (extra?.content.type === 'audio' && !extra.uncertain) this.update(postId, { extra: null });
    }
  }

  /** How many posts have something under them that is not posted */
  count = () => [...this.byPost.values()].filter((u) => u.text.trim() || u.words || u.extra).length;

  private start(postId: string, part: Part, outgoing: Outgoing): Job {
    const stop = new AbortController();
    const job: Job = { stop, outcome: this.deliver(postId, part, outgoing, stop.signal) };
    this.jobs.set(`${postId} ${part}`, job);
    return job;
  }

  private async deliver(postId: string, part: Part, outgoing: Outgoing, signal: AbortSignal): Promise<Outcome> {
    const { content } = outgoing;
    let attempt = outgoing.attempt!;
    const change = (next: Partial<Outgoing>) => {
      const now = this.of(postId)[part];
      if (now && now.attempt?.clientId === attempt.clientId) this.update(postId, { [part]: { ...now, ...next } });
    };
    let hasLeft = false;
    try {
      let { audioKey } = outgoing;
      if (content.type === 'audio' && !audioKey) {
        const onProgress = (progress: number) => !signal.aborted && change({ status: { kind: 'sending', progress } });
        audioKey = (await uploadLocalMediaIfNeeded(content.audioUrl, 'audio', undefined, onProgress, signal)).mediaKey;
        change({ audioKey });
      }
      if (attempt.answers || !attempt.before) {
        const there = await this.load(postId);
        if (attempt.answers && !there.some((c) => c.id === attempt.answers)) throw new AnsweredGone(ANSWERED_GONE);
        attempt = { ...attempt, before: attempt.before ?? this.mine.get(postId) };
        change({ attempt });
      }
      if (signal.aborted) throw new TypeError('Stopped');
      hasLeft = true;
      change({ uncertain: true });
      const { comment } = await inTime(
        bitsApi.addComment(postId, {
          type: content.type,
          text: content.type === 'text' ? content.text : undefined,
          gif: content.type === 'gif' ? content.gif : undefined,
          audioKey,
          audioDurationSec: content.type === 'audio' ? content.audioDurationSec : undefined,
          audioBars: content.type === 'audio' ? content.audioBars : undefined,
          replyToCommentId: attempt.answers,
          clientId: attempt.clientId,
        })
      );
      return { posted: comment };
    } catch (error) {
      if (!hasLeft || !isUnclear(error)) return { error, uncertain: false };
      await pause(1000); // it may still be on its way
      return this.lookFor(postId, { ...outgoing, attempt }, error);
    }
  }

  private async load(postId: string): Promise<Reply[]> {
    const { comments } = await inTime(bitsApi.getComments(postId));
    this.saw(postId, comments);
    this.events?.listed(postId, comments);
    return comments;
  }

  private findIn = (comments: Reply[], { content, attempt }: Outgoing) =>
    comments.find(
      (c) => c.authorId === this.me && !attempt?.before?.includes(c.id) && sameContent(content, c)
    );

  /** Whether it was posted. `error` is what went wrong before, for the case that it was not. */
  private async lookFor(postId: string, outgoing: Outgoing, error: unknown): Promise<Outcome> {
    try {
      const own = this.findIn(await this.load(postId), outgoing);
      return own ? { posted: own } : { error, uncertain: false };
    } catch (err) {
      return isGone(err) ? { error: err, uncertain: false } : { error: error ?? err, uncertain: true };
    }
  }

  private settle(postId: string, part: Part, outcome: Outcome) {
    const now = this.of(postId);
    const outgoing = now[part];
    if (!outgoing) return;
    const { content, attempt } = outgoing;
    const name = nameOf(outgoing);

    if ('posted' in outcome) {
      release(outgoing);
      this.update(postId, {
        [part]: null,
        answers: now.answers?.commentId === attempt?.answers ? null : now.answers, // unless another one was chosen
        ...(content.type === 'text' && { text: without(now.text, content.text) }),
      });
      const standsAlone = attempt?.answers !== undefined && !outcome.posted.replyTo;
      this.events?.posted(postId, outcome.posted, { name, standsAlone });
      return;
    }

    const { error, uncertain } = outcome;
    if (isGone(error)) {
      this.events?.gone(postId);
      return;
    }
    if (content.type === 'audio' && !content.audioUrl && !uncertain) {
      this.note(RECORDING_GONE);
      this.update(postId, { extra: null });
      return;
    }
    const status: SendState = {
      kind: 'failed',
      message: error ? plainErrorOr(error) : `Your ${name} wasn't posted.`,
      final: false,
      ...(error instanceof AnsweredGone && { retry: 'own' as const }),
    };
    this.update(postId, {
      [part]: {
        ...outgoing,
        status,
        uncertain,
        restored: undefined,
        // Once is enough: what was told, or put away, is not told again
        untold:
          outgoing.restored || outgoing.status.kind === 'sending' ? this.openPostId !== postId : outgoing.untold,
      },
    });
  }

  private note(text: string) {
    this.notes = [...this.notes, { id: newClientId(), text }];
    this.changed();
  }

  private told(postId: string) {
    const now = this.of(postId);
    if (!PARTS.some((part) => now[part]?.untold)) return;
    const seen = (o: Outgoing | null) => o && { ...o, untold: false };
    this.update(postId, { words: seen(now.words), extra: seen(now.extra) });
  }

  private update(postId: string, change: Partial<Unsent>) {
    const next = { ...this.of(postId), ...change };
    if (isEmpty(next)) this.byPost.delete(postId);
    else this.byPost.set(postId, next);
    setDraft(KEY + postId, isEmpty(next) ? undefined : toKeep(next));
    this.changed();
  }

  private changed() {
    const notice = this.notes[0] ?? this.firstUntold();
    if (JSON.stringify(notice) !== JSON.stringify(this.noticeNow)) this.noticeNow = notice;
    for (const listener of this.listeners) listener();
  }

  private firstUntold(): Notice | null {
    for (const [postId, unsent] of this.byPost) {
      for (const part of PARTS) {
        const o = unsent[part];
        if (!o?.untold) continue;
        const verb = o.discarded ? 'may still be posted' : o.uncertain ? 'may not be posted' : "wasn't posted";
        return { id: `${postId} ${part}`, postId, text: `Your ${nameOf(o)} ${verb}.` };
      }
    }
    return null;
  }
}

const plainErrorOr = (error: unknown) => (error instanceof AnsweredGone ? error.message : plainError(error));

/** Takes what was posted out of the field, and leaves what was typed since. */
function without(text: string, posted: string): string {
  const now = text.trimStart();
  if (!now.startsWith(posted)) return text;
  const rest = now.slice(posted.length);
  return rest.trim() ? rest : '';
}

const release = (outgoing: Outgoing | null) => {
  if (outgoing?.content.type === 'audio' && outgoing.content.audioUrl) URL.revokeObjectURL(outgoing.content.audioUrl);
};

/** How it is written down on the phone. A recording stays behind: only that there was one is kept. */
function toKeep({ text, answers, words, extra }: Unsent): Unsent {
  const kept = (o: Outgoing | null): Outgoing | null =>
    o && {
      ...o,
      content: o.content.type === 'audio' ? { ...o.content, audioUrl: undefined } : o.content,
      audioKey: undefined,
    };
  return { text, answers, words: kept(words), extra: kept(extra) };
}

function restore(outgoing: Outgoing | null): Outgoing | null {
  if (!outgoing) return null;
  const { status, uncertain, content } = outgoing;
  return {
    ...outgoing,
    restored: status.kind !== 'failed' || uncertain || content.type === 'audio',
    status:
      status.kind === 'failed'
        ? { ...status, final: status.final || content.type === 'audio' }
        : { kind: 'failed', message: 'bits was closed before this was posted.', final: content.type === 'audio' },
  };
}

/** What is not posted yet under one post, kept up to date. */
export function useUnsent(outbox: CommentOutbox, postId: string): Unsent {
  return useSyncExternalStore(outbox.subscribe, useCallback(() => outbox.of(postId), [outbox, postId]));
}

/** The message about a comment that failed while nobody was looking at it. */
export function useNotice(outbox: CommentOutbox, openPostId: string | null): Notice | null {
  useEffect(() => outbox.look(openPostId), [outbox, openPostId]);
  return useSyncExternalStore(outbox.subscribe, outbox.notice);
}
