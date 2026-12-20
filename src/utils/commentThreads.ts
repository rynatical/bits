import { useMemo, useRef } from 'react';
import { Reply } from '../types';

export interface CommentThread {
  id: string;
  /** In time order. The first one is shown as the top of the conversation, the rest below it. */
  comments: Reply[];
}

/** Puts comments that belong together next to each other, each conversation where its first comment is. */
export function groupComments(comments: Reply[]): CommentThread[] {
  const threads = new Map<string, CommentThread>();
  for (const comment of comments) {
    const id = comment.threadId ?? comment.replyToCommentId ?? comment.id;
    const thread = threads.get(id);
    if (thread) thread.comments.push(comment);
    else threads.set(id, { id, comments: [comment] });
  }
  return [...threads.values()];
}

/**
 * The same, but each conversation keeps the name it had at first. The server calls it something else as
 * soon as its first comment is deleted, and what somebody has unfolded must not fold up because of that.
 */
export function useThreads(comments: Reply[]) {
  const names = useRef(new Map<string, string>()); // of the conversation each comment is in
  const threads = useMemo(
    () =>
      groupComments(comments).map((thread) => {
        const known = thread.comments.find((c) => names.current.has(c.id));
        const id = known ? names.current.get(known.id)! : thread.id;
        for (const c of thread.comments) names.current.set(c.id, id);
        return { ...thread, id };
      }),
    [comments]
  );
  return { threads, threadOf: (commentId: string) => names.current.get(commentId) };
}
