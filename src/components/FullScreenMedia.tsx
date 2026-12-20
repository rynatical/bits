import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Loader2, Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { MediaTrouble, useMediaFile } from '../utils/mediaFile';
import { pictureFit, PictureFit, PictureSize } from '../utils/pictureShape';
import { playSoftTap } from '../utils/sound';
import type { BitVideo } from '../utils/useBitVideo';
import { formatAudioTime } from './AudioBubble';
import { MediaNotice } from './MediaNotice';

interface FullScreenMediaProps {
  /** The photo, or the poster frame of a video. */
  photoUrl?: string;
  /** Tiny placeholder for the blurred background. Its shape says nothing: older ones are never lower than 24 px. */
  proxyUrl?: string;
  alt: string;
  video?: BitVideo;
  /** CSS filter chosen in the studio. */
  filter?: string;
  /** Only the card on screen shows that it is still loading, or why it can't be shown. */
  active?: boolean;
  onPictureClick?: (e: React.MouseEvent) => void;
  /** Told why there is nothing to see, and null once there is. Must not change between renders. */
  onTrouble?: (trouble: MediaTrouble | null) => void;
  /** Something is being read on top of it */
  covered?: boolean;
  /** Placed over the picture itself: `top: 50%` is the middle of the picture, not of the card. */
  children?: React.ReactNode | ((fit: PictureFit) => React.ReactNode);
}

const sizeOf = (img: HTMLImageElement): PictureSize | null =>
  img.naturalWidth > 0 && img.naturalHeight > 0
    ? { width: img.naturalWidth, height: img.naturalHeight }
    : null;

/**
 * A photo or video filling its (positioned) parent by its real shape:
 * landscape and square go edge to edge, portrait fills the height (see `pictureFit`).
 * What is left over shows a soft, blurred copy of the same picture. Until the picture itself says what
 * shape it has, that background is all there is, so nothing ever changes its shape on screen.
 */
