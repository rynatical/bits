import React from 'react';
import { Friend, Reply } from '../types';

interface ReplyLabelProps {
  replyTo: Reply['replyTo'];
  friendsMap: Record<string, Friend>;
  /** Scrolls to the comment being answered and lights it up for a moment */
  onShowOriginal: (commentId: string) => void;
}

/** Goes behind the name: "Ben replying to Maya". Somebody outside your circle is only ever "someone". */
export const ReplyLabel: React.FC<ReplyLabelProps> = ({ replyTo, friendsMap, onShowOriginal }) => {
  if (!replyTo) return null;
  const person = replyTo.kind === 'visible' ? friendsMap[replyTo.authorId] : undefined;
  if (replyTo.kind !== 'visible' || !person) {
    return (
      <span className="max-w-full truncate text-[12px] leading-5 text-[var(--label-secondary)]">
        {replyTo.kind === 'deleted' ? 'replying to a deleted comment' : 'replying to someone'}
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={() => onShowOriginal(replyTo.commentId)}
      className="relative z-[1] after:absolute after:-inset-x-1 after:top-0 after:-bottom-6 max-w-full text-[12px] leading-5 text-[var(--label-secondary)] cursor-pointer"
    >
      <span className="block truncate">
        replying to{' '}
        <span className="font-semibold text-[var(--label-primary)]">{person.isYou ? 'you' : person.firstName}</span>
      </span>
    </button>
  );
};
