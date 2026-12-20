import React from 'react';
import { motion } from 'framer-motion';
import { ChevronRight, EyeOff, Link2, Nfc, Sparkles } from 'lucide-react';
import { Friend } from '../types';
import { Avatar } from './Avatar';
import { playSoftTap } from '../utils/sound';

interface CircleTabProps {
  friends: Friend[];
  friendsMap: Record<string, Friend>;
  onOpenNfc: () => void;
  onOpenInvites: () => void;
  onSelectFriend: (friendId: string) => void;
}

export const CircleTab: React.FC<CircleTabProps> = ({
  friends,
  friendsMap,
  onOpenNfc,
  onOpenInvites,
  onSelectFriend,
}) => {
  const realFriends = friends.filter((f) => !f.isYou);

  return (
    <div className="space-y-4 pb-6">
      {/* NFC Add Friend Card — Lives exclusively inside Circle */}
      <motion.button
        type="button"
        whileTap={{ scale: 0.98 }}
        transition={{ type: 'spring', stiffness: 460, damping: 32 }}
        onClick={() => {
          playSoftTap();
          onOpenNfc();
        }}
        className="w-full text-left relative overflow-hidden rounded-[26px] p-5 cursor-pointer shadow-md"
        style={{
          background: 'linear-gradient(135deg, #25231E 0%, #322E27 100%)',
        }}
      >
        <div
          className="pointer-events-none absolute -top-12 -right-10 w-40 h-40 rounded-full blur-2xl opacity-55"
          style={{
            background:
              'radial-gradient(circle, var(--warm-tint) 0%, transparent 72%)',
          }}
        />
        <div className="relative flex items-start justify-between gap-3">
          <div>
            <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-[0.07em] px-2.5 py-0.5 rounded-full bg-white/12 text-white/90">
              <Sparkles className="w-3 h-3 text-[var(--warm-accent-dark)]" />
              Close friends only
            </span>
            <h2 className="font-display text-[21px] font-bold text-white tracking-[-0.025em] mt-2">
              Add a Friend
            </h2>
            <p className="text-[13px] text-white/75 leading-snug mt-1 max-w-[235px]">
              Let them scan your code, or send them your link. There is no public search.
            </p>
          </div>
          <div className="w-12 h-12 rounded-[16px] bg-white/12 border border-white/12 text-white flex items-center justify-center shrink-0">
            <Nfc className="w-6 h-6" />
          </div>
        </div>
      </motion.button>

      <button
        type="button"
        onClick={() => {
          playSoftTap();
          onOpenInvites();
        }}
        className="ios-card w-full h-12 px-4 rounded-[18px] flex items-center gap-2.5 text-left text-[14px] font-semibold text-[var(--label-primary)] active:bg-[var(--bg-secondary)] cursor-pointer"
      >
        <Link2 className="w-4 h-4 text-[var(--warm-accent)]" aria-hidden />
        <span className="flex-1">Open invites</span>
        <ChevronRight className="w-4 h-4 text-[var(--label-tertiary)]" aria-hidden />
      </button>

      {/* Mutual-only privacy note */}
      <div className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-[18px] bg-[var(--bg-card)] border border-[var(--separator)] text-[12px] text-[var(--label-secondary)]">
        <EyeOff className="w-4 h-4 text-[var(--warm-accent)] shrink-0" />
        <span>
          Nobody sees who else is in your circle, only{' '}
          <strong className="text-[var(--label-primary)] font-semibold">friends you share</strong>.
        </span>
      </div>

      {/* Inset Grouped Friends Directory */}
      <div className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.07em] text-[var(--label-secondary)]">
            Your Circle · {realFriends.length}
          </h3>
          {realFriends.length > 0 && (
            <span className="text-[11px] text-[var(--label-tertiary)]">Tap to view profile</span>
          )}
        </div>

        {realFriends.length === 0 ? (
          <div className="ios-card rounded-[22px] p-6 text-center text-[13.5px] text-[var(--label-secondary)]">
            No one here yet. Friends appear once they accept your invite.
          </div>
        ) : (
          <div className="ios-card rounded-[24px] overflow-hidden divide-y divide-[var(--separator)]">
            {realFriends.map((friend) => {
              const mutualNames = friend.mutualFriendIds
                .map((id) => friendsMap[id]?.firstName)
                .filter(Boolean);
              return (
                <motion.button
                  key={friend.id}
                  type="button"
                  whileTap={{ scale: 0.99 }}
                  onClick={() => {
                    playSoftTap();
                    onSelectFriend(friend.id);
                  }}
                  className="w-full flex items-center gap-3 px-4 py-3.5 text-left hover:bg-black/[0.02] dark:hover:bg-white/[0.03] transition-colors cursor-pointer"
                >
                  <Avatar friend={friend} size="md" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[15px] font-semibold text-[var(--label-primary)] truncate">
                        {friend.name}
                      </p>
                      <span className="text-[11px] text-[var(--label-tertiary)] shrink-0">
                        {friend.metViaNfcDate}
                      </span>
                    </div>
                    <p className="text-[12.5px] text-[var(--label-secondary)] truncate mt-0.5">
                      {mutualNames.length > 0
                        ? `${mutualNames.length} mutual · ${mutualNames.slice(0, 3).join(', ')}`
                        : `@${friend.handle}`}
                    </p>
                  </div>
                  <ChevronRight className="w-4 h-4 text-[var(--label-tertiary)] shrink-0" />
                </motion.button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
