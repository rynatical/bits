import React from 'react';
import { motion, useIsPresent } from 'framer-motion';
import { useBackLayer } from '../utils/backStack';
import { useBitVideo } from '../utils/useBitVideo';
import { FullScreenMedia, StoppedVideoButton, VideoControls } from './FullScreenMedia';

interface MediaLightboxProps {
  photoUrl?: string;
  proxyUrl?: string;
  videoUrl?: string;
  durationSec?: number;
  alt: string;
  soundByDefault?: boolean;
  /** Title on the left, buttons on the right. */
  header: React.ReactNode;
  footer?: React.ReactNode;
  onClose: () => void;
}

/** One photo or video over the whole screen, shaped by the same rule as the feed. */
export const MediaLightbox: React.FC<MediaLightboxProps> = ({
  photoUrl,
  proxyUrl,
  videoUrl,
  durationSec,
  alt,
  soundByDefault,
  header,
  footer,
  onClose,
}) => {
  useBackLayer(onClose);
  const isPresent = useIsPresent(); // silent as soon as it starts closing
  const video = useBitVideo({
    src: videoUrl,
    posterUrl: photoUrl,
    active: isPresent,
    soundByDefault,
    durationSec,
  });

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={onClose}
      className="absolute inset-0 z-50 bg-[#1b1a17] overflow-hidden protected-media flex flex-col justify-between"
    >
      <FullScreenMedia
        photoUrl={photoUrl}
        proxyUrl={proxyUrl}
        alt={alt}
        video={video}
        onPictureClick={(e) => {
          e.stopPropagation();
          if (videoUrl && !video.failed) video.togglePlay();
        }}
      />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-black/68 via-black/26 to-transparent" />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-48 bg-gradient-to-t from-black/84 via-black/44 to-transparent" />

      <div className="relative z-10 px-4 safe-top">
        <div className="pt-2 flex items-center justify-between gap-2">{header}</div>
      </div>

      <StoppedVideoButton video={video} />

      <div className="relative z-10 px-4 safe-bottom">
        <div className="pb-4 space-y-2.5">
          {footer}
          {videoUrl && <VideoControls video={video} />}
        </div>
      </div>
    </motion.div>
  );
};
