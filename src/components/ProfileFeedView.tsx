import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { ChevronLeft, Loader2 } from 'lucide-react';
import { bitsApi } from '../api/client';
import { FeedPost, Friend } from '../types';
import { scrollMotion } from '../utils/motion';
import { withoutComments } from '../utils/sentPost';
import { playDetentClick, playSoftTap } from '../utils/sound';
import { pauseVoicePlayback } from '../utils/voicePlayback';
import { FeedCard } from './FeedCard';
import { PostGuard } from './Guard';
import { PullArea } from './PullToRefresh';

export type ProfileFeedFilter = 'all' | 'bits' | 'discussions';

export interface ProfileFeedContext {
  authorId: string;
  filter: ProfileFeedFilter;
  posts: FeedPost[];
  cursor: number | null;
}

interface ProfileFeedViewProps {
  context: ProfileFeedContext;
  initialPostId: string;
  authorFirstName: string;
  isOwnProfile: boolean;
  openedPosts: Record<string, FeedPost | null>;
  friendsMap: Record<string, Friend>;
  covered: boolean;
  onActivePostChange: (post: FeedPost) => void;
  onRegisterPosts: (posts: FeedPost[]) => void;
  onRefreshPost: (postId: string) => Promise<void>;
  onBack: () => void;
  onSelectFriend: (friendId: string) => void;
  onOpenComments: (post: FeedPost) => void;
  onOpenOriginalPost?: (postId: string) => void;
  onStartVideoReply?: (post: FeedPost, authorName: string) => void;
  onMakeGif?: (post: FeedPost) => void;
  onOpenMenu?: (postId: string) => void;
  onShowToast: (msg: string) => void;
}

function matchesFilter(post: FeedPost, filter: ProfileFeedFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'discussions') return post.type === 'discussion';
  return post.type !== 'discussion' && Boolean(post.mediaUrl || post.videoUrl);
}

/**
 * Lightweight non-interactive preview rendered on neighboring (±1) slides so flicking between posts
 * in a profile is instant at 120Hz with zero blank frames and zero offscreen video decoders.
 */
const SlidePreview: React.FC<{ post: FeedPost }> = ({ post }) => {
  if (post.type === 'discussion') {
    return (
      <div
        aria-hidden="true"
        className="h-full w-full bg-[var(--bg-card)] px-6 flex items-center justify-center"
      >
        {post.text ? (
          <p className="font-display text-[24px] font-medium leading-[1.32] text-[var(--label-primary)] line-clamp-6">
            {post.text}
          </p>
        ) : (
          <div className="w-16 h-16 rounded-full bg-[var(--warm-tint)]" />
        )}
      </div>
    );
  }
  const poster = post.mediaUrl ?? post.proxyDataUrl;
  return (
    <div aria-hidden="true" className="relative h-full w-full bg-[#1b1a17] overflow-hidden">
      {poster && (
        <img
          src={poster}
          alt=""
          loading="eager"
          decoding="async"
          className="h-full w-full object-contain"
        />
      )}
    </div>
  );
};

/**
 * Full-screen detent-scrolling feed scoped to a single person's account (yours or a friend's).
 * Starts directly on the tapped post and seamlessly loads older pages as you scroll down.
 */
