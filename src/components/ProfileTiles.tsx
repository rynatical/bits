import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { MessageSquareText, Play } from 'lucide-react';
import { FeedPost } from '../types';
import { playSoftTap } from '../utils/sound';
import { AudioBubble, formatAudioTime } from './AudioBubble';
import { useFramedMedia } from './framedMedia';

interface TileProps {
  post: FeedPost;
  onOpen?: (post: FeedPost) => void;
}

/** A photo or video in a profile. */
export const PictureTile: React.FC<TileProps> = ({ post: p, onOpen }) => {
  const isVid = p.type === 'video' || p.type === 'video-reply';
  const [noFirstPicture, setNoFirstPicture] = useState(false);
  const url = noFirstPicture ? p.videoUrl : p.mediaUrl ?? p.videoUrl;
  const { picture, notice, trouble } = useFramedMedia({ url, kind: isVid ? 'video' : 'photo', alt: p.caption ?? 'Bit' });
  // The video may well be there when only its first picture is not
  if (p.videoUrl && url !== p.videoUrl && (trouble === 'gone' || trouble === 'unusable')) setNoFirstPicture(true);
  return (
    <div className="relative aspect-[4/5]">
      <motion.button
        type="button"
        whileTap={{ scale: 0.96 }}
        onClick={() => {
          playSoftTap();
          onOpen?.(p);
        }}
        className="absolute inset-0 w-full h-full rounded-[20px] overflow-hidden bg-[var(--bg-secondary)] border border-[var(--separator)] cursor-pointer protected-media text-left"
      >
        {picture}
        <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/55 via-40% to-transparent to-60%" />
        {isVid && (
          <span className="absolute top-2 right-2 px-2 py-0.5 rounded-full bg-black/55 backdrop-blur-md text-white text-[10px] font-semibold inline-flex items-center gap-0.5">
            <Play className="w-2.5 h-2.5 fill-current" />
            {p.durationSec !== undefined && formatAudioTime(p.durationSec)}
          </span>
        )}
        <div className="absolute bottom-2 left-2.5 right-2.5">
          <p className="text-[11px] font-medium text-white">{p.timestamp}</p>
          {p.caption && (
            <p className="text-[12px] text-white line-clamp-2 leading-snug mt-0.5">{p.caption}</p>
          )}
        </div>
      </motion.button>
      {/* Between the length of a video and the words */}
      {notice && <div className="pointer-events-none absolute inset-x-0 top-7 bottom-14">{notice}</div>}
    </div>
  );
};

/** A Talk in a profile, with its recording. */
export const TalkTile: React.FC<TileProps> = ({ post: p, onOpen }) => (
  <div className="relative ios-card rounded-[22px] p-4 space-y-2">
    <button
      type="button"
      aria-label={`Open: ${p.text || 'Voice memo'}`}
      onClick={() => {
        playSoftTap();
        onOpen?.(p);
      }}
      className="absolute inset-0 rounded-[22px] cursor-pointer"
    />
    <div className="flex items-center justify-between text-[11.5px]">
      <span className="inline-flex items-center gap-1 font-semibold text-[var(--warm-accent)]">
        <MessageSquareText className="w-3.5 h-3.5" />
        {!p.text && p.voiceMemo ? 'Voice Memo' : 'Talk'}
      </span>
      <span className="text-[var(--label-tertiary)]">{p.timestamp}</span>
    </div>
    {p.text && <p className="text-[15px] leading-snug text-[var(--label-primary)]">{p.text}</p>}
    {p.voiceMemo?.audioUrl ? (
      <div className="relative pt-0.5">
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
    <p className="text-[12px] text-[var(--label-secondary)]">
      {p.commentCount ?? 0} {p.commentCount === 1 ? 'reply' : 'replies'} in circle
    </p>
  </div>
);
