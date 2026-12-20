import React, { useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { CornerDownRight, Image as ImageIcon, Loader2, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { ComposeContext } from '../types';
import {
  downscaleImageTo720p,
  MAX_VIDEO_SEC,
  readCapturedVideo,
  verifyMediaAuthenticity,
  videoLimitReason,
} from '../utils/mediaAuth';
import { generateLowResProxyDataUrl } from '../utils/mediaCache';
import { playSoftTap } from '../utils/sound';
import { useBitVideo } from '../utils/useBitVideo';
import { AuthenticityModal, AuthenticityModalState } from './AuthenticityModal';
import { FullScreenMedia, StoppedVideoButton, VideoControls } from './FullScreenMedia';
import { InlineCameraCaptureResult, InlineCameraViewfinder } from './InlineCameraViewfinder';

export interface CapturedPhoto {
  url: string;
  proxyUrl?: string;
}

export interface CapturedVideo {
  videoUrl: string;
  posterUrl?: string;
  durationSec?: number;
}

interface CaptureStageProps {
  kind: 'photo' | 'video';
  photo: CapturedPhoto | null;
  video: CapturedVideo | null;
  onPhoto: (photo: CapturedPhoto | null) => void;
  onVideo: (video: CapturedVideo | null) => void;
  caption: string;
  onCaption: (caption: string) => void;
  posting: boolean;
  onPost: () => void;
  onCancel: () => void;
  onOpenStudio: () => void;
  replyingTo?: ComposeContext['replyingTo'];
  /** The Talk / Photo / Video switch, or the title of a video reply. */
  heading: React.ReactNode;
}

const PhotoPreview: React.FC<{ photo: CapturedPhoto }> = ({ photo }) => (
  <FullScreenMedia photoUrl={photo.url} proxyUrl={photo.proxyUrl} alt="Your photo" />
);

const VideoPreview: React.FC<{ video: CapturedVideo; children: React.ReactNode }> = ({ video, children }) => {
  const player = useBitVideo({
    src: video.videoUrl,
    posterUrl: video.posterUrl,
    active: true,
    durationSec: video.durationSec,
  });
  return (
    <>
      <FullScreenMedia photoUrl={video.posterUrl} alt="Your video" video={player} onPictureClick={player.togglePlay}>
        <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 flex">
          <StoppedVideoButton video={player} />
        </div>
      </FullScreenMedia>
      <BottomPanel>
        <VideoControls video={player} />
        {children}
      </BottomPanel>
    </>
  );
};

const BottomPanel: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="absolute inset-x-0 bottom-0 z-10 px-4 pt-14 safe-bottom space-y-3 bg-gradient-to-t from-black/85 via-black/55 to-transparent">
    {children}
  </div>
);

/**
 * The Photo and Video tabs: a full-screen camera that is open at once, with uploading as the other way in.
 * After a capture the same screen shows the result, and only then can it be captioned and posted.
 */
export const CaptureStage: React.FC<CaptureStageProps> = ({
  kind,
  photo,
  video,
  onPhoto,
  onVideo,
  caption,
  onCaption,
  posting,
  onPost,
  onCancel,
  onOpenStudio,
  replyingTo,
  heading,
}) => {
  const [preparing, setPreparing] = useState(false);
  const [authModal, setAuthModal] = useState<AuthenticityModalState | null>(null);
  // capture="environment" opens the phone's own camera; the other input picks an existing file
  const phoneCameraRef = useRef<HTMLInputElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);

  const captured = kind === 'photo' ? photo !== null : video !== null;

  const loadPhoto = async (file: File) => {
    const [url, proxyUrl] = await Promise.all([downscaleImageTo720p(file), generateLowResProxyDataUrl(file)]);
    onPhoto({ url, proxyUrl });
  };

  /** Returns false, with the reason on screen, when the clip is over the limits. */
  const loadVideo = async (file: File): Promise<boolean> => {
    const { posterUrl, durationSec } = await readCapturedVideo(file);
    const reason = videoLimitReason(file, durationSec);
    if (reason) {
      setAuthModal({ phase: 'failed', title: "This video can't be shared", reason });
      return false;
    }
    onVideo({
      videoUrl: URL.createObjectURL(file),
      posterUrl,
      durationSec: durationSec === undefined ? undefined : Math.max(1, Math.round(durationSec)),
    });
    return true;
  };

  const handlePhoneCamera = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    setPreparing(true);
    try {
      if (kind === 'photo') await loadPhoto(file);
      else await loadVideo(file);
    } finally {
      setPreparing(false);
      input.value = '';
    }
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    setAuthModal({ phase: 'checking' });
    const check = await verifyMediaAuthenticity(file);
    if (!check.ok) {
      setAuthModal({ phase: 'failed', reason: check.reason });
    } else if (kind === 'photo' && file.type.startsWith('video/')) {
      setAuthModal({ phase: 'failed', title: 'This is a video', reason: 'Switch to Video to share it.' });
    } else if (kind === 'photo') {
      await loadPhoto(file);
      setAuthModal(null);
    } else if (await loadVideo(file)) {
      setAuthModal(null);
    }
    input.value = '';
  };

  const handleInlineCapture = (res: InlineCameraCaptureResult) => {
    if (res.kind === 'photo') onPhoto({ url: res.mediaUrl, proxyUrl: res.proxyDataUrl });
    else onVideo({ videoUrl: res.videoUrl, posterUrl: res.mediaUrl, durationSec: res.durationSec });
  };

  const handleRetake = () => {
    playSoftTap();
    if (kind === 'photo') onPhoto(null);
    else onVideo(null);
  };

  const finish = (
    <>
      <input
        type="text"
        value={caption}
        onChange={(e) => onCaption(e.target.value)}
        aria-label="Caption"
        placeholder="Add a caption (optional)"
        className="w-full h-12 px-4 rounded-full bg-black/45 backdrop-blur-md border border-white/20 text-[16px] text-white placeholder:text-white/65 outline-none"
      />
      <div className="flex items-center gap-2">
        <motion.button
          type="button"
          disabled={posting}
          whileTap={{ scale: 0.96 }}
          onClick={handleRetake}
          className="h-12 px-4 rounded-full bg-white/18 backdrop-blur-md text-white text-[13.5px] font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
        >
          <RotateCcw className="w-4 h-4" />
          Retake
        </motion.button>
        {kind === 'video' && (
          <motion.button
            type="button"
            disabled={posting}
            whileTap={{ scale: 0.96 }}
            onClick={onOpenStudio}
            aria-label="Edit in Video Studio"
            className="h-12 px-4 rounded-full bg-white/18 backdrop-blur-md text-white text-[13.5px] font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
          >
            <SlidersHorizontal className="w-4 h-4" />
            Studio
          </motion.button>
        )}
        <motion.button
          type="button"
          disabled={posting}
          whileTap={{ scale: 0.96 }}
          onClick={onPost}
          className="flex-1 h-12 rounded-full bg-[var(--warm-accent-dark)] text-[var(--warm-accent-dark-fg)] text-[15px] font-bold flex items-center justify-center gap-2 cursor-pointer"
        >
          {posting && <Loader2 className="w-4 h-4 animate-spin" />}
          {posting ? 'Posting…' : 'Post'}
        </motion.button>
      </div>
    </>
  );

  return (
    <div className="absolute inset-0 bg-black text-white overflow-hidden">
      <input
        ref={phoneCameraRef}
        type="file"
        accept={`${kind === 'photo' ? 'image' : 'video'}/*`}
        capture="environment"
        onChange={(e) => void handlePhoneCamera(e)}
        className="hidden"
      />
      <input
        ref={uploadRef}
        type="file"
        accept={`${kind === 'photo' ? 'image' : 'video'}/*`}
        onChange={(e) => void handleUpload(e)}
        className="hidden"
      />

      {kind === 'photo' && photo ? (
        <>
          <PhotoPreview photo={photo} />
          <BottomPanel>{finish}</BottomPanel>
        </>
      ) : kind === 'video' && video ? (
        <VideoPreview key={video.videoUrl} video={video}>
          {finish}
        </VideoPreview>
      ) : preparing ? (
        <div className="absolute inset-0 flex items-center justify-center gap-2 text-white/75 text-[13px] font-medium">
          <Loader2 className="w-4 h-4 animate-spin" />
          One moment…
        </div>
      ) : (
        <>
          <div className="absolute inset-x-0 top-[calc(env(safe-area-inset-top,0px)+58px)] bottom-[calc(env(safe-area-inset-bottom,0px)+104px)] [&>div]:h-full [&>div]:aspect-auto [&>div]:rounded-none [&>div]:border-0">
            <InlineCameraViewfinder
              mode={kind}
              maxVideoSec={MAX_VIDEO_SEC}
              onCapture={handleInlineCapture}
              onFallbackNativeCamera={() => phoneCameraRef.current?.click()}
            />
          </div>
          <div className="absolute inset-x-0 bottom-0 px-4 pt-3 safe-bottom flex flex-col items-center gap-2">
            <motion.button
              type="button"
              whileTap={{ scale: 0.96 }}
              onClick={() => uploadRef.current?.click()}
              className="h-10 px-4 rounded-full bg-white/18 backdrop-blur-md text-white text-[13.5px] font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <ImageIcon className="w-4 h-4" />
              Upload {kind}
            </motion.button>
            <p className="text-[11.5px] leading-snug text-white/65 text-center">
              Only live camera captures, phone camera, or Bits exported media allowed.
            </p>
          </div>
        </>
      )}

      {/* Over the picture: leave, and what to make */}
      <div className="absolute inset-x-0 top-0 z-20 px-3 pb-6 safe-top pointer-events-none bg-gradient-to-b from-black/60 to-transparent">
        <div className="h-11 grid grid-cols-[1fr_auto_1fr] items-center gap-2 [&>*]:pointer-events-auto">
          <button
            type="button"
            disabled={posting}
            onClick={onCancel}
            className="justify-self-start h-9 px-3.5 rounded-full bg-black/45 backdrop-blur-md text-white text-[13.5px] font-semibold cursor-pointer"
          >
            Cancel
          </button>
          {heading}
        </div>
        {replyingTo && (
          <div className="mt-2 px-3 py-2 rounded-[16px] bg-black/45 backdrop-blur-md flex items-start gap-2">
            <CornerDownRight className="w-4 h-4 text-[var(--warm-accent-dark)] mt-0.5 shrink-0" />
            <div className="min-w-0">
              <p className="text-[12px] font-semibold">Video reply to {replyingTo.authorName}</p>
              <p className="text-[12px] text-white/70 truncate">&ldquo;{replyingTo.snippet}&rdquo;</p>
            </div>
          </div>
        )}
      </div>

      <AnimatePresence>
        {authModal && <AuthenticityModal state={authModal} onDismiss={() => setAuthModal(null)} />}
      </AnimatePresence>
    </div>
  );
};
