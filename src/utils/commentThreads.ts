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
