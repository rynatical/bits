import React from 'react';
import { frame, motion, useIsPresent, useReducedMotion } from 'framer-motion';
import { Bookmark, Check, Loader2, MoreHorizontal, Play, Video } from 'lucide-react';
import { Friend, Reply, VideoReplySummary } from '../types';
import { splitAtHandles } from '../utils/mentions';
import { AudioBubble, formatAudioTime } from './AudioBubble';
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
  /** Shown on custom `provider: 'bits'` GIF comments so friends can save them to My GIFs. */
  gifSaveState?: 'idle' | 'saving' | 'saved';
  onSaveGif?: () => void;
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
  gifSaveState,
  onSaveGif,
  onMove,
}) => {
  const author = friendsMap[comment.authorId];
  if (!author) return null;
  const showSaveGif = comment.type === 'gif' && comment.gif?.provider === 'bits' && Boolean(onSaveGif);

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

            <div className="mt-1 flex items-center gap-4">
              <button
                type="button"
                onClick={onReply}
                className={`relative z-[1] after:absolute after:left-0 after:-inset-y-3.5 ${
                  comment.type === 'audio' ? 'after:-right-44' : 'after:-right-2' // past the end of the recording
                } text-[12px] leading-4 font-semibold text-[var(--label-secondary)] hover:text-[var(--label-primary)] cursor-pointer`}
              >
                Reply
              </button>
              {showSaveGif && (
                <button
                  type="button"
                  disabled={gifSaveState === 'saving' || gifSaveState === 'saved'}
                  onClick={onSaveGif}
                  className="relative z-[1] after:absolute after:-inset-x-2 after:-inset-y-3.5 inline-flex items-center gap-1 text-[12px] leading-4 font-semibold text-[var(--warm-accent)] cursor-pointer disabled:cursor-default disabled:opacity-80"
                >
                  {gifSaveState === 'saving' ? (
                    <>
                      <Loader2 className="w-3 h-3 animate-spin" aria-hidden />
                      <span>Saving…</span>
                    </>
                  ) : gifSaveState === 'saved' ? (
                    <>
                      <Check className="w-3 h-3" aria-hidden />
                      <span>Saved</span>
                    </>
                  ) : (
                    <>
                      <Bookmark className="w-3 h-3" aria-hidden />
                      <span>Save GIF</span>
                    </>
                  )}
                </button>
              )}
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

export interface VideoReplyRowProps {
  videoReply: VideoReplySummary;
  friendsMap: Record<string, Friend>;
  onSelectFriend: (friendId: string) => void;
  onOpenVideoReply?: (postId: string) => void;
  onMove: () => void;
}

/** A circle-visible video reply shown inline inside the original post's Comments list. */
export const VideoReplyRow: React.FC<VideoReplyRowProps> = ({
  videoReply,
  friendsMap,
  onSelectFriend,
  onOpenVideoReply,
  onMove,
}) => {
  const author = friendsMap[videoReply.authorId];
  if (!author) return null;
  const poster = videoReply.mediaUrl ?? videoReply.proxyDataUrl;
  const who = author.isYou ? 'You' : author.firstName;

  return (
    <ListRow data-row={`video-reply-${videoReply.id}`} onMove={onMove}>
      <div className="relative isolate flex items-start gap-2.5 pb-4">
        <button
          type="button"
          aria-label={`View ${author.name}`}
          onClick={() => onSelectFriend(author.id)}
          className="relative after:absolute after:top-0 after:left-1/2 after:size-11 after:-translate-x-1/2 shrink-0 rounded-full cursor-pointer transition-transform active:scale-90"
        >
          <Avatar friend={author} size="sm" />
        </button>

        <div className="relative flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <button
              type="button"
              onClick={() => onSelectFriend(author.id)}
              className="relative z-[1] min-w-0 text-[13.5px] leading-5 font-semibold text-[var(--label-primary)] cursor-pointer"
            >
              <span className="block truncate">{who}</span>
            </button>
            <span className="shrink-0 text-[12px] leading-5 text-[var(--label-secondary)]">
              {videoReply.timestamp}
            </span>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] text-[11px] font-semibold">
              <Video className="w-3 h-3" aria-hidden />
              <span>Video reply</span>
            </span>
          </div>

          <div className="mt-2">
            <button
              type="button"
              data-testid={`comment-video-reply-${videoReply.id}`}
              aria-label={`Watch video reply from ${author.isYou ? 'you' : author.firstName}`}
              onClick={() => onOpenVideoReply?.(videoReply.id)}
              className="group relative block w-[132px] aspect-[9/14] rounded-[16px] overflow-hidden bg-black border border-[var(--separator)] shadow-sm cursor-pointer active:scale-[0.97] transition-transform"
            >
              {poster ? (
                <img
                  src={poster}
                  alt=""
                  className="w-full h-full object-cover"
                />
              ) : videoReply.videoUrl ? (
                <video
                  src={videoReply.videoUrl}
                  muted
                  playsInline
                  preload="metadata"
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full bg-gradient-to-br from-neutral-800 to-neutral-950" />
              )}
              <div className="absolute inset-0 bg-gradient-to-t from-black/65 via-black/15 to-transparent" />
              <span className="absolute inset-0 flex items-center justify-center">
                <span className="w-10 h-10 rounded-full bg-black/55 backdrop-blur-md border border-white/25 text-white flex items-center justify-center shadow-md group-hover:scale-105 transition-transform">
                  <Play className="w-4 h-4 fill-white ml-0.5" aria-hidden />
                </span>
              </span>
              {videoReply.durationSec !== undefined && (
                <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded-md bg-black/65 backdrop-blur-sm text-[10.5px] font-semibold text-white tabular-nums">
                  {formatAudioTime(videoReply.durationSec)}
                </span>
              )}
            </button>
          </div>

          {videoReply.caption && (
            <p className="mt-1.5 min-w-0 text-[14px] leading-5 text-[var(--label-primary)] whitespace-pre-line break-words">
              {withMentions(videoReply.caption, friendsMap, onSelectFriend)}
            </p>
          )}
        </div>
      </div>
    </ListRow>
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
