import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Camera } from 'lucide-react';
import { Friend } from '../types';
import { playSoftTap } from '../utils/sound';

interface AvatarProps {
  friend: Pick<Friend, 'name' | 'initials' | 'avatarGradient' | 'avatarUrl'>;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  onClick?: () => void;
  ring?: boolean;
  className?: string;
}

const SIZE_MAP = {
  xs: 'w-6 h-6 text-[10px]',
  sm: 'w-8 h-8 text-[11px]',
  md: 'w-10 h-10 text-[13px]',
  lg: 'w-14 h-14 text-[18px]',
  xl: 'w-20 h-20 text-[26px]',
};

/** After the first failure, then three times as long each time */
const TRY_AGAIN_MS = 10_000;
const LONGEST_WAIT_MS = 300_000;

/**
 * Lies over the initials, which show through until it has loaded and while it cannot. The parent must be
 * `relative`. Decoded together with the rest of the page so a picture that was seen before does not blink.
 */
export const AvatarPicture: React.FC<{ url?: string }> = ({ url }) => {
  const [last, setLast] = useState<{ url: string; fails: number; waiting: boolean } | null>(null);
  const failed = last && last.url === url ? last : null;
  useEffect(() => {
    if (!failed?.waiting) return;
    const tryAgain = (fails: number) => setLast({ ...failed, fails, waiting: false });
    const online = () => tryAgain(0);
    const timer = window.setTimeout(
      () => tryAgain(failed.fails),
      Math.min(LONGEST_WAIT_MS, TRY_AGAIN_MS * 3 ** (failed.fails - 1))
    );
    window.addEventListener('online', online);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', online);
    };
  }, [failed]);
  if (!url || failed?.waiting) return null;
  return (
    <img
      src={url}
      alt=""
      decoding="sync"
      draggable={false}
      onError={() => setLast({ url, fails: (failed?.fails ?? 0) + 1, waiting: true })}
      className="absolute inset-0 w-full h-full rounded-full object-cover pointer-events-none"
    />
  );
};

export const Avatar: React.FC<AvatarProps> = ({
  friend,
  size = 'md',
  onClick,
  ring = false,
  className = '',
}) => {
  const Comp = onClick ? motion.button : motion.div;
  return (
    <Comp
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      whileTap={onClick ? { scale: 0.92 } : undefined}
      transition={{ type: 'spring', stiffness: 520, damping: 32 }}
      aria-label={onClick ? `View ${friend.name}` : undefined}
      className={`relative shrink-0 rounded-full flex items-center justify-center font-semibold text-white tracking-tight select-none overflow-hidden ${
        SIZE_MAP[size]
      } ${onClick ? 'cursor-pointer' : ''} ${
        ring ? 'ring-2 ring-[var(--bg-card)] shadow-sm' : ''
      } ${className}`}
      style={{
        background: friend.avatarGradient,
        boxShadow: 'inset 0 1px 1px rgba(255,255,255,0.35), 0 1px 3px rgba(0,0,0,0.08)',
      }}
    >
      <span className="font-display drop-shadow-[0_1px_1px_rgba(0,0,0,0.16)]">
        {friend.initials}
      </span>
      <AvatarPicture url={friend.avatarUrl} />
    </Comp>
  );
};

/** Your own picture on your profile, with a camera badge that says it can be changed. */
export const EditableAvatar: React.FC<{ friend: Friend; onEdit: () => void }> = ({ friend, onEdit }) => (
  <motion.button
    type="button"
    whileTap={{ scale: 0.94 }}
    onClick={() => {
      playSoftTap();
      onEdit();
    }}
    aria-label="Change your profile picture"
    className="relative shrink-0 rounded-full cursor-pointer"
  >
    <Avatar friend={friend} size="lg" />
    <span className="absolute -bottom-1 -right-1 w-6 h-6 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] border-2 border-[var(--bg-card)] flex items-center justify-center">
      <Camera className="w-3 h-3 stroke-[2.4]" />
    </span>
  </motion.button>
);
