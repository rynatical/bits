import React from 'react';
import { motion } from 'framer-motion';
import { Friend } from '../types';

interface AvatarProps {
  friend: Friend;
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
    </Comp>
  );
};