export const FullScreenMedia: React.FC<FullScreenMediaProps> = ({
  photoUrl,
  proxyUrl,
  alt,
  video,
  filter,
  active = true,
  onPictureClick,
  onTrouble,
  covered = false,
  children,
}) => {
  const photoRef = useRef<HTMLImageElement>(null);
  const [photoSize, setPhotoSize] = useState<PictureSize | null>(null);
  const [slow, setSlow] = useState(false);
  const hasVideo = Boolean(video?.hasVideo);
  const photo = useMediaFile(photoUrl, { expected: active && !hasVideo && !photoSize });

  // A photo the browser already has is shown at once, without a fade
  useLayoutEffect(() => {
    const img = photoRef.current;
    setPhotoSize(img?.complete ? sizeOf(img) : null);
  }, [photoUrl]);

  // A video may well do without its first picture, but not the other way round
  const trouble = hasVideo ? video!.trouble : photo.trouble;
  const loading = active && !trouble && (hasVideo ? video!.loading : !photoSize);
  const somethingToSee = Boolean(photoSize ?? video?.size);

  useEffect(() => onTrouble?.(trouble), [onTrouble, trouble]);

  useEffect(() => {
    setSlow(false);
    if (!loading) return;
    const t = window.setTimeout(() => setSlow(true), somethingToSee ? 1000 : 220);
    return () => window.clearTimeout(t);
  }, [loading, somethingToSee]);

  const size = video?.size ?? photoSize;
  const fit = size ? pictureFit(size) : 'full-height';
  const aspectRatio = size ? `${size.width} / ${size.height}` : undefined;
  // The photo itself would come in strip by strip, so it waits until all of it is here
  const backdropUrl = proxyUrl ?? (photoSize ? photoUrl : undefined);
  const fullWidth = fit === 'full-width';

  return (
    <div className="absolute inset-0 overflow-hidden flex items-center" data-fit={size ? fit : undefined}>
      {backdropUrl && (
        <img
          src={backdropUrl}
          alt=""
          aria-hidden="true"
          draggable={false}
          className="absolute inset-0 w-full h-full object-cover scale-125 blur-2xl brightness-70"
        />
      )}

      {/* As wide as the card and exactly as tall as the picture */}
      <div
        className="relative w-full shrink-0 flex justify-center"
        style={fullWidth ? { aspectRatio, maxHeight: '100%' } : { height: '100%' }}
      >
        <div
          onClick={onPictureClick}
          // The box has the picture's own shape, so nothing inside it is cut or leaves a gap.
          // Centred by the flex parent: a 50% shift lands on half a pixel and shows a line at the edge.
          className="absolute top-0 h-full overflow-hidden"
          style={{ ...(size ? { aspectRatio } : { width: '100%' }), filter }}
        >
          {photoUrl && (
            <img
              key={photo.round}
              ref={photoRef}
              src={photoUrl}
              alt={alt}
              decoding="async"
              draggable={false}
              onLoad={(e) => {
                setPhotoSize(sizeOf(e.currentTarget));
                photo.loaded();
              }}
              onError={() => photo.failed()}
              className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-200 ${
                photoSize ? 'opacity-100' : 'opacity-0'
              }`}
            />
          )}
          {hasVideo && (
            <div
              ref={video!.hostRef}
              // Out of sight until the shape is known, or its poster would flash in the wrong one
              className={`absolute inset-0 [&>video]:object-cover ${size ? '' : 'opacity-0'}`}
            />
          )}
        </div>

        {size && (typeof children === 'function' ? children(fit) : children)}
      </div>

      {active && trouble && !covered && (
        <MediaNotice
          kind={hasVideo ? 'video' : 'photo'}
          trouble={trouble}
          onTry={hasVideo ? video!.tryAgain : photo.tryAgain}
        />
      )}

      {loading && slow && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
          <span className="px-3 py-1.5 rounded-full bg-black/55 backdrop-blur-md text-white/90 text-[11.5px] font-medium inline-flex items-center gap-1.5">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--warm-accent-dark)]" />
            <span>Loading bit…</span>
          </span>
        </div>
      )}
    </div>
  );
};

/** Big play button, shown only while the video on screen stands still. */
export const StoppedVideoButton: React.FC<{ video: BitVideo }> = ({ video }) => {
  if (!video.stopped) return null;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        playSoftTap();
        video.togglePlay();
      }}
      aria-label="Play video"
      className="relative z-10 mx-auto w-15 h-15 rounded-full bg-black/45 backdrop-blur-md border border-white/25 text-white flex items-center justify-center shadow-lg cursor-pointer active:scale-90 transition-transform"
    >
      <Play className="w-6 h-6 fill-current translate-x-[1.5px]" />
    </button>
  );
};

/**
 * Pause, real position and sound: the same row wherever a video is shown full screen. Without a video that can
 * play there is nothing to control, but the room stays, so nothing around it moves.
 */
export const VideoControls: React.FC<{ video: BitVideo }> = ({ video }) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const draggingPointerRef = useRef<number | null>(null);
  const round =
    'tap-area w-7 h-7 rounded-full bg-white/18 backdrop-blur-md text-white flex items-center justify-center shrink-0 cursor-pointer';

  const fractionForClientX = (clientX: number): number | null => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return null;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const handleScrubDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || video.failed) return;
    e.stopPropagation();
    draggingPointerRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // jsdom or synthetic pointer events without active pointer
    }
    video.setScrubbing(true);
    const f = fractionForClientX(e.clientX);
    if (f !== null) video.seekTo(f);
  };

  const handleScrubMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingPointerRef.current !== e.pointerId) return;
    e.stopPropagation();
    const f = fractionForClientX(e.clientX);
    if (f !== null) video.seekTo(f);
  };

  const handleScrubEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingPointerRef.current !== e.pointerId) return;
    e.stopPropagation();
    draggingPointerRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    video.setScrubbing(false);
  };

  const handleScrubKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (video.failed) return;
    const step = 0.05;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      video.seekTo(video.progress + step);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      video.seekTo(video.progress - step);
    } else if (e.key === 'Home') {
      e.preventDefault();
      video.seekTo(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      video.seekTo(1);
    }
  };

  const pct = Math.round(video.progress * 100);
  const currentSec = video.duration > 0 ? Math.round(video.progress * video.duration) : 0;

  return (
    <div
      // Keeps its room, so the words don't jump when the video comes. A low screen has none to spare.
      className={`flex items-center gap-2 pt-0.5 ${video.failed ? '[@media(max-height:480px)]:hidden' : ''}`}
      style={{ visibility: video.failed ? 'hidden' : undefined }}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        onClick={() => {
          playSoftTap();
          video.togglePlay();
        }}
        aria-label={video.stopped ? 'Play' : 'Pause'}
        className={round}
      >
        {video.stopped ? (
          <Play className="w-3.5 h-3.5 fill-current translate-x-[0.5px]" />
        ) : (
          <Pause className="w-3.5 h-3.5 fill-current" />
        )}
      </button>

      {/* Touch-friendly 44px-tall scrub slider */}
      <div
        ref={trackRef}
        role="slider"
        tabIndex={video.failed ? -1 : 0}
        aria-label="Seek video"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-valuetext={
          video.duration > 0 ? `${formatAudioTime(currentSec)} of ${formatAudioTime(video.duration)}` : `${pct}%`
        }
        onPointerDown={handleScrubDown}
        onPointerMove={handleScrubMove}
        onPointerUp={handleScrubEnd}
        onPointerCancel={handleScrubEnd}
        onKeyDown={handleScrubKeyDown}
        className="relative flex-1 h-11 -my-2 flex items-center touch-none select-none cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-white/80 rounded-full"
      >
        {video.scrubbing && video.duration > 0 && (
          <div
            data-testid="video-scrub-time"
            className="pointer-events-none absolute -top-7 left-1/2 -translate-x-1/2 px-2.5 py-0.5 rounded-full bg-black/68 backdrop-blur-md text-white text-[11px] font-semibold tabular-nums whitespace-nowrap shadow-md"
          >
            {formatAudioTime(currentSec)} / {formatAudioTime(video.duration)}
          </div>
        )}
        <div
          className={`relative w-full rounded-full bg-white/30 transition-[height] duration-150 ${
            video.scrubbing ? 'h-2' : 'h-1'
          }`}
        >
          <div
            data-testid="video-progress"
            className={`h-full bg-white rounded-full ${
              video.scrubbing ? '' : 'transition-[width] duration-200 ease-linear'
            }`}
            style={{ width: `${video.progress * 100}%` }}
          />
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 rounded-full bg-white shadow-md transition-transform duration-150 ${
              video.scrubbing ? 'w-3.5 h-3.5 scale-100' : 'w-2.5 h-2.5 scale-0'
            }`}
            style={{ left: `${video.progress * 100}%` }}
          />
        </div>
      </div>

      {video.silent ? (
        <span className="h-7 shrink-0 flex items-center gap-1 text-[11.5px] font-medium text-white/95 [text-shadow:0_1px_4px_rgb(0_0_0/0.6)]">
          <VolumeX className="w-3.5 h-3.5" aria-hidden />
          No sound
        </span>
      ) : (
        <button
          type="button"
          onClick={() => {
            playSoftTap();
            video.toggleSound();
          }}
          aria-label={video.soundOn ? 'Turn sound off' : 'Turn sound on'}
          className={round}
        >
          {video.soundOn ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
        </button>
      )}
    </div>
  );
};
