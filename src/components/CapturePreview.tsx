import React from 'react';
import { useBitVideo } from '../utils/useBitVideo';
import { FullScreenMedia, StoppedVideoButton, VideoControls } from './FullScreenMedia';

interface CapturePreviewProps {
  /** The photo, or the poster frame of the video. */
  photoUrl?: string;
  videoUrl?: string;
  durationSec?: number;
  /** Recorded without a microphone */
  silent?: boolean;
  /** Why the recording is over although nobody stopped it */
  endedBecause?: string;
  /** True while something lies on top, such as the upload: the video then stops. */
  covered?: boolean;
  /** Placed at the bottom over the picture: caption, Retake, Post. */
  children?: React.ReactNode;
}

/**
 * What was just taken or picked, shown exactly as the feed will show it. Fills its positioned parent,
 * which should be the same whole-screen frame the camera was in.
 */
export const CapturePreview: React.FC<CapturePreviewProps> = ({
  photoUrl,
  videoUrl,
  durationSec,
  silent = false,
  endedBecause,
  covered = false,
  children,
}) => {
  const video = useBitVideo({ src: videoUrl, posterUrl: photoUrl, active: true, covered, durationSec, silent });
  return (
    <div className="absolute inset-0 overflow-hidden bg-black text-white flex flex-col justify-center">
      <FullScreenMedia
        photoUrl={photoUrl}
        alt={videoUrl ? 'Your video' : 'Your photo'}
        video={video}
        onPictureClick={videoUrl ? video.togglePlay : undefined}
      />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-36 bg-gradient-to-b from-black/55 to-transparent" />
      <StoppedVideoButton video={video} />
      <div className="absolute inset-x-0 bottom-0 z-10 px-4 safe-bottom space-y-2.5">
        <div className="foot-fade pointer-events-none absolute inset-x-0 -top-24 bottom-0 -z-10 m-0" />
        {endedBecause && (
          <p role="status" className="w-fit mx-auto px-3 py-1.5 rounded-full bg-black/55 backdrop-blur-md text-[12.5px] font-medium text-center">
            {endedBecause}
          </p>
        )}
        {videoUrl && <VideoControls video={video} />}
        {children}
      </div>
    </div>
  );
};
