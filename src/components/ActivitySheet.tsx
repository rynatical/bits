import React, { useCallback, useRef } from 'react';
import { Bell, Clock } from 'lucide-react';
import { bitsApi } from '../api/client';
import { ActivityItem, Friend } from '../types';
import { AppLink, parseAppLink } from '../utils/appLink';
import { playSoftTap } from '../utils/sound';
import { timeAgo } from '../utils/timeAgo';
import { useList } from '../utils/useList';
import { Avatar } from './Avatar';
import { LoadFailed, Loading } from './FormParts';
import { PullToRefresh } from './PullToRefresh';
import { Sheet } from './Sheet';

/** Opens the activity list and shows how many entries are new. */
export const ActivityBell: React.FC<{ unread: number; onClick: () => void; className?: string }> = ({
  unread,
  onClick,
  className = '',
}) => (
  <button
    type="button"
    onClick={() => {
      playSoftTap();
      onClick();
    }}
    aria-label={unread > 0 ? `Activity, ${unread} new` : 'Activity'}
    className={`relative w-11 h-11 rounded-full flex items-center justify-center cursor-pointer ${className}`}
  >
    <Bell className="w-5 h-5" aria-hidden />
    {unread > 0 && (
      <span className="absolute top-0.5 right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#c62828] text-white text-[11px] font-bold leading-[18px] text-center tabular-nums">
        {unread > 9 ? '9+' : unread}
      </span>
    )}
  </button>
);

interface ActivitySheetProps {
  friendsMap: Record<string, Friend>;
  onClose: () => void;
  onOpen: (link: AppLink) => void;
  onUnreadChange: (unread: number) => void;
}

/** What friends did that has to do with you, newest first. A tap opens it. */
export const ActivitySheet: React.FC<ActivitySheetProps> = ({ friendsMap, onClose, onOpen, onUnreadChange }) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const reportUnread = useRef(onUnreadChange);
  reportUnread.current = onUnreadChange;

  const load = useCallback(async () => {
    const { unread, notifications } = await bitsApi.getActivity();
    reportUnread.current(unread);
    if (unread > 0) {
      // They are on screen now. The "New" marks stay until the list is loaded again.
      bitsApi.markActivityRead({ all: true }).then(
        (res) => reportUnread.current(res.unread),
        () => {} // the count simply stays until next time
      );
    }
    return notifications;
  }, []);
  const { items, error, retry, refresh } = useList<ActivityItem>(load);

  return (
    <Sheet
      tall
      title="Activity"
      onClose={onClose}
      scrollRef={scrollRef}
      overlay={<PullToRefresh refresh={refresh} scrollRef={scrollRef} top="0px" />}
    >
      {error && !items ? (
        <LoadFailed message={error} onRetry={retry} />
      ) : !items ? (
        <Loading />
      ) : items.length === 0 ? (
        <div className="py-12 px-6 text-center space-y-1">
          <p className="text-[15px] font-semibold">Nothing here yet</p>
          <p className="text-[13.5px] text-[var(--label-secondary)]">
            Comments, replies and new friends show up here.
          </p>
        </div>
      ) : (
        <div className="ios-card rounded-[22px] overflow-hidden divide-y divide-[var(--separator)] mb-4">
          {items.map((item) => {
            const person = item.actorId ? friendsMap[item.actorId] : undefined;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  playSoftTap();
                  const link = parseAppLink(item.url);
                  if (!link) return;
                  onClose();
                  onOpen(link);
                }}
                className="w-full min-h-16 px-4 py-2.5 flex items-center gap-3 text-left active:bg-[var(--bg-secondary)] cursor-pointer"
              >
                {person ? (
                  <Avatar friend={person} size="md" />
                ) : (
                  <span className="w-10 h-10 shrink-0 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center">
                    {item.kind === 'daily_prompt' ? (
                      <Clock className="w-5 h-5" aria-hidden />
                    ) : (
                      <Bell className="w-5 h-5" aria-hidden />
                    )}
                  </span>
                )}
                <span className="flex-1 min-w-0">
                  <span className="block text-[14px] leading-snug text-[var(--label-primary)] break-words">
                    {item.kind === 'daily_prompt' ? 'The Daily Prompt was here' : item.body}
                  </span>{' '}
                  <span className="block text-[12.5px] text-[var(--label-secondary)]">{timeAgo(item.createdAt)}</span>
                </span>
                {item.readAt === null && (
                  <span className="shrink-0 h-5 px-2 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] text-[11px] font-bold leading-5">
                    New
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </Sheet>
  );
};
