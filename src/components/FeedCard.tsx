import React, { useEffect, useRef } from 'react';
import { motion, useIsPresent } from 'framer-motion';
import {
  ChevronDown,
  CornerDownRight,
  Download,
  Lock,
  MessageCircle,
  Video,
} from 'lucide-react';
import { FeedPost, Friend } from '../types';
import { formatAudioTime, HeroAudioPlayer } from './AudioBubble';
import { Avatar } from './Avatar';
import { FullScreenMedia, StoppedVideoButton, VideoControls } from './FullScreenMedia';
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

  const badgeLabel = (() => {
    switch (post.type) {
      case 'photo':
        return 'Photo';
      case 'video':
      case 'video-reply':
        if (!isVideo) return 'Photo';
        return post.durationSec ? `${formatAudioTime(post.durationSec)} · Video` : 'Video';
      case 'discussion':
        return 'Talk';
    }
  })();

  const { brightness = 0, contrast = 0 } = post.videoEdit ?? {};
  const mediaFilter =
    brightness || contrast
      ? `brightness(${1 + brightness / 100}) contrast(${1 + contrast / 100})`
      : undefined;

  const saveOwnCopy = () => {
    const url = activeVideoSrc ?? activePhotoSrc;
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    a.download = `bits-${post.id}${url.match(/\.[a-z0-9]+$/i)?.[0] ?? ''}`;
    a.click();
    onShowToast('Saving a copy');
  };

  // GPU-composited translateY shift for bottom controls (zero layout reflow during 120Hz scroll! Fixes F8)
  const dockShiftClass = dockVisible ? '-translate-y-[58px]' : 'translate-y-0';

  // ---------------------------------------------------------------------------
  // VARIANT A: FULL-SCREEN EDITORIAL TALK CARD
  // ---------------------------------------------------------------------------
  if (isDiscussion) {
    return (
      <article
        className="relative w-full h-full bg-[var(--bg-card)] flex flex-col justify-between pt-[calc(env(safe-area-inset-top,0px)+64px)] pb-[calc(env(safe-area-inset-bottom,0px)+22px)] px-6"
      >
        <div className="flex items-center justify-between gap-2 shrink-0 pt-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <Avatar friend={author} size="md" onClick={() => onSelectFriend(author.id)} />
            <div className="min-w-0">
              <button
                type="button"
                onClick={() => onSelectFriend(author.id)}
                className="text-[15.5px] font-semibold text-[var(--label-primary)] truncate block cursor-pointer"
              >
                {author.isYou ? 'You' : author.name}
              </button>
              <div className="flex items-center gap-1.5 text-[12px] text-[var(--label-secondary)]">
                <span>{post.timestamp}</span>
                {post.isOlder && (
                  <>
                    <span>·</span>
                    <span>Earlier</span>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="my-auto py-6 space-y-5">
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

        <div
          className={`shrink-0 space-y-3 pt-3 border-t border-[var(--separator)] transition-transform duration-200 ease-out will-change-transform ${dockShiftClass}`}
        >
          <div className="flex items-center justify-between gap-2">
            <motion.button
              type="button"
              whileTap={{ scale: 0.94 }}
              onClick={() => {
                playSoftTap();
                onOpenComments(post);
              }}
              className="h-10 px-4 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[13.5px] font-semibold flex items-center gap-2 cursor-pointer"
            >
              <MessageCircle className="w-4 h-4" />
              <span>
                {displayCommentCount === 0
                  ? 'Comments'
                  : `${displayCommentCount} ${
                      displayCommentCount === 1 ? 'comment' : 'comments'
                    }`}
              </span>
            </motion.button>

            <motion.button
              type="button"
              whileTap={{ scale: 0.94 }}
              onClick={() => {
                playSoftTap();
                onStartVideoReply(post, author.isYou ? 'Your' : author.firstName);
              }}
              className="h-10 px-3.5 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] text-[13px] font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Video className="w-4 h-4" />
              <span>Video Reply</span>
            </motion.button>
          </div>

          {showSwipeHint && (
            <div className="flex items-center justify-center gap-1 text-[11px] font-medium text-[var(--label-tertiary)]">
              <span>Flick up for next bit</span>
              <ChevronDown className="w-3.5 h-3.5" />
            </div>
          )}
        </div>
      </article>
    );
  }

  // ---------------------------------------------------------------------------
  // VARIANT B: FULL-SCREEN PHOTO / VIDEO
  // ---------------------------------------------------------------------------
  return (
    <article
      onContextMenu={(e) => {
        if (!author.isYou) {
          e.preventDefault();
          onShowToast(`Only ${author.firstName} can save this bit`);
        }
      }}
      className="relative w-full h-full overflow-hidden bg-[#111110] protected-media flex flex-col justify-between pt-[calc(env(safe-area-inset-top,0px)+64px)] pb-[calc(env(safe-area-inset-bottom,0px)+22px)]"
    >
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
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-64 bg-gradient-to-t from-black/84 via-black/44 to-transparent" />
      </div>

      {/* Top Metadata + Privacy Control */}
      <div className="relative z-10 px-4 pt-2 flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <Avatar friend={author} size="md" ring onClick={() => onSelectFriend(author.id)} />
          <div className="min-w-0 [text-shadow:0_1px_4px_rgb(0_0_0/0.6)]">
            <button
              type="button"
              onClick={() => onSelectFriend(author.id)}
              className="text-[15.5px] font-semibold text-white truncate block cursor-pointer"
            >
              {author.isYou ? 'You' : author.name}
            </button>
            <div className="flex items-center gap-1.5 text-[11.5px] text-white/95 flex-wrap">
              <span>{post.timestamp}</span>
              <span>·</span>
              <span>{badgeLabel}</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {author.isYou && (
            <motion.button
              type="button"
              whileTap={{ scale: 0.9 }}
              onClick={saveOwnCopy}
              title="Save a copy"
              className="relative after:absolute after:-inset-1.5 h-8 px-2.5 rounded-full media-glass-btn text-white text-[11px] font-medium flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Save</span>
            </motion.button>
          )}
        </div>
      </div>

      <StoppedVideoButton video={video} />

      {/* Bottom Overlay */}
      <div
        className={`relative z-10 px-4 space-y-2.5 transition-transform duration-200 ease-out will-change-transform ${dockShiftClass}`}
      >
        {post.replyingTo && (() => {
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
                  if (onOpenOriginalPost && post.replyingTo) {
                    onOpenOriginalPost(post.replyingTo.postId);
                  }
                }}
                className="relative after:absolute after:-inset-y-1.5 after:inset-x-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/18 backdrop-blur-md border border-white/20 text-[12px] text-white max-w-full cursor-pointer shadow-sm"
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
                onShowToast("Original post is private — you're not in their circle");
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

        <div className="flex items-center justify-between gap-2 pt-1">
          <motion.button
            type="button"
            whileTap={{ scale: 0.94 }}
            onClick={() => {
              playSoftTap();
              onOpenComments(post);
            }}
            className="h-10 px-4 rounded-full media-glass-btn text-white text-[13px] font-semibold flex items-center gap-2 cursor-pointer"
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
            className="h-10 px-3.5 rounded-full media-glass-btn text-white text-[12.5px] font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Video className="w-4 h-4" />
            <span>Video Reply</span>
          </motion.button>
        </div>
      </div>
    </article>
  );
});
