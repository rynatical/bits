import React, { useEffect, useRef } from 'react';
import { motion, useIsPresent } from 'framer-motion';
import {
  ChevronDown,
  CornerDownRight,
  Lock,
  MessageCircle,
  MoreHorizontal,
  Video,
} from 'lucide-react';
import { FeedPost, Friend } from '../types';
import { formatAudioTime, HeroAudioPlayer } from './AudioBubble';
import { Avatar } from './Avatar';
import { FullScreenMedia, StoppedVideoButton, VideoControls } from './FullScreenMedia';
import { SaveButton } from './SaveButton';
import { playSoftTap } from '../utils/sound';
import { useBitVideo } from '../utils/useBitVideo';

interface FeedCardProps {
  post: FeedPost;
  friendsMap: Record<string, Friend>;
  isActive: boolean;
  /** A sheet or another screen is on top of this card, so it must be silent and still. */
  covered?: boolean;
  dockVisible: boolean;
  showSwipeHint?: boolean;
  onSelectFriend: (friendId: string) => void;
  onOpenComments: (post: FeedPost) => void;
  onOpenOriginalPost?: (postId: string) => void;
  onStartVideoReply: (post: FeedPost, authorName: string) => void;
  /** Only your own posts have a menu. */
  onOpenMenu?: (postId: string) => void;
  onShowToast: (message: string) => void;
}

/** The clip on top plays and pauses with the main one, always without sound. */
const SecondLayerClip: React.FC<{ src: string; playing: boolean; filter?: string }> = ({
  src,
  playing,
  filter,
}) => {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (playing) ref.current?.play().catch(() => {});
    else ref.current?.pause();
  }, [playing]);
  return (
    <video ref={ref} src={src} muted loop playsInline style={{ filter }} className="w-full h-full object-cover" />
  );
};

/**
 * Full-screen edge-to-edge Bit card: a photo, a playable video, or a Talk.
 */
