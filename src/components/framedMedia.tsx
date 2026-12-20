import React, { useEffect, useRef, useState } from 'react';
import { MediaTrouble, useMediaFile } from '../utils/mediaFile';
import { MediaNotice } from './MediaNotice';

export const isVideoFile = (url: string) => /\.(?:mp4|mov|webm)(?:\?|$)/i.test(url);

interface FramedMedia {
  url?: string;
  /** What the person knows it as: the first picture of a video is the video to them. */
  kind: 'photo' | 'video';
  alt: string;
  /** Only for a video: it always plays without sound. */
  playing?: boolean;
  filter?: string;
}

/** A photo or a silent video that fills a small frame, and what to say over that frame when it does not come. */
export function useFramedMedia({ url, kind, alt, playing = false, filter }: FramedMedia): {
  picture: React.ReactNode;
  notice: React.ReactNode;
  trouble: MediaTrouble | null;
} {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [isHere, setIsHere] = useState(false);
  const { trouble, round, loaded, failed, tryAgain } = useMediaFile(url, { expected: !isHere });

  useEffect(() => setIsHere(false), [url]);
  useEffect(() => {
    if (playing) videoRef.current?.play().catch(() => {});
    else videoRef.current?.pause();
  }, [playing, round, url]);

  const arrived = () => {
    setIsHere(true);
    loaded();
  };
  const same = {
    src: url,
    style: { filter },
    hidden: trouble !== null, // a broken picture would show the browser's own sign for it
    className: 'w-full h-full object-cover',
    onError: () => failed(),
  };
  const isOver = !url || trouble === 'gone' || trouble === 'unusable';
  return {
    trouble,
    picture: isOver ? null : isVideoFile(url) ? (
      <video key={round} ref={videoRef} muted loop playsInline preload="metadata" onLoadedMetadata={arrived} {...same} />
    ) : (
      <img key={round} alt={alt} draggable={false} onLoad={arrived} {...same} />
    ),
    notice: trouble && <MediaNotice kind={kind} trouble={trouble} onTry={tryAgain} small />,
  };
}
