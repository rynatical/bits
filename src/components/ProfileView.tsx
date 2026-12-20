import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Check,
  ChevronLeft,
  Download,
  EyeOff,
  Loader2,
  MessageSquareText,
  Nfc,
  Pencil,
  Play,
  Settings,
  Shield,
  Users,
  X,
} from 'lucide-react';
import { Friend } from '../types';
import { AudioBubble, formatAudioTime } from './AudioBubble';
import { Avatar, EditableAvatar } from './Avatar';
import { playSoftTap } from '../utils/sound';
import { useAuthorPosts } from '../utils/useAuthorPosts';

interface ProfileViewProps {
  profile: Friend;
  friendsMap: Record<string, Friend>;
  isOwnProfile: boolean;
  onBack?: () => void;
  onSelectFriend: (friendId: string) => void;
  onOpenSettings?: () => void;
  onEditAvatar?: () => void;
  /** Resolves to whether it was saved; the editor stays open if not. */
  onUpdateProfile?: (changes: { bio: string; currentVibe: string }) => Promise<boolean>;
  onExportAllData?: () => void;
  onShowToast: (msg: string) => void;
  onScrollDirection?: (dir: 'up' | 'down', atTop: boolean) => void;
}

type ProfileSection = 'bits' | 'discussions';

export const ProfileView: React.FC<ProfileViewProps> = ({
  profile,
  friendsMap,
  isOwnProfile,
  onBack,
  onSelectFriend,
  onOpenSettings,
  onEditAvatar,
  onUpdateProfile,
  onExportAllData,
  onShowToast,
  onScrollDirection,
}) => {
  const [section, setSection] = useState<ProfileSection>('bits');
  const [editing, setEditing] = useState(false);
  const [bioDraft, setBioDraft] = useState('');
  const [vibeDraft, setVibeDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [lightboxMedia, setLightboxMedia] = useState<{
    url?: string;
    videoUrl?: string;
    caption?: string;
    timestamp: string;
    isVideo?: boolean;
  } | null>(null);
  // Ref instead of state to avoid 120Hz scroll re-renders (Fixes M-P2-2!)
  const lastScrollTopRef = useRef(0);

  const { posts, counts, status, hasMore, loadMore } = useAuthorPosts(profile.id);
  const mediaPosts = posts.filter((p) => p.type !== 'discussion' && (p.mediaUrl || p.videoUrl));
  const discussionPosts = posts.filter((p) => p.type === 'discussion');

  // Both tabs share one list, so a tab can be empty while its posts are further down: fetch on
  const shownPosts = section === 'bits' ? mediaPosts : discussionPosts;
  const expected = counts ? (section === 'bits' ? counts.bits : counts.talk) : 0;
  const keepLooking = status === 'ready' && hasMore && shownPosts.length < Math.min(expected, 6);
  useEffect(() => {
    if (keepLooking) void loadMore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keepLooking, posts.length]);

  const mutuals = profile.mutualFriendIds
    .map((id) => friendsMap[id])
    .filter((f): f is Friend => Boolean(f) && !f.isYou);

  const startEditing = () => {
    setBioDraft(profile.bio);
    setVibeDraft(profile.currentVibe ?? '');
    setEditing(true);
  };

  const handleSaveProfile = async () => {
    if (!onUpdateProfile) return;
    playSoftTap();
    setSaving(true);
    const saved = await onUpdateProfile({ bio: bioDraft.trim(), currentVibe: vibeDraft.trim() });
    setSaving(false);
    if (saved) setEditing(false);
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
      {/* Compact top navigation bar */}
      <div className="shrink-0 px-4 pt-2 pb-2 flex items-center justify-between safe-top">
        {onBack ? (
          <motion.button
            type="button"
            whileTap={{ scale: 0.92 }}
            onClick={() => {
              playSoftTap();
              onBack();
            }}
            className="h-9 px-3 rounded-full bg-[var(--bg-card)] border border-[var(--separator)] text-[13.5px] font-semibold text-[var(--label-primary)] flex items-center gap-1 cursor-pointer shadow-2xs"
          >
            <ChevronLeft className="w-4 h-4 -ml-1" />
            <span>Back</span>
          </motion.button>
        ) : (
          <span className="text-[12px] font-semibold uppercase tracking-[0.07em] text-[var(--label-tertiary)] pl-1">
            Your Profile
          </span>
        )}

        <div className="flex items-center gap-1.5">
          {!isOwnProfile && (
            <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2.5 py-1 rounded-full bg-[var(--bg-card)] border border-[var(--separator)] text-[var(--label-secondary)]">
              <EyeOff className="w-3 h-3" />
              Only shared friends shown
            </span>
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
              className="w-9 h-9 rounded-full bg-[var(--bg-card)] border border-[var(--separator)] text-[var(--label-primary)] flex items-center justify-center cursor-pointer shadow-2xs"
            >
              <Settings className="w-4 h-4" />
            </motion.button>
          )}
        </div>
      </div>

      {/* Scrollable Profile Body */}
      <div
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
                <h2 className="font-display text-[22px] font-bold tracking-[-0.03em] text-[var(--label-primary)] truncate">
                  {profile.name}
                </h2>
                {isOwnProfile && !editing && (
                  <button
                    type="button"
                    onClick={startEditing}
                    className="w-7 h-7 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] flex items-center justify-center cursor-pointer shrink-0"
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
                maxLength={40}
                value={vibeDraft}
                onChange={(e) => setVibeDraft(e.target.value)}
                aria-label="Right now"
                placeholder="Right now… (optional)"
                className="w-full h-10 rounded-[14px] bg-[var(--bg-secondary)] px-2.5 text-[16px] text-[var(--label-primary)] placeholder:text-[var(--label-tertiary)] outline-none"
              />
              <textarea
                rows={2}
                maxLength={220}
                value={bioDraft}
                onChange={(e) => setBioDraft(e.target.value)}
                aria-label="About you"
                placeholder="A few words about you"
                className="w-full rounded-[14px] bg-[var(--bg-secondary)] p-2.5 text-[16px] text-[var(--label-primary)] outline-none resize-none"
                autoFocus
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="px-3 py-1 rounded-full text-[12px] font-semibold text-[var(--label-secondary)] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveProfile()}
                  className="px-3 py-1 rounded-full bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold flex items-center gap-1 cursor-pointer"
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
                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[11.5px] font-semibold cursor-pointer"
              >
                <Download className="w-3 h-3" />
                Export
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
                    className="shrink-0 inline-flex items-center gap-1.5 pl-1 pr-2.5 py-1 rounded-full bg-[var(--bg-secondary)] text-[12px] font-medium text-[var(--label-primary)] cursor-pointer"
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

        {/* Segmented Control: Bits | Talk (Daily Prompts stay ephemeral & never clutter your profile!) */}
        <div className="relative grid grid-cols-2 p-1 rounded-[16px] bg-[var(--bg-secondary)]">
          {(
            [
              { id: 'bits', label: counts ? `Bits (${counts.bits})` : 'Bits' },
              { id: 'discussions', label: counts ? `Talk (${counts.talk})` : 'Talk' },
            ] as const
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
                className={`relative z-10 py-1.5 text-[12.5px] font-semibold rounded-[12px] transition-colors cursor-pointer ${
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

        {/* Section Content */}
        {section === 'bits' && (
          mediaPosts.length === 0 ? status !== 'ready' || keepLooking ? null : (
            <div className="ios-card rounded-[22px] p-6 text-center text-[13.5px] text-[var(--label-secondary)]">
              No photo or video bits shared yet.
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2.5">
              {mediaPosts.map((p) => {
                const isVid = p.type === 'video' || p.type === 'video-reply';
                const resolvedPhotoUrl = p.mediaUrl;
                const resolvedVideoUrl = p.videoUrl;
                return (
                  <motion.button
                    key={p.id}
                    type="button"
                    whileTap={{ scale: 0.96 }}
                    onClick={() => {
                      playSoftTap();
                      if (resolvedPhotoUrl || resolvedVideoUrl) {
                        setLightboxMedia({
                          url: resolvedPhotoUrl,
                          videoUrl: isVid ? resolvedVideoUrl : undefined,
                          caption: p.caption,
                          timestamp: p.timestamp,
                          isVideo: isVid,
                        });
                      }
                    }}
                    className="relative aspect-[4/5] rounded-[20px] overflow-hidden bg-[var(--bg-secondary)] border border-[var(--separator)] cursor-pointer protected-media text-left"
                  >
                    {resolvedPhotoUrl ? (
                      <img
                        src={resolvedPhotoUrl}
                        alt={p.caption ?? 'Bit'}
                        draggable={false}
                        className="w-full h-full object-cover"
                      />
                    ) : resolvedVideoUrl ? (
                      <video
                        src={resolvedVideoUrl}
                        muted
                        playsInline
                        preload="metadata"
                        className="w-full h-full object-cover"
                      />
                    ) : null}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent" />
                    {isVid && (
                      <span className="absolute top-2 right-2 px-2 py-0.5 rounded-full bg-black/55 backdrop-blur-md text-white text-[10px] font-semibold inline-flex items-center gap-0.5">
                        <Play className="w-2.5 h-2.5 fill-current" />
                        {p.durationSec !== undefined && formatAudioTime(p.durationSec)}
                      </span>
                    )}
                    <div className="absolute bottom-2 left-2.5 right-2.5">
                      <p className="text-[11px] font-medium text-white/80">{p.timestamp}</p>
                      {p.caption && (
                        <p className="text-[12px] text-white line-clamp-2 leading-snug mt-0.5">
                          {p.caption}
                        </p>
                      )}
                    </div>
                  </motion.button>
                );
              })}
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
                <div key={p.id} className="ios-card rounded-[22px] p-4 space-y-2">
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="inline-flex items-center gap-1 font-semibold text-[var(--warm-accent)]">
                      <MessageSquareText className="w-3.5 h-3.5" />
                      {!p.text && p.voiceMemo ? 'Voice Memo' : 'Talk'}
                    </span>
                    <span className="text-[var(--label-tertiary)]">{p.timestamp}</span>
                  </div>
                  {p.text && (
                    <p className="text-[15px] leading-snug text-[var(--label-primary)]">{p.text}</p>
                  )}
                  {p.voiceMemo?.audioUrl ? (
                    <div className="pt-0.5">
                      <AudioBubble
                        audioUrl={p.voiceMemo.audioUrl}
                        durationSec={p.voiceMemo.durationSec}
                        bars={p.voiceMemo.bars.filter((_, i) => i % 2 === 0)}
                        compact
                      />
                      {!p.text && p.voiceMemo.autoCaption && (
                        <p className="text-[12.5px] leading-snug text-[var(--label-secondary)] line-clamp-2 mt-1.5">
                          &ldquo;{p.voiceMemo.autoCaption}&rdquo;
                        </p>
                      )}
                    </div>
                  ) : (
                    p.voiceMemo && (
                      <p className="text-[13px] text-[var(--label-tertiary)]">This recording is not available.</p>
                    )
                  )}
                  {(() => {
                    const count = p.commentCount ?? p.replies.length;
                    return (
                      <p className="text-[12px] text-[var(--label-secondary)]">
                        {count} {count === 1 ? 'reply' : 'replies'} in circle
                      </p>
                    );
                  })()}
                </div>
              ))}
            </div>
          )
        )}

        {status === 'loading' || keepLooking ? (
          <div className="py-4 flex justify-center text-[var(--label-tertiary)]">
            <Loader2 className="w-5 h-5 animate-spin" aria-label="Loading posts" />
          </div>
        ) : status === 'failed' || hasMore ? (
          <div className="text-center space-y-2">
            {status === 'failed' && (
              <p className="text-[13px] text-[var(--label-secondary)]">Could not load these posts.</p>
            )}
            <button
              type="button"
              onClick={() => {
                playSoftTap();
                void loadMore();
              }}
              className="px-4 h-9 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[12.5px] font-semibold cursor-pointer"
            >
              {status === 'failed' ? 'Try again' : 'Show older'}
            </button>
          </div>
        ) : null}
      </div>

      {/* Crisp Lightbox Modal when inspecting a photo/video from a profile grid */}
      <AnimatePresence>
        {lightboxMedia && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setLightboxMedia(null)}
            className="absolute inset-0 z-50 bg-black/88 backdrop-blur-xl p-4 flex flex-col justify-between"
          >
            <div className="flex items-center justify-between safe-top pt-2">
              <span className="text-[13px] font-medium text-white/80">
                {profile.name} · {lightboxMedia.timestamp}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isOwnProfile) {
                      const a = document.createElement('a');
                      const isVidDownload = Boolean(lightboxMedia.isVideo && lightboxMedia.videoUrl);
                      const targetHref = isVidDownload ? lightboxMedia.videoUrl : lightboxMedia.url;
                      if (targetHref) {
                        a.href = targetHref;
                        a.download = isVidDownload ? 'bits-original.mp4' : 'bits-original.jpg';
                        a.click();
                        onShowToast(isVidDownload ? 'Saved your original video' : 'Saved your original photo');
                      }
                    } else {
                      onShowToast(`Protected · Only ${profile.firstName} can save this`);
                    }
                  }}
                  className="h-8 px-3 rounded-full bg-white/15 text-white text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  {isOwnProfile ? (
                    <>
                      <Download className="w-3.5 h-3.5" />
                      Save
                    </>
                  ) : (
                    <>
                      <Shield className="w-3.5 h-3.5" />
                      Protected
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxMedia(null)}
                  className="w-8 h-8 rounded-full bg-white/15 text-white flex items-center justify-center cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div
              onClick={(e) => e.stopPropagation()}
              className="relative my-auto rounded-[24px] overflow-hidden max-h-[68%] protected-media"
            >
              {lightboxMedia.isVideo && lightboxMedia.videoUrl ? (
                <video
                  key={lightboxMedia.videoUrl}
                  src={lightboxMedia.videoUrl}
                  poster={lightboxMedia.url}
                  autoPlay
                  loop
                  muted
                  playsInline
                  className="w-full h-full object-cover"
                />
              ) : (
                lightboxMedia.url && (
                  <img
                    src={lightboxMedia.url}
                    alt={lightboxMedia.caption ?? ''}
                    draggable={false}
                    className={`w-full h-full object-cover ${
                      lightboxMedia.isVideo ? 'animate-video-motion' : ''
                    }`}
                  />
                )
              )}
            </div>

            <div className="pb-4 safe-bottom text-center">
              {lightboxMedia.caption && (
                <p className="text-[14.5px] text-white/90">{lightboxMedia.caption}</p>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