export const FeedCard: React.FC<FeedCardProps> = React.memo(({
  post,
  friendsMap,
  isActive: isActiveCard,
  covered = false,
  dockVisible,
  showSwipeHint = false,
  onSelectFriend,
  onOpenComments,
  onOpenOriginalPost,
  onStartVideoReply,
  onOpenMenu,
  onShowToast,
}) => {
  const isActive = useIsPresent() && isActiveCard; // silent as soon as its screen starts closing
  const author = friendsMap[post.authorId];
  const isDiscussion = post.type === 'discussion';
  const activeVideoSrc = post.type === 'video' || post.type === 'video-reply' ? post.videoUrl : undefined;
  const isVideo = Boolean(activeVideoSrc);

  const video = useBitVideo({
    src: activeVideoSrc,
    posterUrl: post.mediaUrl,
    active: isActive,
    covered,
    durationSec: post.durationSec,
  });

  if (!author) return null;

  const activePhotoSrc = post.mediaUrl;
  const displayCommentCount = post.commentCount ?? post.replies.length;

  const { brightness = 0, contrast = 0 } = post.videoEdit ?? {};
  const mediaFilter =
    brightness || contrast
      ? `brightness(${1 + brightness / 100}) contrast(${1 + contrast / 100})`
      : undefined;

  const ownMediaUrl = author.isYou ? activeVideoSrc ?? activePhotoSrc : undefined;

  // GPU-composited translateY shift for bottom controls (zero layout reflow during 120Hz scroll! Fixes F8)
  const dockShiftClass = dockVisible ? '-translate-y-[64px]' : 'translate-y-0';

  // Every kind of post has the same frame: the author on top and the buttons at the foot stay on the same pixels.
  // A photo or video only adds a picture behind it, so nothing but colour may depend on the kind here.
  const look = isDiscussion
    ? {
        name: 'text-[var(--label-primary)]',
        time: 'text-[var(--label-secondary)]',
        button: 'bg-[var(--bg-secondary)] border-transparent text-[var(--label-primary)]',
        hint: 'text-[var(--label-secondary)]',
      }
    : {
        name: 'text-white [text-shadow:0_1px_4px_rgb(0_0_0/0.6)]',
        time: 'text-white/95 [text-shadow:0_1px_4px_rgb(0_0_0/0.6)]',
        button: 'media-glass-btn border-white/20 text-white',
        hint: 'text-white/95 [text-shadow:0_1px_4px_rgb(0_0_0/0.6)]',
      };
  const times = [
    post.timestamp,
    isVideo && post.durationSec ? formatAudioTime(post.durationSec) : null,
    post.isOlder ? 'Earlier' : null,
    post.editedAt ? 'Edited' : null,
  ].filter((part) => part !== null);

  return (
    <article
      onContextMenu={(e) => {
        if (!isDiscussion && !author.isYou) {
          e.preventDefault();
          onShowToast(`Only ${author.firstName} can save this bit`);
        }
      }}
      className={`relative w-full h-full overflow-hidden flex flex-col pt-[calc(env(safe-area-inset-top,0px)+72px)] pb-[calc(env(safe-area-inset-bottom,0px)+22px)] ${
        isDiscussion ? 'bg-[var(--bg-card)]' : 'bg-[#111110] protected-media'
      }`}
    >
      {!isDiscussion && (
        <>
          {/* Media layer: shaped by the picture itself, over a blurred copy of it */}
          <div
            className={`absolute inset-0 ${isVideo ? 'cursor-pointer' : ''}`}
            onClick={() => {
              if (!isVideo || video.failed) return;
              playSoftTap();
              video.togglePlay();
            }}
          >
            <FullScreenMedia
              photoUrl={activePhotoSrc}
              proxyUrl={post.proxyDataUrl}
              alt={post.caption ?? 'Bit media'}
              video={video}
              filter={mediaFilter}
              active={isActive}
            >
              {(fit) => (
                <>
                  {/* Second layer: a photo or clip on top, below the name on a tall picture */}
                  {post.videoEdit?.secondLayerUrl && (
                    <div
                      className={`absolute z-10 w-24 h-32 rounded-[16px] overflow-hidden border-2 border-white/85 shadow-lg bg-black ${
                        fit === 'full-width' ? 'top-3 right-3' : 'top-32 right-4'
                      }`}
                    >
                      {/\.(?:mp4|mov|webm)(?:\?|$)/i.test(post.videoEdit.secondLayerUrl) ? (
                        <SecondLayerClip
                          src={post.videoEdit.secondLayerUrl}
                          playing={video.playing}
                          filter={mediaFilter}
                        />
                      ) : (
                        <img
                          src={post.videoEdit.secondLayerUrl}
                          alt="Second layer"
                          style={{ filter: mediaFilter }}
                          className="w-full h-full object-cover"
                        />
                      )}
                    </div>
                  )}

                  {/* Text layer, placed by percentage of the picture */}
                  {post.videoEdit?.overlayText && (
                    <div
                      className="pointer-events-none absolute inset-x-5 z-10 flex justify-center"
                      style={{ top: `${post.videoEdit.overlayTextY ?? 50}%`, transform: 'translateY(-50%)' }}
                    >
                      <span className="px-3.5 py-1.5 rounded-[14px] bg-black/52 backdrop-blur-md text-white font-display text-[17px] font-semibold text-center shadow-md">
                        {post.videoEdit.overlayText}
                      </span>
                    </div>
                  )}
                </>
              )}
            </FullScreenMedia>

            <div className="pointer-events-none absolute inset-x-0 top-0 h-48 bg-gradient-to-b from-black/72 via-black/60 to-transparent" />
          </div>
        </>
      )}

      <div data-testid="card-header" className="relative z-10 shrink-0 h-10 px-4 flex items-center justify-between gap-2">
        <div className="relative h-10 flex items-center gap-2.5 min-w-0">
          <Avatar friend={author} size="md" onClick={() => onSelectFriend(author.id)} className="z-10" />
          <div className="min-w-0">
            <button
              type="button"
              onClick={() => onSelectFriend(author.id)}
              // The touch area reaches over the picture and the time as well, 44 px high
              className={`block max-w-full truncate text-[15.5px] leading-5 font-semibold cursor-pointer after:absolute after:inset-x-0 after:-inset-y-0.5 ${look.name}`}
            >
              {author.isYou ? 'You' : author.name}
            </button>
            <div className={`truncate text-[12px] leading-4 ${look.time}`}>
              {times.map((part, i) => (
                <React.Fragment key={part}>
                  {i > 0 && <span className="mx-1.5">·</span>}
                  <span>{part}</span>
                </React.Fragment>
              ))}
            </div>
          </div>
        </div>

        {author.isYou && (
          <div className="shrink-0 flex items-center gap-2.5">
            {ownMediaUrl && (
              <SaveButton
                url={ownMediaUrl}
                kind={isVideo ? 'video' : 'photo'}
                madeAt={post.createdAt}
                onShowToast={onShowToast}
                iconClass="w-3.5 h-3.5"
                className="tap-area h-8 px-2.5 rounded-full media-glass-btn text-white text-[11px] font-medium flex items-center gap-1 cursor-pointer"
              >
                <span>Save</span>
              </SaveButton>
            )}
            {onOpenMenu && (
              <motion.button
                type="button"
                whileTap={{ scale: 0.9 }}
                onClick={() => {
                  playSoftTap();
                  onOpenMenu(post.id);
                }}
                aria-label="Post options"
                className={`tap-area w-8 h-8 rounded-full border-[0.5px] flex items-center justify-center cursor-pointer ${look.button}`}
              >
                <MoreHorizontal className="w-4 h-4" />
              </motion.button>
            )}
          </div>
        )}
      </div>

      {isDiscussion ? (
        // A long Talk scrolls in here instead of pushing the buttons away; the margin is the room the dock takes
        <div data-talk-text className="flex-1 min-h-0 mb-[64px] overflow-y-auto no-scrollbar [mask-image:linear-gradient(to_bottom,black_calc(100%-24px),transparent)]">
          <div className="min-h-full px-4 py-6 flex flex-col justify-center gap-5">
            {/* Audio-Only Talk: Giant Play Player + smaller auto-caption underneath */}
            {post.voiceMemo && !post.voiceMemo.audioUrl && (
              <p className="text-[14px] text-[var(--label-tertiary)]">This voice recording is not available.</p>
            )}
            {!post.text && post.voiceMemo?.audioUrl ? (
              <HeroAudioPlayer
                audioUrl={post.voiceMemo.audioUrl}
                durationSec={post.voiceMemo.durationSec}
                bars={post.voiceMemo.bars}
                autoCaption={post.voiceMemo.autoCaption}
                isActive={isActive && !covered}
              />
            ) : (
              <>
                {/* Text-Only Talk OR Both (Text + Voice Memo) */}
                {post.text && (
                  <p className="font-display text-[25px] font-medium leading-[1.32] tracking-[-0.025em] text-[var(--label-primary)]">
                    {post.text}
                  </p>
                )}

                {post.voiceMemo?.audioUrl && (
                  <div className="pt-1">
                    <HeroAudioPlayer
                      audioUrl={post.voiceMemo.audioUrl}
                      durationSec={post.voiceMemo.durationSec}
                      bars={post.voiceMemo.bars}
                      isActive={isActive && !covered}
                      variant="inline"
                    />
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="relative flex-1 min-h-0 flex flex-col justify-center pointer-events-none [&>*]:pointer-events-auto">
          <StoppedVideoButton video={video} />
        </div>
      )}

      <div
        className={`relative z-10 shrink-0 px-4 space-y-2.5 transition-transform duration-200 ease-out will-change-transform ${dockShiftClass}`}
      >
        {isDiscussion ? (
          <div className="h-px bg-[var(--separator)]" />
        ) : (
          // Down to the lower edge of the screen, also while the dock lifts this block
          <div className="foot-fade pointer-events-none absolute inset-x-0 -top-24 -bottom-[calc(env(safe-area-inset-bottom,0px)+90px)] -z-10 m-0" />
        )}
        {post.replyingTo && (() => {
          if (post.replyingTo.originalDeleted) {
            return (
              <p className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/42 backdrop-blur-md border border-white/15 text-[12px] text-white/85">
                <CornerDownRight className="w-3.5 h-3.5 text-white/65 shrink-0" aria-hidden />
                Video reply to a deleted bit
              </p>
            );
          }
          const originalInCircle =
            typeof post.replyingTo.originalInCircle === 'boolean'
              ? post.replyingTo.originalInCircle
              : Boolean(post.replyingTo.authorId && friendsMap[post.replyingTo.authorId]);
          if (originalInCircle) {
            return (
              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={() => {
                  playSoftTap();
                  if (post.replyingTo?.postId) onOpenOriginalPost?.(post.replyingTo.postId);
                }}
                className="tap-area inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/42 backdrop-blur-md border border-white/20 text-[12px] text-white max-w-full cursor-pointer shadow-sm"
              >
                <CornerDownRight className="w-3.5 h-3.5 text-[var(--warm-accent-dark)] shrink-0" />
                <span className="truncate">
                  Video reply to{' '}
                  <strong>
                    {post.replyingTo.authorName === 'Your' ? 'you' : post.replyingTo.authorName ?? 'friend'}
                  </strong>{' '}
                  · View original →
                </span>
              </motion.button>
            );
          }
          // Original poster is NOT in your circle — still show your friend's full video reply,
          // but never reveal the stranger's identity or private original post!
          return (
            <motion.button
              type="button"
              whileTap={{ scale: 0.97 }}
              onClick={() => {
                playSoftTap();
                onShowToast("The original post is private. You're not in their circle");
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/42 backdrop-blur-md border border-white/15 text-[12px] text-white/85 max-w-full cursor-pointer"
            >
              <CornerDownRight className="w-3.5 h-3.5 text-white/65 shrink-0" />
              <span className="truncate">
                {author.isYou ? 'Your' : `${author.firstName}'s`} video reply to someone
              </span>
              <Lock className="w-3 h-3 text-white/55 shrink-0" />
            </motion.button>
          );
        })()}

        {post.caption && (
          <p className="text-[15.5px] leading-[1.38] text-white [text-shadow:0_1px_4px_rgb(0_0_0/0.6)]">{post.caption}</p>
        )}

        {isVideo && <VideoControls video={video} />}

        <div
          data-testid="card-actions"
          className="relative pt-1 flex items-center justify-between gap-2"
        >
          <motion.button
            type="button"
            whileTap={{ scale: 0.94 }}
            onClick={() => {
              playSoftTap();
              onOpenComments(post);
            }}
            className={`tap-area h-10 px-4 rounded-full border-[0.5px] text-[13px] font-semibold flex items-center gap-2 cursor-pointer ${look.button}`}
          >
            <MessageCircle className="w-4 h-4" />
            <span>
              {displayCommentCount === 0
                ? 'Comments'
                : `${displayCommentCount} ${displayCommentCount === 1 ? 'comment' : 'comments'}`}
            </span>
          </motion.button>

          <motion.button
            type="button"
            whileTap={{ scale: 0.94 }}
            onClick={() => {
              playSoftTap();
              onStartVideoReply(post, author.isYou ? 'Your' : author.firstName);
            }}
            className={`tap-area h-10 px-3.5 rounded-full border-[0.5px] text-[13px] font-semibold flex items-center gap-1.5 cursor-pointer ${look.button}`}
          >
            <Video className="w-4 h-4" />
            <span>Video Reply</span>
          </motion.button>

          {showSwipeHint && (
            <div
              className={`pointer-events-none absolute inset-x-0 top-full pt-1 flex items-center justify-center gap-1 text-[11px] leading-4 font-medium ${look.hint}`}
            >
              <span>Flick up for next bit</span>
              <ChevronDown className="w-3.5 h-3.5" />
            </div>
          )}
        </div>
      </div>
    </article>
  );
});