export const ProfileFeedView: React.FC<ProfileFeedViewProps> = ({
  context,
  initialPostId,
  authorFirstName,
  isOwnProfile,
  openedPosts,
  friendsMap,
  covered,
  onActivePostChange,
  onRegisterPosts,
  onRefreshPost,
  onBack,
  onSelectFriend,
  onOpenComments,
  onOpenOriginalPost,
  onStartVideoReply,
  onMakeGif,
  onOpenMenu,
  onShowToast,
}) => {
  const [loaded, setLoaded] = useState<FeedPost[]>(() => context.posts);
  const [cursor, setCursor] = useState<number | null>(() => context.cursor);
  const [loadingMore, setLoadingMore] = useState(false);

  const livePosts = useMemo(
    () =>
      loaded.flatMap((p) => {
        if (openedPosts[p.id] === null) return [];
        return [openedPosts[p.id] ?? p];
      }),
    [loaded, openedPosts]
  );

  const startPostIdRef = useRef(initialPostId);
  const initialIdx = useMemo(() => {
    const idx = livePosts.findIndex((p) => p.id === startPostIdRef.current);
    return idx >= 0 ? idx : 0;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const [activeIndex, setActiveIndex] = useState<number>(initialIdx);
  const feedRef = useRef<HTMLDivElement>(null);
  const prevIdxRef = useRef<number>(initialIdx);
  const wheelLockRef = useRef<number>(0);
  const loadingMoreRef = useRef(false);
  const positionedRef = useRef(false);

  // Clamp activeIndex cleanly if a post is deleted from the list
  const safeIndex = Math.min(activeIndex, Math.max(0, livePosts.length - 1));
  const activePost = livePosts[safeIndex];

  // Jump directly to the tapped post before first paint (no flash of slide 0)
  useLayoutEffect(() => {
    const el = feedRef.current;
    if (!el || positionedRef.current) return;
    positionedRef.current = true;
    if (initialIdx > 0 && el.clientHeight > 0) {
      el.scrollTop = initialIdx * el.clientHeight;
    }
  }, [initialIdx]);

  const loadOlder = useCallback(async () => {
    if (loadingMoreRef.current || cursor === null) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      let nextCursor: number | null = cursor;
      let addedAny = false;
      // Keep fetching until we find at least one matching post for the active filter or run out
      for (let hops = 0; hops < 4 && nextCursor !== null && !addedAny; hops++) {
        const page = await bitsApi.getPostsBy(context.authorId, nextCursor);
        const raw = page.posts.map(withoutComments);
        const filtered = raw.filter((p) => matchesFilter(p, context.filter));
        nextCursor = page.hasMore ? page.nextCursor : null;
        if (filtered.length > 0) {
          addedAny = true;
          onRegisterPosts(filtered);
          setLoaded((prev) => {
            const seen = new Set(prev.map((p) => p.id));
            const fresh = filtered.filter((p) => !seen.has(p.id));
            return fresh.length > 0 ? [...prev, ...fresh] : prev;
          });
        }
      }
      setCursor(nextCursor);
    } catch {
      // Non-fatal; user can scroll again when connection returns
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [cursor, context.authorId, context.filter, onRegisterPosts]);

  // Auto-load older posts as the user approaches the bottom of this profile's feed
  useEffect(() => {
    if (cursor !== null && safeIndex >= livePosts.length - 3) {
      void loadOlder();
    }
  }, [safeIndex, livePosts.length, cursor, loadOlder]);

  const snapToIndex = useCallback(
    (targetIdx: number) => {
      const el = feedRef.current;
      if (!el || livePosts.length === 0) return;
      const clamped = Math.max(0, Math.min(livePosts.length - 1, targetIdx));
      el.scrollTo({ top: clamped * el.clientHeight, behavior: scrollMotion() });
      if (clamped !== prevIdxRef.current) {
        prevIdxRef.current = clamped;
        setActiveIndex(clamped);
        playDetentClick();
        pauseVoicePlayback();
        const nextPost = livePosts[clamped];
        if (nextPost) onActivePostChange(nextPost);
      }
    },
    [livePosts, onActivePostChange]
  );

  // Mechanical 1-slide-per-flick wheel resistance for trackpad / mouse
  useEffect(() => {
    const el = feedRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (covered || Math.abs(e.deltaY) < 12) return;
      e.preventDefault();
      const now = performance.now();
      if (now < wheelLockRef.current) return;
      wheelLockRef.current = now + 380;
      if (e.deltaY > 0) snapToIndex(prevIdxRef.current + 1);
      else snapToIndex(prevIdxRef.current - 1);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [covered, snapToIndex]);

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const h = el.clientHeight;
    if (!h || livePosts.length === 0) return;
    const idx = Math.max(0, Math.min(livePosts.length - 1, Math.round(el.scrollTop / h)));
    if (idx !== prevIdxRef.current) {
      prevIdxRef.current = idx;
      setActiveIndex(idx);
      playDetentClick();
      pauseVoicePlayback();
      const nextPost = livePosts[idx];
      if (nextPost) onActivePostChange(nextPost);
    }
  };

  const label = isOwnProfile
    ? context.filter === 'discussions'
      ? 'Your Talk'
      : context.filter === 'bits'
        ? 'Your Bits'
        : 'Your Feed'
    : context.filter === 'discussions'
      ? `${authorFirstName}'s Talk`
      : context.filter === 'bits'
        ? `${authorFirstName}'s Bits`
        : `${authorFirstName}'s Feed`;

  return (
    <div className="relative h-full w-full overflow-hidden bg-[var(--bg-grouped)]">
      {/* Top Floating Back + Position Header */}
      <div className="pointer-events-none absolute top-0 inset-x-0 z-30 px-3.5 pt-2.5 flex items-center justify-between safe-top">
        <motion.button
          type="button"
          whileTap={{ scale: 0.92 }}
          onClick={() => {
            playSoftTap();
            onBack();
          }}
          className="pointer-events-auto tap-area h-9 px-3 rounded-full bg-black/55 backdrop-blur-xl border border-white/18 text-white text-[13.5px] font-semibold flex items-center gap-1 cursor-pointer shadow-md"
        >
          <ChevronLeft className="w-4 h-4 -ml-1" />
          <span>Back</span>
        </motion.button>

        {livePosts.length > 1 && (
          <span
            data-testid="profile-feed-counter"
            className="px-3 py-1.5 rounded-full bg-black/45 backdrop-blur-xl border border-white/15 text-white/95 text-[11.5px] font-semibold tabular-nums"
          >
            {label} · {safeIndex + 1}/{livePosts.length}
            {cursor !== null ? '+' : ''}
          </span>
        )}

        <div className="w-14" />
      </div>

      {/* Vertical Clicky Detent Feed of This Account's Posts */}
      <div
        ref={feedRef}
        data-testid="profile-feed-scroller"
        onScroll={handleScroll}
        className="detent-feed h-full w-full overflow-y-auto no-scrollbar"
      >
        {livePosts.map((post, idx) => {
          const isActiveSlide = idx === safeIndex;
          const isNeighbor = Math.abs(idx - safeIndex) === 1;
          return (
            <div key={post.id} data-profile-slide={post.id} className="detent-slide h-full w-full">
              {isActiveSlide ? (
                <PullArea
                  load={() => onRefreshPost(post.id)}
                  top="calc(env(safe-area-inset-top, 0px) + 44px)"
                >
                  <PostGuard post={post}>
                    <FeedCard
                      post={post}
                      friendsMap={friendsMap}
                      isActive={!covered}
                      covered={covered}
                      dockVisible={false}
                      showSwipeHint={idx === initialIdx && safeIndex === initialIdx && livePosts.length > 1 && idx < livePosts.length - 1}
                      onSelectFriend={onSelectFriend}
                      onOpenComments={onOpenComments}
                      onOpenOriginalPost={onOpenOriginalPost}
                      onStartVideoReply={onStartVideoReply}
                      onMakeGif={onMakeGif}
                      onOpenMenu={onOpenMenu}
                      onShowToast={onShowToast}
                    />
                  </PostGuard>
                </PullArea>
              ) : isNeighbor ? (
                <SlidePreview post={post} />
              ) : (
                <div className="h-full w-full bg-[var(--bg-grouped)]" />
              )}
            </div>
          );
        })}

        {loadingMore && (
          <div className="h-24 w-full flex items-center justify-center text-[var(--label-tertiary)]">
            <Loader2 className="w-5 h-5 animate-spin" aria-label="Loading older posts" />
          </div>
        )}
      </div>

      {/* Hidden guard if list somehow becomes empty */}
      {!activePost && (
        <div className="absolute inset-0 flex items-center justify-center text-[14px] text-[var(--label-secondary)]">
          No posts here.
        </div>
      )}
    </div>
  );
};
