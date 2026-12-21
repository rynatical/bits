import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Check,
  ChevronLeft,
  Download,
  EyeOff,
  Layers,
  Loader2,
  MoreHorizontal,
  Nfc,
  Pencil,
  Settings,
  Users,
} from 'lucide-react';
import { FeedPost, Friend } from '../types';
import { Avatar, EditableAvatar } from './Avatar';
import { useAskBeforeLeaving } from './DiscardDialog';
import { CharactersLeft } from './FormParts';
import { PostGuard } from './Guard';
import { PictureTile, TalkTile } from './ProfileTiles';
import type { ProfileFeedContext } from './ProfileFeedView';
import { PullToRefresh, RefreshTitle } from './PullToRefresh';
import { TryAgainButton } from './TryAgainButton';
import { useDraft } from '../utils/drafts';
import { playSoftTap } from '../utils/sound';
import { isTooLong, TEXT_LIMITS } from '../utils/textLimits';
import { useAuthorPosts } from '../utils/useAuthorPosts';
import { useRefresh } from '../utils/useRefresh';

interface ProfileViewProps {
  profile: Friend;
  friendsMap: Record<string, Friend>;
  isOwnProfile: boolean;
  onBack?: () => void;
  /** The newest state of posts opened since; null once a post is gone. */
  openedPosts?: Record<string, FeedPost | null>;
  onOpenPost?: (post: FeedPost, feedContext?: ProfileFeedContext) => void;
  onSelectFriend: (friendId: string) => void;
  onOpenSettings?: () => void;
  /** On your own profile: your Circle directory & Add Friend section inside the third segment. */
  circleContent?: React.ReactNode;
  /** On a friend's page */
  onOpenMenu?: () => void;
  /** Loads the person again; the posts are this page's own business. */
  onRefresh?: () => Promise<unknown>;
  onEditAvatar?: () => void;
  /** Resolves to whether it was saved; the editor stays open if not. */
  onUpdateProfile?: (changes: { bio: string; currentVibe: string }) => Promise<boolean>;
  onExportAllData?: () => void;
  onShowToast: (msg: string) => void;
  onScrollDirection?: (dir: 'up' | 'down', atTop: boolean) => void;
}

type ProfileSection = 'bits' | 'discussions' | 'circle';

