import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ChevronDown,
  CornerDownRight,
  Download,
  Loader2,
  Lock,
  MessageCircle,
  Pause,
  Play,
  Shield,
  Video,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { FeedPost, Friend } from '../types';
import { HeroAudioPlayer } from './AudioBubble';
import { Avatar } from './Avatar';
import { playSoftTap } from '../utils/sound';

interface FeedCardProps {
  post: FeedPost;
  friendsMap: Record<string, Friend>;
  isActive: boolean;
  dockVisible: boolean;
  showSwipeHint?: boolean;
  onSelectFriend: (friendId: string) => void;
  onOpenComments: (post: FeedPost) => void;
  onOpenOriginalPost?: (postId: string) => void;
  onStartVideoReply: (post: FeedPost, authorName: string) => void;
  onShowToast: (message: string) => void;
}

/**
 * Full-screen edge-to-edge Bit card powered by official 720p Medium-Light photos & playable videos.
 */
export const FeedCard: React.FC<FeedCardProps> = React.memo(({
  post,
  friendsMap,
  isActive,
  dockVisible,
  showSwipeHint = false,
  onSelectFriend,
  onOpenComments,
  onOpenOriginalPost,
  onStartVideoReply,
  onShowToast,
}) => {
  const author = friendsMap[post.authorId];
  const isDiscussion = post.type === 'discussion';
  const isVideo = post.type === 'video' || post.type === 'video-reply';
  const activeVideoSrc = post.videoUrl;
  const hasRealVideoFile = isVideo && Boolean(activeVideoSrc);

  const videoRef = useRef<HTMLVideoElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const [videoPlaying, setVideoPlaying] = useState(false);
  const [videoMuted, setVideoMuted] = useState(true);
  const [videoProgress, setVideoProgress] = useState(0);
  const [shieldFlash, setShieldFlash] = useState(false);
  const [mediaLoaded, setMediaLoaded] = useState(false);
  const [showSlowSpinner, setShowSlowSpinner] = useState(false);

  // Immediately clear proxy if image is already decoded in browser cache (zero flicker! Fixes F6)
  useLayoutEffect(() => {
    if (isDiscussion) return;
    if (!hasRealVideoFile && imgRef.current?.complete && imgRef.current.naturalWidth > 0) {
      setMediaLoaded(true);
      setShowSlowSpinner(false);
      return;
    }
    if (hasRealVideoFile && videoRef.current && videoRef.current.readyState >= 1) {
      setMediaLoaded(true);
      setShowSlowSpinner(false);
      return;
    }
    setMediaLoaded(false);
    setShowSlowSpinner(false);
  }, [activeVideoSrc, post.mediaUrl, isDiscussion, hasRealVideoFile]);

  // Only arm slow-load spinner when this slide is actually active (Fixes F6)
  useEffect(() => {
    if (isDiscussion || mediaLoaded || !isActive) {
      setShowSlowSpinner(false);
      return;
    }
    const t = window.setTimeout(() => setShowSlowSpinner(true), 220);
    return () => window.clearTimeout(t);
  }, [isActive, mediaLoaded, isDiscussion]);

  // Explicit hardware video decoder teardown on unmount (Fixes F5)
  useEffect(() => {
    return () => {
      const vid = videoRef.current;
      if (vid) {
        vid.pause();
        vid.removeAttribute('src');
        vid.load();
      }
    };
  }, []);

  // Sync actual <video> playback with active detent card & play/pause state
  useEffect(() => {
    const vid = videoRef.current;
    if (!hasRealVideoFile || !vid) return;
    if (isActive) {
      vid.play().then(() => setVideoPlaying(true)).catch(() => setVideoPlaying(false));
    } else {
      vid.pause();
      setVideoPlaying(false);
    }
  }, [isActive, hasRealVideoFile, activeVideoSrc]);

  // Fallback progress simulation only when no real MP4 stream is attached
  useEffect(() => {
    if (!videoPlaying || !isVideo || hasRealVideoFile) return;
    const totalMs = (post.durationSec ?? 10) * 1000;
    const stepMs = 100;
    const id = window.setInterval(() => {
      setVideoProgress((p) => (p + stepMs / totalMs >= 1 ? 0 : p + stepMs / totalMs));
    }, stepMs);
    return () => window.clearInterval(id);
  }, [videoPlaying, isVideo, hasRealVideoFile, post.durationSec]);

  if (!author) return null;

  const activePhotoSrc = post.mediaUrl;
  const displayCommentCount = post.commentCount ?? post.replies.length;

  const badgeLabel = (() => {
    switch (post.type) {
      case 'photo':
        return 'Photo';
      case 'video':
        return `0:${String(post.durationSec ?? 10).padStart(2, '0')} · Video`;
      case 'video-reply':
        return `0:${String(post.durationSec ?? 10).padStart(2, '0')} · Video`;
      case 'discussion':
        return 'Talk';
    }
  })();

  const brightnessFactor = 1 + (post.videoEdit?.brightness ?? 0) / 100;
  const contrastFactor = 1 + (post.videoEdit?.contrast ?? 0) / 100;
  const mediaFilterStyle = post.videoEdit
    ? { filter: `brightness(${brightnessFactor}) contrast(${contrastFactor})` }
    : undefined;

  const togglePlay = () => {
    playSoftTap();
    const vid = videoRef.current;
    if (hasRealVideoFile && vid) {
      if (vid.paused) {
        vid.play().then(() => setVideoPlaying(true)).catch(() => {});
      } else {
        vid.pause();
        setVideoPlaying(false);
      }
    } else {
      setVideoPlaying((p) => !p);
    }
  };

  const triggerPrivacyNotice = () => {
    if (author.isYou) {
      const downloadUrl = isVideo && activeVideoSrc ? activeVideoSrc : activePhotoSrc;
      if (downloadUrl) {
        const a = document.createElement('a');
        a.href = downloadUrl;
        a.download = isVideo && activeVideoSrc ? `bits-${post.id}.mp4` : `bits-${post.id}.jpg`;
        a.click();
        onShowToast('Downloaded your original copy');
        return;
      }
    }
    setShieldFlash(true);
    onShowToast(`Protected · Only ${author.firstName} can save or screenshot this`);
    window.setTimeout(() => setShieldFlash(false), 1600);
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
          {!post.text && post.voiceMemo ? (
            <HeroAudioPlayer
              durationSec={post.voiceMemo.durationSec}
              bars={post.voiceMemo.bars}
              autoCaption={post.voiceMemo.autoCaption}
              isActive={isActive}
            />
          ) : (
            <>
              {/* Text-Only Talk OR Both (Text + Voice Memo) */}
              {post.text && (
                <p className="font-display text-[25px] font-medium leading-[1.32] tracking-[-0.025em] text-[var(--label-primary)]">
                  {post.text}
                </p>
              )}

              {post.voiceMemo && (
                <div className="pt-1">
                  <HeroAudioPlayer
                    durationSec={post.voiceMemo.durationSec}
                    bars={post.voiceMemo.bars}
                    isActive={isActive}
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
  // VARIANT B: FULL-SCREEN 720p MEDIUM-LIGHT PHOTO / VIDEO
  // ---------------------------------------------------------------------------
  return (
    <article
      onContextMenu={(e) => {
        if (!author.isYou) {
          e.preventDefault();
          triggerPrivacyNotice();
        }
      }}
      className="relative w-full h-full overflow-hidden bg-[#111110] protected-media flex flex-col justify-between pt-[calc(env(safe-area-inset-top,0px)+64px)] pb-[calc(env(safe-area-inset-bottom,0px)+22px)]"
    >
      {/* Full-bleed Media Layer with instant Low-Res Proxy Blur-Up */}
      <div className="absolute inset-0">
        {post.proxyDataUrl && !mediaLoaded && (
          <img
            src={post.proxyDataUrl}
            alt=""
            aria-hidden="true"
            className="absolute inset-0 w-full h-full object-cover scale-110 blur-xl opacity-90"
          />
        )}

        {hasRealVideoFile && activeVideoSrc ? (
          <video
            key={activeVideoSrc}
            ref={videoRef}
            src={activeVideoSrc}
            poster={activePhotoSrc ?? post.proxyDataUrl}
            preload={isActive ? 'auto' : 'metadata'}
            playsInline
            loop
            muted={videoMuted}
            style={mediaFilterStyle}
            onLoadedMetadata={() => setMediaLoaded(true)}
            onLoadedData={() => setMediaLoaded(true)}
            onError={() => setMediaLoaded(true)}
            onClick={togglePlay}
            onTimeUpdate={(e) => {
              const v = e.currentTarget;
              if (v.duration) setVideoProgress(v.currentTime / v.duration);
            }}
            className={`w-full h-full object-cover cursor-pointer transition-opacity duration-200 ${
              mediaLoaded ? 'opacity-100' : 'opacity-95'
            }`}
          />
        ) : (
          activePhotoSrc && (
            <img
              ref={imgRef}
              src={activePhotoSrc}
              alt={post.caption ?? 'Bit media'}
              decoding="async"
              draggable={false}
              style={mediaFilterStyle}
              onLoad={() => setMediaLoaded(true)}
              onError={() => setMediaLoaded(true)}
              onClick={() => {
                if (isVideo) togglePlay();
              }}
              className={`w-full h-full object-cover transition-opacity duration-200 ${
                mediaLoaded ? 'opacity-100' : post.proxyDataUrl ? 'opacity-0' : 'opacity-100'
              } ${isVideo ? 'cursor-pointer' : ''} ${
                isVideo && videoPlaying ? 'animate-video-motion' : ''
              }`}
            />
          )
        )}

        {/* Graceful loading indicator (only appears if media takes >220ms to decode) */}
        {!mediaLoaded && showSlowSpinner && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
            <span className="px-3 py-1.5 rounded-full bg-black/55 backdrop-blur-md text-white/90 text-[11.5px] font-medium inline-flex items-center gap-1.5">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--warm-accent-dark)]" />
              <span>Loading bit…</span>
            </span>
          </div>
        )}

        {/* Second Video Layer (V2 PiP — supports both photo & video overlays! Fixes H-P2-1) */}
        {post.videoEdit?.secondLayerUrl && (
          <div className="absolute top-32 right-4 z-10 w-24 h-32 rounded-[16px] overflow-hidden border-2 border-white/85 shadow-lg bg-black">
            {/\.(?:mp4|mov|webm)(?:\?|$)/i.test(post.videoEdit.secondLayerUrl) ? (
              <video
                src={post.videoEdit.secondLayerUrl}
                muted
                loop
                playsInline
                autoPlay={isActive && videoPlaying}
                style={mediaFilterStyle}
                className="w-full h-full object-cover"
              />
            ) : (
              <img
                src={post.videoEdit.secondLayerUrl}
                alt="Second video layer"
                style={mediaFilterStyle}
                className="w-full h-full object-cover"
              />
            )}
          </div>
        )}

        {/* Text Layer */}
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

        <div className="pointer-events-none absolute inset-x-0 top-0 h-36 bg-gradient-to-b from-black/68 via-black/26 to-transparent" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-64 bg-gradient-to-t from-black/84 via-black/44 to-transparent" />
      </div>

      {/* Top Metadata + Privacy Control */}
      <div className="relative z-10 px-4 pt-2 flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <Avatar friend={author} size="md" ring onClick={() => onSelectFriend(author.id)} />
          <div className="min-w-0">
            <button
              type="button"
              onClick={() => onSelectFriend(author.id)}
              className="text-[15.5px] font-semibold text-white truncate block drop-shadow-xs cursor-pointer"
            >
              {author.isYou ? 'You' : author.name}
            </button>
            <div className="flex items-center gap-1.5 text-[11.5px] text-white/80 flex-wrap">
              <span>{post.timestamp}</span>
              <span>·</span>
              <span>{badgeLabel}</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <motion.button
            type="button"
            whileTap={{ scale: 0.9 }}
            onClick={triggerPrivacyNotice}
            title={author.isYou ? 'Download original' : 'Protected from saving'}
            className="h-8 px-2.5 rounded-full media-glass-btn text-white text-[11px] font-medium flex items-center gap-1 cursor-pointer"
          >
            {author.isYou ? (
              <>
                <Download className="w-3.5 h-3.5" />
                <span>Save</span>
              </>
            ) : (
              <Shield className="w-3.5 h-3.5" />
            )}
          </motion.button>
        </div>
      </div>

      {/* Center Play Button if paused */}
      {isVideo && !videoPlaying && (
        <motion.button
          type="button"
          whileTap={{ scale: 0.9 }}
          onClick={togglePlay}
          aria-label="Play video"
          className="relative z-10 mx-auto w-15 h-15 rounded-full bg-black/45 backdrop-blur-md border border-white/25 text-white flex items-center justify-center shadow-lg cursor-pointer"
        >
          <Play className="w-6 h-6 fill-current translate-x-[1.5px]" />
        </motion.button>
      )}

      {/* Privacy Shield Flash */}
      <AnimatePresence>
        {shieldFlash && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 z-30 bg-black/55 backdrop-blur-xl flex flex-col items-center justify-center text-white px-6 text-center pointer-events-none"
          >
            <div className="w-12 h-12 rounded-full bg-white/18 flex items-center justify-center mb-2.5">
              <Shield className="w-6 h-6" />
            </div>
            <p className="text-[15px] font-semibold">Private to Your Circle</p>
            <p className="text-[12px] text-white/75 mt-1">
              Only {author.firstName} can save or export this bit.
            </p>
          </motion.div>
        )}
      </AnimatePresence>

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
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/18 backdrop-blur-md border border-white/20 text-[12px] text-white max-w-full cursor-pointer shadow-sm"
              >
                <CornerDownRight className="w-3.5 h-3.5 text-[var(--warm-accent-dark)] shrink-0" />
                <span className="truncate">
                  Video reply to <strong>{post.replyingTo.authorName ?? 'friend'}</strong> · View
                  original →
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
          <p className="text-[15.5px] leading-[1.38] text-white drop-shadow-xs">{post.caption}</p>
        )}

        {isVideo && (
          <div className="flex items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={togglePlay}
              className="w-7 h-7 rounded-full bg-white/18 backdrop-blur-md text-white flex items-center justify-center shrink-0 cursor-pointer"
            >
              {videoPlaying ? (
                <Pause className="w-3.5 h-3.5 fill-current" />
              ) : (
                <Play className="w-3.5 h-3.5 fill-current translate-x-[0.5px]" />
              )}
            </button>
            <div className="flex-1 h-1 rounded-full bg-white/30 overflow-hidden">
              <div
                className="h-full bg-white rounded-full transition-all duration-100"
                style={{ width: `${Math.max(4, videoProgress * 100)}%` }}
              />
            </div>
            <button
              type="button"
              onClick={() => {
                playSoftTap();
                setVideoMuted((m) => !m);
              }}
              className="w-7 h-7 rounded-full bg-white/18 backdrop-blur-md text-white flex items-center justify-center shrink-0 cursor-pointer"
            >
              {videoMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
            </button>
          </div>
        )}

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
