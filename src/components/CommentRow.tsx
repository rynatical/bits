import React from 'react';
import { frame, motion, useIsPresent, useReducedMotion } from 'framer-motion';
import { MoreHorizontal } from 'lucide-react';
import { Friend, Reply } from '../types';
import { splitAtHandles } from '../utils/mentions';
import { AudioBubble } from './AudioBubble';
import { Avatar } from './Avatar';
import { AutoplayGif } from './GifKeyboardDrawer';
import { ReplyLabel } from './ReplyLabel';

interface CommentRowProps {
  comment: Reply;
  friendsMap: Record<string, Friend>;
  /** One step further in, below the comment that started the conversation */
  nested: boolean;
  /** Marked for a moment, after leading somebody here */
  lit: boolean;
  onSelectFriend: (friendId: string) => void;
  onReply: () => void;
  onShowOriginal: (commentId: string) => void;
  /** Only your own comments have a menu. */
  onOpenMenu?: () => void;
  /** While this row opens or closes its gap */
  onMove: () => void;
}

interface ListRowProps {
  'data-row'?: string;
  'data-lit'?: boolean;
  /** While this row opens or closes its gap */
  onMove: () => void;
  children: React.ReactNode;
}

/** Whatever lies in the list of comments. All that goes at the same moment closes its gap in the same time. */
export const ListRow: React.FC<ListRowProps> = ({ onMove, children, ...data }) => {
  const calm = useReducedMotion();
  const isPresent = useIsPresent();
  return (
    <motion.div
      {...data}
      data-exiting={isPresent ? undefined : ''}
      initial={calm ? { opacity: 0 } : { opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={calm ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, height: 0 }}
      transition={{ duration: 0.22, ease: 'easeOut' }}
      onUpdate={() => frame.postRender(onMove)}
      className={isPresent ? '' : 'overflow-hidden'}
    >
      {children}
    </motion.div>
  );
};

/*
 * Every touch area is 44 px high or close to it. Nothing moves for that: they reach over what is around them
 * (z-[1]). Where two of them meet the lower one wins, and a recording or a mention wins over both (z-[2]).
 */

/**
 * One comment. Every part has its place: picture, name, time, whom it answers, what it says, Reply.
 * A part that is missing leaves no gap, and none moves what is above it, whatever kind it is.
 */
export const CommentRow: React.FC<CommentRowProps> = ({
  comment,
  friendsMap,
  nested,
  lit,
  onSelectFriend,
  onReply,
  onShowOriginal,
  onOpenMenu,
  onMove,
}) => {
  const author = friendsMap[comment.authorId];
  if (!author) return null;

  return (
    <ListRow data-row={comment.id} data-lit={lit || undefined} onMove={onMove}>
      <div className={nested ? 'ml-9 pl-3 border-l border-[var(--separator)]' : ''}>
        <div
          className={`relative isolate flex items-start gap-2.5 pb-3.5 before:pointer-events-none before:absolute before:-inset-x-2 before:-top-1.5 before:bottom-1.5 before:rounded-[14px] before:transition-colors before:duration-500 ${
            lit ? 'before:bg-[var(--warm-tint)]' : 'before:bg-transparent'
          }`}
        >
          <button
            type="button"
            aria-label={`View ${author.name}`}
            onClick={() => onSelectFriend(author.id)}
            className="relative after:absolute after:top-0 after:left-1/2 after:size-11 after:-translate-x-1/2 shrink-0 rounded-full cursor-pointer transition-transform active:scale-90"
          >
            <Avatar friend={author} size={nested ? 'xs' : 'sm'} />
          </button>
          <div className="relative flex-1 min-w-0">
            <div className="flex items-start">
              <div className="flex-1 min-w-0 flex flex-wrap items-baseline gap-x-1.5">
                <span className="max-w-full inline-flex items-baseline gap-1.5">
                  <button
                    type="button"
                    onClick={() => onSelectFriend(author.id)}
                    className="relative z-[1] after:absolute after:left-0 after:top-0 after:-bottom-6 after:w-full after:min-w-11 min-w-0 text-[13.5px] leading-5 font-semibold text-[var(--label-primary)] cursor-pointer"
                  >
                    <span className="block truncate">{author.isYou ? 'You' : author.firstName}</span>
                  </button>
                  <span className="shrink-0 text-[12px] leading-5 text-[var(--label-secondary)]">
                    {comment.timestamp}
                  </span>
                </span>
                <ReplyLabel replyTo={comment.replyTo} friendsMap={friendsMap} onShowOriginal={onShowOriginal} />
              </div>
              <div data-testid="comment-menu-place" className="w-8 h-5 shrink-0">
                {onOpenMenu && (
                  <button
                    type="button"
                    aria-label="Comment options"
                    onClick={onOpenMenu}
                    className="tap-area w-8 h-5 flex items-center justify-center text-[var(--label-secondary)] cursor-pointer"
                  >
                    <MoreHorizontal className="w-4 h-4" aria-hidden />
                  </button>
                )}
              </div>
            </div>

            <div data-testid="comment-content" className="mt-1 flex">
              <Content comment={comment} friendsMap={friendsMap} onSelectFriend={onSelectFriend} />
            </div>

            <div className="mt-1 flex">
              <button
                type="button"
                onClick={onReply}
                className={`relative z-[1] after:absolute after:left-0 after:-inset-y-3.5 ${
                  comment.type === 'audio' ? 'after:-right-44' : 'after:-right-4' // past the end of the recording
                } text-[12px] leading-4 font-semibold text-[var(--label-secondary)] hover:text-[var(--label-primary)] cursor-pointer`}
              >
                Reply
              </button>
            </div>
          </div>
        </div>
      </div>
    </ListRow>
  );
};

const Content: React.FC<Pick<CommentRowProps, 'comment' | 'friendsMap' | 'onSelectFriend'>> = ({
  comment,
  friendsMap,
  onSelectFriend,
}) => {
  if (comment.type === 'gif' && comment.gif) {
    return (
      <div className="w-full max-w-[210px]">
        <AutoplayGif gif={comment.gif} className="w-full" />
      </div>
    );
  }
  if (comment.type === 'audio' && comment.audioUrl) {
    return (
      <div className="relative z-[2]">
        <AudioBubble
          audioUrl={comment.audioUrl}
          durationSec={comment.audioDurationSec ?? 1}
          bars={comment.audioBars}
          compact
        />
      </div>
    );
  }
  if (comment.type === 'audio') {
    return <p className="text-[14.5px] leading-5 text-[var(--label-secondary)]">This recording is not available.</p>;
  }
  return (
    <p className="min-w-0 text-[14.5px] leading-5 text-[var(--label-primary)] whitespace-pre-line break-words">
      {withMentions(comment.text ?? '', friendsMap, onSelectFriend)}
    </p>
  );
};

/** Turns "@handle" of somebody you know into a way to their profile. */
function withMentions(text: string, friendsMap: Record<string, Friend>, onSelectFriend: (id: string) => void) {
  return splitAtHandles(text).map((part, i) => {
    const friend = part.handle && Object.values(friendsMap).find((f) => f.handle.toLowerCase() === part.handle);
    if (!friend) return <React.Fragment key={i}>{part.text}</React.Fragment>;
    return (
      <button
        key={i}
        type="button"
        onClick={() => onSelectFriend(friend.id)}
        className="relative z-[2] font-semibold text-[var(--warm-accent)] cursor-pointer"
      >
        {part.text}
      </button>
    );
  });
}