export const ProfileView: React.FC<ProfileViewProps> = ({
  profile,
  friendsMap,
  isOwnProfile,
  openedPosts,
  onOpenPost,
  onBack,
  onSelectFriend,
  onOpenSettings,
  circleContent,
  onOpenMenu,
  onRefresh,
  onEditAvatar,
  onUpdateProfile,
  onExportAllData,
  onShowToast,
  onScrollDirection,
}) => {
  const [section, setSection] = useState<ProfileSection>('bits');
  // Kept while the person looks at another page
  const [draft, setDraft] = useDraft<{ bio: string; vibe: string } | null>('profile', null);
  const editing = isOwnProfile && draft !== null;
  const [saving, setSaving] = useState(false);
  // Ref instead of state to avoid 120Hz scroll re-renders (Fixes M-P2-2!)
  const lastScrollTopRef = useRef(0);

  const { posts: loadedPosts, counts: loadedCounts, status, cursor, hasMore, loadMore, tryAgain, reload } = useAuthorPosts(profile.id);
  const refresh = useRefresh(() => Promise.all([reload(), onRefresh?.()]));
  const scrollRef = useRef<HTMLDivElement>(null);
  const posts = loadedPosts.flatMap((p) => (openedPosts?.[p.id] === null ? [] : openedPosts?.[p.id] ?? p));
  const gone = loadedPosts.filter((p) => openedPosts?.[p.id] === null);
  const goneTalk = gone.filter((p) => p.type === 'discussion').length;
  const counts = loadedCounts && {
    bits: loadedCounts.bits - (gone.length - goneTalk),
    talk: loadedCounts.talk - goneTalk,
  };
  const mediaPosts = posts.filter((p) => p.type !== 'discussion' && (p.mediaUrl || p.videoUrl));
  const discussionPosts = posts.filter((p) => p.type === 'discussion');

  // Both tabs share one list, so a tab can be empty while its posts are further down: fetch on
  const shownPosts = section === 'bits' ? mediaPosts : discussionPosts;
  const expected = counts ? (section === 'bits' ? counts.bits : counts.talk) : 0;
  const keepLooking = status === 'ready' && hasMore && shownPosts.length < Math.min(expected, 6);
  useEffect(() => {
    if (keepLooking) loadMore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keepLooking, posts.length]);

  const mutuals = profile.mutualFriendIds
    .map((id) => friendsMap[id])
    .filter((f): f is Friend => Boolean(f) && !f.isYou);

  const startEditing = () => setDraft({ bio: profile.bio, vibe: profile.currentVibe ?? '' });

  const { leave, question } = useAskBeforeLeaving(
    draft !== null && (draft.bio !== profile.bio || draft.vibe !== (profile.currentVibe ?? '')),
    "Your changes aren't saved yet."
  );

  const handleSaveProfile = async () => {
    if (!onUpdateProfile || !draft) return;
    playSoftTap();
    setSaving(true);
    const saved = await onUpdateProfile({ bio: draft.bio.trim(), currentVibe: draft.vibe.trim() });
    setSaving(false);
    if (saved) setDraft(null);
  };

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (!onScrollDirection) return;
    const top = e.currentTarget.scrollTop;
    if (top <= 12) {
      onScrollDirection('up', true);
    } else if (top > lastScrollTopRef.current + 8) {
      onScrollDirection('down', false);
    } else if (top < lastScrollTopRef.current - 8) {
      onScrollDirection('up', false);
    }
    lastScrollTopRef.current = top;
  };

  return (
    <div className="relative h-full w-full flex flex-col bg-[var(--bg-grouped)] overflow-hidden">
      {question}
      {/* Compact top navigation bar */}
      <div className="shrink-0 px-4 pt-2 pb-2 flex items-center justify-between gap-2 safe-top">
        {onBack ? (
          <motion.button
            type="button"
            whileTap={{ scale: 0.92 }}
            onClick={() => {
              playSoftTap();
              onBack();
            }}
            className="tap-area shrink-0 h-9 px-3 rounded-full bg-[var(--bg-card)] border border-[var(--separator)] text-[13.5px] font-semibold text-[var(--label-primary)] flex items-center gap-1 cursor-pointer shadow-2xs"
          >
            <ChevronLeft className="w-4 h-4 -ml-1" />
            <span>Back</span>
          </motion.button>
        ) : (
          <span className="text-[12px] font-semibold uppercase tracking-[0.07em] text-[var(--label-tertiary)] pl-1">
            Your Profile
          </span>
        )}

        <div className="min-w-0 flex items-center gap-2">
          {!isOwnProfile && (
            <span className="min-w-0 inline-flex items-center gap-1 text-[11px] font-medium px-2.5 py-1 rounded-full bg-[var(--bg-card)] border border-[var(--separator)] text-[var(--label-secondary)]">
              <EyeOff className="w-3 h-3 shrink-0" />
              <span className="truncate">Only shared friends shown</span>
            </span>
          )}

          {!isOwnProfile && onOpenMenu && (
            <motion.button
              type="button"
              whileTap={{ scale: 0.9 }}
              onClick={() => {
                playSoftTap();
                onOpenMenu();
              }}
              aria-label={`Options for ${profile.firstName}`}
              className="tap-area shrink-0 w-9 h-9 rounded-full bg-[var(--bg-card)] border border-[var(--separator)] text-[var(--label-primary)] flex items-center justify-center cursor-pointer shadow-2xs"
            >
              <MoreHorizontal className="w-4 h-4" />
            </motion.button>
          )}

          {isOwnProfile && onOpenSettings && (
            <motion.button
              type="button"
              whileTap={{ scale: 0.9 }}
              onClick={() => {
                playSoftTap();
                onOpenSettings();
              }}
              aria-label="Preferences"
              className="tap-area w-9 h-9 rounded-full bg-[var(--bg-card)] border border-[var(--separator)] text-[var(--label-primary)] flex items-center justify-center cursor-pointer shadow-2xs"
            >
              <Settings className="w-4 h-4" />
            </motion.button>
          )}
        </div>
      </div>

      {/* Scrollable Profile Body */}
      <PullToRefresh refresh={refresh} scrollRef={scrollRef} top="calc(env(safe-area-inset-top, 0px) + 54px)" />
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-4 pb-24 space-y-4"
      >
        {/* Personal Profile Hero Card */}
        <div className="ios-card rounded-[28px] p-5 space-y-4">
          <div className="flex items-start gap-3.5">
            {isOwnProfile && onEditAvatar ? (
              <EditableAvatar friend={profile} onEdit={onEditAvatar} />
            ) : (
              <Avatar friend={profile} size="lg" />
            )}
            <div className="flex-1 min-w-0 pt-0.5">
              <div className="flex items-center justify-between gap-2">
                <RefreshTitle
                  refresh={refresh}
                  className="min-w-0 font-display text-[22px] font-bold tracking-[-0.03em] text-[var(--label-primary)]"
                >
                  <span className="block truncate">{profile.name}</span>
                </RefreshTitle>
                {isOwnProfile && !editing && (
                  <button
                    type="button"
                    onClick={startEditing}
                    className="tap-area w-7 h-7 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] flex items-center justify-center cursor-pointer shrink-0"
                    aria-label="Edit profile"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {profile.currentVibe && (
                <span className="inline-flex items-center gap-1.5 mt-1 px-2.5 py-0.5 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] text-[11.5px] font-semibold">
                  <span className="w-1.5 h-1.5 rounded-full bg-current" />
                  {profile.currentVibe}
                </span>
              )}
            </div>
          </div>

          {/* Bio (editable on own profile) */}
          {editing ? (
            <div className="space-y-2">
              <input
                type="text"
                readOnly={saving}
                value={draft.vibe}
                onChange={(e) => setDraft({ ...draft, vibe: e.target.value })}
                aria-label="Right now"
                placeholder="Right now… (optional)"
                className="w-full h-10 rounded-[14px] bg-[var(--bg-secondary)] px-2.5 text-[16px] text-[var(--label-primary)] placeholder:text-[var(--label-tertiary)] outline-none"
              />
              <CharactersLeft text={draft.vibe} max={TEXT_LIMITS.vibe} />
              <textarea
                rows={2}
                readOnly={saving}
                value={draft.bio}
                onChange={(e) => setDraft({ ...draft, bio: e.target.value })}
                aria-label="About you"
                placeholder="A few words about you"
                className="w-full rounded-[14px] bg-[var(--bg-secondary)] p-2.5 text-[16px] text-[var(--label-primary)] outline-none resize-none"
                autoFocus
              />
              <CharactersLeft text={draft.bio} max={TEXT_LIMITS.bio} />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => leave(() => setDraft(null))}
                  className="tap-area px-3 py-1 rounded-full text-[12px] font-semibold text-[var(--label-secondary)] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={saving || isTooLong(draft.bio, TEXT_LIMITS.bio) || isTooLong(draft.vibe, TEXT_LIMITS.vibe)}
                  onClick={() => void handleSaveProfile()}
                  className="tap-area px-3 py-1 rounded-full bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  <Check className="w-3 h-3" />
                  {saving ? 'Saving…' : 'Save'}
                </button>
              </div>
            </div>
          ) : (
            (profile.bio || isOwnProfile) && (
              <p
                className={`text-[14.5px] leading-[1.45] ${
                  profile.bio ? 'text-[var(--label-secondary)]' : 'text-[var(--label-tertiary)]'
                }`}
              >
                {profile.bio || 'Tap the pencil to say something about yourself.'}
              </p>
            )
          )}

          {/* Connection context pill */}
          <div className="pt-2.5 border-t border-[var(--separator)] flex items-center justify-between gap-2 text-[12px] text-[var(--label-secondary)]">
            <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
              {!isOwnProfile && <Nfc className="w-3.5 h-3.5 text-[var(--warm-accent)] shrink-0" />}
              <span className="truncate">
                @{profile.handle}
                {!isOwnProfile && ` · Connected ${profile.metViaNfcDate}`}
              </span>
            </span>

            {isOwnProfile && onExportAllData && (
              <motion.button
                type="button"
                whileTap={{ scale: 0.94 }}
                onClick={() => {
                  playSoftTap();
                  onExportAllData();
                }}
                className="tap-area shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[11.5px] font-semibold cursor-pointer"
              >
                <Download className="w-3 h-3" />
                Download
              </motion.button>
            )}
          </div>
        </div>

        {/* Friend-Only Mutual Friends Strip (ZERO follower counts!) */}
        {!isOwnProfile && (
          <div className="ios-card rounded-[22px] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--label-primary)]">
                <Users className="w-3.5 h-3.5 text-[var(--warm-accent)]" />
                Mutual Friends
              </span>
              <span className="text-[11.5px] text-[var(--label-tertiary)]">
                {mutuals.length} shared
              </span>
            </div>

            {mutuals.length > 0 ? (
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                {mutuals.map((m) => (
                  <motion.button
                    key={m.id}
                    type="button"
                    whileTap={{ scale: 0.95 }}
                    onClick={() => {
                      playSoftTap();
                      onSelectFriend(m.id);
                    }}
                    className="tap-area shrink-0 inline-flex items-center gap-1.5 pl-1 pr-2.5 py-1 rounded-full bg-[var(--bg-secondary)] text-[12px] font-medium text-[var(--label-primary)] cursor-pointer"
                  >
                    <Avatar friend={m} size="xs" />
                    <span>{m.firstName}</span>
                  </motion.button>
                ))}
              </div>
            ) : (
              <p className="text-[12.5px] text-[var(--label-secondary)]">
                No mutual friends in common yet.
              </p>
            )}
          </div>
        )}

        {/* Segmented Control: Bits | Talk (| Circle on your own profile) + Scroll Feed button */}
        <div className="flex items-center gap-2">
          <div
            className={`relative flex-1 grid p-1 rounded-[16px] bg-[var(--bg-secondary)] ${
              isOwnProfile && circleContent ? 'grid-cols-3' : 'grid-cols-2'
            }`}
          >
            {(
              [
                { id: 'bits' as const, label: counts ? `Bits (${counts.bits})` : 'Bits' },
                { id: 'discussions' as const, label: counts ? `Talk (${counts.talk})` : 'Talk' },
                ...(isOwnProfile && circleContent ? [{ id: 'circle' as const, label: 'Circle' }] : []),
              ]
            ).map((seg) => {
              const active = section === seg.id;
              return (
                <button
                  key={seg.id}
                  type="button"
                  onClick={() => {
                    playSoftTap();
                    setSection(seg.id);
                  }}
                  className={`tap-area z-10 py-1.5 text-[12.5px] font-semibold rounded-[12px] transition-colors cursor-pointer ${
                    active ? 'text-[var(--label-primary)]' : 'text-[var(--label-secondary)]'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId={`profile-seg-${profile.id}`}
                      transition={{ type: 'spring', stiffness: 480, damping: 34 }}
                      className="absolute inset-0 -z-10 rounded-[12px] bg-[var(--bg-card)] shadow-2xs"
                    />
                  )}
                  {seg.label}
                </button>
              );
            })}
          </div>
          {section !== 'circle' && onOpenPost && posts.length > 0 && (
            <motion.button
              type="button"
              whileTap={{ scale: 0.94 }}
              onClick={() => {
                playSoftTap();
                onOpenPost(posts[0], {
                  authorId: profile.id,
                  filter: 'all',
                  posts,
                  cursor,
                });
              }}
              aria-label={`Scroll ${isOwnProfile ? 'your' : `${profile.firstName}'s`} feed`}
              className="tap-area shrink-0 h-[38px] px-3 rounded-[14px] bg-[var(--warm-tint)] text-[var(--warm-accent)] text-[12px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Layers className="w-3.5 h-3.5" aria-hidden />
              <span>Feed</span>
            </motion.button>
          )}
        </div>

        {/* Section Content */}
        {section === 'bits' && (
          mediaPosts.length === 0 ? status !== 'ready' || keepLooking ? null : (
            <div className="ios-card rounded-[22px] p-6 text-center text-[13.5px] text-[var(--label-secondary)]">
              No photo or video bits shared yet.
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2.5">
              {mediaPosts.map((p) => (
                <PostGuard key={p.id} post={p}>
                  <PictureTile
                    post={p}
                    onOpen={
                      onOpenPost
                        ? (post) =>
                            onOpenPost(post, {
                              authorId: profile.id,
                              filter: 'bits',
                              posts: mediaPosts,
                              cursor,
                            })
                        : undefined
                    }
                  />
                </PostGuard>
              ))}
            </div>
          )
        )}

        {section === 'discussions' && (
          discussionPosts.length === 0 ? status !== 'ready' || keepLooking ? null : (
            <div className="ios-card rounded-[22px] p-6 text-center text-[13.5px] text-[var(--label-secondary)]">
              No discussions started yet.
            </div>
          ) : (
            <div className="space-y-2.5">
              {discussionPosts.map((p) => (
                <PostGuard key={p.id} post={p}>
                  <TalkTile
                    post={p}
                    onOpen={
                      onOpenPost
                        ? (post) =>
                            onOpenPost(post, {
                              authorId: profile.id,
                              filter: 'discussions',
                              posts: discussionPosts,
                              cursor,
                            })
                        : undefined
                    }
                  />
                </PostGuard>
              ))}
            </div>
          )
        )}

        {section === 'circle' && circleContent}

        {section !== 'circle' && (status === 'loading' || keepLooking ? (
          <div className="py-4 flex justify-center text-[var(--label-tertiary)]">
            <Loader2 className="w-5 h-5 animate-spin" aria-label="Loading posts" />
          </div>
        ) : status === 'failed' ? (
          <div role="status" className="text-center space-y-2">
            <p className="text-[13px] text-[var(--label-secondary)]">
              Couldn&apos;t load {posts.length > 0 ? 'older' : 'these'} posts
            </p>
            <TryAgainButton
              onTry={tryAgain}
              className="tap-area px-4 h-9 bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[12.5px]"
            />
          </div>
        ) : hasMore ? (
          <div className="text-center">
            <button
              type="button"
              onClick={() => {
                playSoftTap();
                loadMore();
              }}
              className="tap-area px-4 h-9 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[12.5px] font-semibold cursor-pointer"
            >
              Show older
            </button>
          </div>
        ) : null)}
      </div>
    </div>
  );
};
