import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { motion } from 'framer-motion';
import { Clock, CornerDownRight, MessageCircle, Mic, Play, Users } from 'lucide-react';
import { bitsApi } from '../api/client';
import { ActivityItem, ActivityReplyTarget, ActivityTimelineEntry, Friend } from '../types';
import { AppLink, parseAppLink } from '../utils/appLink';
import { playSoftTap } from '../utils/sound';
import { timeAgo } from '../utils/timeLabels';
import { useList } from '../utils/useList';
import { formatAudioTime } from './AudioBubble';
import { Avatar } from './Avatar';
import { LoadFailed, Loading } from './FormParts';
import { PullToRefresh, RefreshTitle } from './PullToRefresh';

interface ActivityTabProps {
  friendsMap: Record<string, Friend>;
  /** Incremented by live SSE events (new posts, comments, activity) so the chat stays fresh. */
  liveVersion?: number;
  onOpen: (link: AppLink) => void;
  onUnreadChange: (unread: number) => void;
  onScrollDirection?: (dir: 'up' | 'down', atTop: boolean) => void;
}

type FallbackEntry = {
  kind: 'notification';
  id: string;
  actorId: string | null;
  body: string;
  url: string;
  createdAt: number;
  isUnread: boolean;
  notifKind: ActivityItem['kind'];
};

type RenderEntry = ActivityTimelineEntry | FallbackEntry;

const TIME_GAP_MS = 45 * 60_000;

function formatDividerTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();

  const clock = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (sameDay) return `Today · ${clock}`;
  if (isYesterday) return `Yesterday · ${clock}`;
  const day = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `${day} · ${clock}`;
}

/** Converts legacy notification-only responses (e.g. simple mocks) into chronological entries. */
function notificationsToEntries(notifications: ActivityItem[]): RenderEntry[] {
  return [...notifications]
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((n) => {
      if (n.kind === 'daily_prompt' || n.kind === 'nfc_connect') {
        return {
          kind: 'system' as const,
          id: `sys_${n.id}`,
          eventKind: n.kind,
          actorId: n.actorId,
          body: n.kind === 'daily_prompt' ? 'The Daily Prompt was here' : n.body,
          url: n.url,
          createdAt: n.createdAt,
          isUnread: n.readAt === null,
        };
      }
      return {
        kind: 'notification' as const,
        id: n.id,
        actorId: n.actorId,
        body: n.body,
        url: n.url,
        createdAt: n.createdAt,
        isUnread: n.readAt === null,
        notifKind: n.kind,
      };
    });
}

/** Compact iMessage-style quoted reference header shown above comments and video replies. */
const ReplyQuoteHeader: React.FC<{
  target: ActivityReplyTarget;
  friendsMap: Record<string, Friend>;
  alignRight: boolean;
}> = ({ target, friendsMap, alignRight }) => {
  const refPersonId = target.parentAuthorId ?? target.postAuthorId;
  const refPerson = refPersonId ? friendsMap[refPersonId] : undefined;
  const label = target.hidden
    ? `Replied to ${target.snippet}`
    : target.parentSnippet
      ? `Replied to ${refPerson ? (refPerson.isYou ? 'you' : refPerson.firstName) : 'a comment'}`
      : `Replied to ${refPerson ? (refPerson.isYou ? 'your bit' : `${refPerson.firstName}'s bit`) : 'a bit'}`;
  const previewText = target.parentSnippet ?? (target.hidden ? undefined : target.snippet);
  const thumb = !target.parentSnippet ? target.thumbUrl ?? target.proxyDataUrl : undefined;

  return (
    <div className={`flex flex-col ${alignRight ? 'items-end' : 'items-start'} max-w-[238px]`}>
      <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-[var(--label-tertiary)] px-1 mb-0.5">
        <CornerDownRight className="w-2.5 h-2.5 shrink-0" aria-hidden />
        <span className="truncate">{label}</span>
      </span>

      <div className={`relative flex items-end ${alignRight ? 'flex-row-reverse' : 'flex-row'}`}>
        {/* Subtle curved iMessage reply connector stem */}
        <svg
          aria-hidden="true"
          width="14"
          height="20"
          viewBox="0 0 14 20"
          className={`shrink-0 text-[var(--label-tertiary)]/40 -mb-2 ${alignRight ? '-ml-0.5 scale-x-[-1]' : '-mr-0.5'}`}
        >
          <path
            d="M12 2 C4 2, 3 6, 3 19"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>

        <div className="rounded-[14px] bg-[var(--bg-secondary)]/85 border border-[var(--separator)] px-2.5 py-1.5 flex items-center gap-2 max-w-[220px] opacity-80">
          {thumb && (
            <img
              src={thumb}
              alt=""
              aria-hidden="true"
              className="w-6 h-7 rounded-[6px] object-cover shrink-0 bg-black/20"
            />
          )}
          {previewText && (
            <span className="text-[11.5px] leading-snug text-[var(--label-secondary)] line-clamp-1 break-words">
              {previewText}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};

/**
 * Full-page chronological group-chat Activity view to the left of the Today feed:
 * - Friends' posts & comments sit compactly on the LEFT
 * - Your posts & comments sit compactly on the RIGHT
 * - Comments appear chronologically (newest at bottom) styled like iMessage replies
 * - Tapping any bubble jumps straight to that post, comment thread, profile, or Daily Prompt
 */
export const ActivityTab: React.FC<ActivityTabProps> = ({
  friendsMap,
  liveVersion = 0,
  onOpen,
  onUnreadChange,
  onScrollDirection,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastScrollRef = useRef(0);
  const didInitialScrollRef = useRef(false);
  const reportUnread = useRef(onUnreadChange);
  reportUnread.current = onUnreadChange;

  const load = useCallback(async (): Promise<RenderEntry[]> => {
    const { unread, notifications, timeline } = await bitsApi.getActivity({ timeline: true });
    reportUnread.current(unread);
    if (unread > 0) {
      // Clear the red dot once the Activity page is on screen while keeping "New" markers for this visit
      bitsApi.markActivityRead({ all: true }).then(
        (res) => reportUnread.current(res.unread),
        () => {}
      );
    }
    if (Array.isArray(timeline)) return timeline;
    return notificationsToEntries(notifications);
  }, []);

  const { items, error, retry, refresh } = useList<RenderEntry>(load);

  // Refresh quietly when live circle events arrive while viewing the Activity page
  const prevVersionRef = useRef(liveVersion);
  useEffect(() => {
    if (liveVersion !== prevVersionRef.current) {
      prevVersionRef.current = liveVersion;
      void refresh.refresh();
    }
  }, [liveVersion, refresh]);

  // Auto-scroll to the bottom (newest messages) on initial open, just like iMessage
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !items || items.length === 0 || didInitialScrollRef.current) return;
    didInitialScrollRef.current = true;
    el.scrollTop = el.scrollHeight;
    lastScrollRef.current = el.scrollTop;
  }, [items]);

  const firstUnreadId = useMemo(() => items?.find((entry) => entry.isUnread)?.id ?? null, [items]);

  const openUrl = (url: string) => {
    playSoftTap();
    const link = parseAppLink(url);
    if (link) onOpen(link);
  };

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const top = el.scrollTop;
    const nearBottom = el.scrollHeight - el.clientHeight - top < 24;
    if (top <= 12 || nearBottom) {
      onScrollDirection?.('up', true);
    } else if (top > lastScrollRef.current + 12) {
      onScrollDirection?.('down', false);
    } else if (top < lastScrollRef.current - 12) {
      onScrollDirection?.('up', false);
    }
    lastScrollRef.current = top;
  };

  return (
    <section
      aria-label="Activity"
      data-testid="activity-tab"
      className="relative h-full w-full flex flex-col bg-[var(--bg-grouped)] overflow-hidden"
    >
      {/* Top Header */}
      <div className="shrink-0 px-4 pt-3 pb-2.5 border-b border-[var(--separator)] bg-[var(--glass-chrome)] backdrop-blur-xl safe-top">
        <div className="flex items-baseline justify-between gap-2">
          <RefreshTitle
            refresh={refresh}
            className="font-display text-[24px] font-bold tracking-[-0.025em] text-[var(--label-primary)]"
          >
            Activity
          </RefreshTitle>
          <span className="text-[11.5px] font-medium text-[var(--label-tertiary)]">
            Circle timeline
          </span>
        </div>
      </div>

      {/* Chronological Group-Chat Stream */}
      <div className="relative flex-1 min-h-0">
        <PullToRefresh refresh={refresh} scrollRef={scrollRef} top="0px" />
        <div
          ref={scrollRef}
          data-testid="activity-chat-scroller"
          onScroll={handleScroll}
          className="h-full overflow-y-auto no-scrollbar px-3.5 pt-3 pb-[calc(env(safe-area-inset-bottom,0px)+96px)]"
        >
          {error && !items ? (
            <div className="pt-8">
              <LoadFailed message={error} onRetry={retry} />
            </div>
          ) : !items ? (
            <div className="pt-8">
              <Loading />
            </div>
          ) : items.length === 0 ? (
            <div className="h-full min-h-[280px] flex flex-col items-center justify-center text-center px-6 space-y-1.5">
              <p className="text-[15.5px] font-semibold text-[var(--label-primary)]">Nothing here yet</p>
              <p className="text-[13.5px] text-[var(--label-secondary)] max-w-[260px] leading-snug">
                Posts, comments, replies and new friends in your circle show up here in order.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {items.map((entry, idx) => {
                const prev = idx > 0 ? items[idx - 1] : null;
                const showTimeDivider = !prev || entry.createdAt - prev.createdAt > TIME_GAP_MS;
                const showUnreadDivider = firstUnreadId === entry.id;

                const senderId =
                  entry.kind === 'post' || entry.kind === 'comment'
                    ? entry.authorId
                    : entry.kind === 'prompt_reply' || entry.kind === 'notification'
                      ? entry.actorId
                      : null;
                const prevSenderId =
                  prev && (prev.kind === 'post' || prev.kind === 'comment')
                    ? prev.authorId
                    : prev && (prev.kind === 'prompt_reply' || prev.kind === 'notification')
                      ? prev.actorId
                      : null;
                const groupedWithPrev = !showTimeDivider && !showUnreadDivider && senderId !== null && senderId === prevSenderId;

                return (
                  <React.Fragment key={entry.id}>
                    {showTimeDivider && (
                      <div className="py-1.5 flex justify-center">
                        <span className="text-[11px] font-medium text-[var(--label-tertiary)] tabular-nums">
                          {formatDividerTime(entry.createdAt)}
                        </span>
                      </div>
                    )}

                    {showUnreadDivider && (
                      <div
                        data-testid="activity-unread-divider"
                        className="py-1 flex items-center gap-2.5"
                      >
                        <div className="flex-1 h-px bg-[#c62828]/35" />
                        <span className="px-2.5 py-0.5 rounded-full bg-[#c62828]/14 text-[#e05252] text-[10.5px] font-bold uppercase tracking-[0.06em]">
                          New
                        </span>
                        <div className="flex-1 h-px bg-[#c62828]/35" />
                      </div>
                    )}

                    {entry.kind === 'system' ? (
                      <div className="py-1 flex justify-center">
                        <button
                          type="button"
                          onClick={() => openUrl(entry.url)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[var(--bg-secondary)]/85 border border-[var(--separator)] text-[12px] font-medium text-[var(--label-secondary)] active:scale-[0.98] transition-transform cursor-pointer"
                        >
                          {entry.eventKind === 'daily_prompt' ? (
                            <Clock className="w-3.5 h-3.5 text-[var(--warm-accent)] shrink-0" aria-hidden />
                          ) : (
                            <Users className="w-3.5 h-3.5 text-[var(--warm-accent)] shrink-0" aria-hidden />
                          )}
                          <span>{entry.body}</span>
                        </button>
                      </div>
                    ) : entry.kind === 'post' ? (
                      <PostChatBubble
                        entry={entry}
                        friendsMap={friendsMap}
                        showHeader={!groupedWithPrev}
                        onOpen={() => openUrl(entry.url)}
                      />
                    ) : entry.kind === 'comment' ? (
                      <CommentReplyBubble
                        entry={entry}
                        friendsMap={friendsMap}
                        showSender={!groupedWithPrev}
                        onOpen={() => openUrl(entry.url)}
                      />
                    ) : entry.kind === 'prompt_reply' ? (
                      <PromptReplyBubble
                        entry={entry}
                        friendsMap={friendsMap}
                        onOpen={() => openUrl(entry.url)}
                      />
                    ) : (
                      <FallbackNotifBubble
                        entry={entry}
                        friendsMap={friendsMap}
                        onOpen={() => openUrl(entry.url)}
                      />
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
};

const PostChatBubble: React.FC<{
  entry: Extract<ActivityTimelineEntry, { kind: 'post' }>;
  friendsMap: Record<string, Friend>;
  showHeader: boolean;
  onOpen: () => void;
}> = ({ entry, friendsMap, showHeader, onOpen }) => {
  const person = friendsMap[entry.authorId];
  const isRight = entry.isYou;
  const isVideo = entry.postType === 'video' || entry.postType === 'video-reply';
  const isDiscussion = entry.postType === 'discussion';
  const thumb = entry.mediaUrl ?? entry.proxyDataUrl;

  return (
    <div
      data-testid={`activity-post-${entry.postId}`}
      data-side={isRight ? 'right' : 'left'}
      className={`flex items-end gap-2 ${isRight ? 'justify-end' : 'justify-start'}`}
    >
      {!isRight && (
        <div className="w-7 shrink-0">
          {person ? <Avatar friend={person} size="xs" /> : <div className="w-7 h-7 rounded-full bg-[var(--bg-secondary)]" />}
        </div>
      )}

      <div className={`flex flex-col ${isRight ? 'items-end' : 'items-start'} max-w-[78%]`}>
        {!isRight && showHeader && person && (
          <span className="text-[11px] font-semibold text-[var(--label-tertiary)] px-1.5 mb-0.5">
            {person.firstName}
          </span>
        )}

        {entry.replyTo && (
          <ReplyQuoteHeader target={entry.replyTo} friendsMap={friendsMap} alignRight={isRight} />
        )}

        <motion.button
          type="button"
          whileTap={{ scale: 0.97 }}
          onClick={onOpen}
          className={`text-left overflow-hidden cursor-pointer transition-shadow ${
            isDiscussion
              ? `px-3.5 py-2.5 rounded-[20px] ${
                  isRight
                    ? 'rounded-br-[6px] bg-[var(--warm-accent)] text-[var(--warm-accent-fg)]'
                    : 'rounded-bl-[6px] bg-[var(--bg-card)] text-[var(--label-primary)] border border-[var(--separator)]'
                }`
              : `w-[154px] rounded-[20px] ${
                  isRight
                    ? 'rounded-br-[6px] ring-1.5 ring-[var(--warm-accent)]/50 bg-[var(--bg-card)]'
                    : 'rounded-bl-[6px] border border-[var(--separator)] bg-[var(--bg-card)]'
                }`
          } shadow-sm`}
        >
          {isDiscussion ? (
            <div className="space-y-1.5">
              {entry.text && (
                <p className="text-[14px] leading-snug break-words line-clamp-4">{entry.text}</p>
              )}
              {entry.hasVoiceMemo && (
                <span
                  className={`inline-flex items-center gap-1.5 text-[12px] font-semibold ${
                    isRight ? 'text-[var(--warm-accent-fg)]/85' : 'text-[var(--warm-accent)]'
                  }`}
                >
                  <Mic className="w-3.5 h-3.5" aria-hidden />
                  <span>Voice note{entry.voiceDurationSec ? ` · ${formatAudioTime(entry.voiceDurationSec)}` : ''}</span>
                </span>
              )}
            </div>
          ) : (
            <>
              <div className="relative w-full aspect-[4/5] bg-[#1b1a17] overflow-hidden">
                {thumb ? (
                  <img
                    src={thumb}
                    alt={entry.caption ?? (isVideo ? 'Video bit' : 'Photo bit')}
                    loading="lazy"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-white/50 text-[12px]">
                    {isVideo ? 'Video' : 'Photo'}
                  </div>
                )}

                {isVideo && (
                  <span className="absolute top-2 right-2 px-1.5 py-0.5 rounded-full bg-black/60 backdrop-blur-md text-white text-[10px] font-bold inline-flex items-center gap-1 tabular-nums">
                    <Play className="w-2.5 h-2.5 fill-current" aria-hidden />
                    {entry.durationSec ? formatAudioTime(entry.durationSec) : 'Video'}
                  </span>
                )}

                {entry.commentCount > 0 && (
                  <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded-full bg-black/60 backdrop-blur-md text-white text-[10px] font-semibold inline-flex items-center gap-1 tabular-nums">
                    <MessageCircle className="w-2.5 h-2.5" aria-hidden />
                    {entry.commentCount}
                  </span>
                )}
              </div>

              {entry.caption && (
                <p className="px-2.5 py-1.5 text-[12px] leading-snug text-[var(--label-primary)] line-clamp-2 break-words">
                  {entry.caption}
                </p>
              )}
            </>
          )}
        </motion.button>
      </div>
    </div>
  );
};

const CommentReplyBubble: React.FC<{
  entry: Extract<ActivityTimelineEntry, { kind: 'comment' }>;
  friendsMap: Record<string, Friend>;
  showSender: boolean;
  onOpen: () => void;
}> = ({ entry, friendsMap, showSender, onOpen }) => {
  const person = friendsMap[entry.authorId];
  const isRight = entry.isYou;

  return (
    <div
      data-testid={`activity-comment-${entry.commentId}`}
      data-side={isRight ? 'right' : 'left'}
      className={`flex items-end gap-2 ${isRight ? 'justify-end' : 'justify-start'}`}
    >
      {!isRight && (
        <div className="w-7 shrink-0">
          {person ? <Avatar friend={person} size="xs" /> : <div className="w-7 h-7 rounded-full bg-[var(--bg-secondary)]" />}
        </div>
      )}

      <div className={`flex flex-col ${isRight ? 'items-end' : 'items-start'} max-w-[80%]`}>
        {!isRight && showSender && person && (
          <span className="text-[11px] font-semibold text-[var(--label-tertiary)] px-1.5 mb-0.5">
            {person.firstName}
          </span>
        )}

        <ReplyQuoteHeader target={entry.target} friendsMap={friendsMap} alignRight={isRight} />

        <motion.button
          type="button"
          whileTap={{ scale: 0.97 }}
          onClick={onOpen}
          className={`mt-1 text-left cursor-pointer overflow-hidden shadow-sm ${
            entry.commentType === 'gif'
              ? `rounded-[18px] ${isRight ? 'rounded-br-[6px]' : 'rounded-bl-[6px]'} border border-[var(--separator)] bg-black/20`
              : `px-3.5 py-2 rounded-[20px] ${
                  isRight
                    ? 'rounded-br-[6px] bg-[var(--warm-accent)] text-[var(--warm-accent-fg)]'
                    : 'rounded-bl-[6px] bg-[var(--bg-card)] text-[var(--label-primary)] border border-[var(--separator)]'
                }`
          }`}
        >
          {entry.commentType === 'gif' && entry.gif ? (
            <div className="w-[152px] max-h-[160px] bg-black/25 overflow-hidden">
              {entry.gif.mp4Url ? (
                <video
                  src={entry.gif.mp4Url}
                  poster={entry.gif.webpUrl}
                  autoPlay
                  loop
                  muted
                  playsInline
                  aria-label={entry.gif.title}
                  className="w-full h-full object-cover"
                />
              ) : entry.gif.webpUrl ? (
                <img
                  src={entry.gif.webpUrl}
                  alt={entry.gif.title}
                  className="w-full h-full object-cover"
                />
              ) : (
                <span className="block px-3 py-2 text-[12px] text-[var(--label-secondary)]">GIF</span>
              )}
            </div>
          ) : entry.commentType === 'audio' ? (
            <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold">
              <Mic className="w-3.5 h-3.5" aria-hidden />
              <span>Voice comment{entry.audioDurationSec ? ` · ${formatAudioTime(entry.audioDurationSec)}` : ''}</span>
            </span>
          ) : (
            <p className="text-[14px] leading-snug break-words">{entry.text}</p>
          )}
        </motion.button>
      </div>
    </div>
  );
};

const PromptReplyBubble: React.FC<{
  entry: Extract<ActivityTimelineEntry, { kind: 'prompt_reply' }>;
  friendsMap: Record<string, Friend>;
  onOpen: () => void;
}> = ({ entry, friendsMap, onOpen }) => {
  const person = friendsMap[entry.actorId];
  return (
    <div data-side="left" className="flex items-end gap-2 justify-start">
      <div className="w-7 shrink-0">
        {person ? <Avatar friend={person} size="xs" /> : <div className="w-7 h-7 rounded-full bg-[var(--bg-secondary)]" />}
      </div>
      <div className="flex flex-col items-start max-w-[78%]">
        <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-[var(--label-tertiary)] px-1 mb-0.5">
          <Clock className="w-2.5 h-2.5 text-[var(--warm-accent)]" aria-hidden />
          <span>Daily Prompt reply</span>
        </span>
        <motion.button
          type="button"
          whileTap={{ scale: 0.97 }}
          onClick={onOpen}
          className="text-left rounded-[20px] rounded-bl-[6px] bg-[var(--bg-card)] border border-[var(--separator)] overflow-hidden shadow-sm cursor-pointer"
        >
          {entry.thumbUrl && (
            <div className="relative w-[136px] aspect-[4/5] bg-[#1b1a17]">
              <img src={entry.thumbUrl} alt={entry.body} className="w-full h-full object-cover" />
              {entry.mediaType === 'video' && (
                <span className="absolute top-2 right-2 w-5 h-5 rounded-full bg-black/60 text-white flex items-center justify-center">
                  <Play className="w-2.5 h-2.5 fill-current" aria-hidden />
                </span>
              )}
            </div>
          )}
          <p className="px-3 py-2 text-[13px] leading-snug text-[var(--label-primary)]">{entry.body}</p>
        </motion.button>
      </div>
    </div>
  );
};

const FallbackNotifBubble: React.FC<{
  entry: FallbackEntry;
  friendsMap: Record<string, Friend>;
  onOpen: () => void;
}> = ({ entry, friendsMap, onOpen }) => {
  const person = entry.actorId ? friendsMap[entry.actorId] : undefined;
  return (
    <div data-side="left" className="flex items-end gap-2 justify-start">
      <div className="w-7 shrink-0">
        {person ? <Avatar friend={person} size="xs" /> : <div className="w-7 h-7 rounded-full bg-[var(--bg-secondary)]" />}
      </div>
      <motion.button
        type="button"
        whileTap={{ scale: 0.97 }}
        onClick={onOpen}
        className="max-w-[80%] text-left rounded-[20px] rounded-bl-[6px] bg-[var(--bg-card)] border border-[var(--separator)] px-3.5 py-2.5 shadow-sm cursor-pointer space-y-0.5"
      >
        <span className="block text-[14px] leading-snug text-[var(--label-primary)] break-words">
          {entry.body}
        </span>
        <span className="block text-[11px] text-[var(--label-tertiary)]">{timeAgo(entry.createdAt)}</span>
      </motion.button>
    </div>
  );
};
