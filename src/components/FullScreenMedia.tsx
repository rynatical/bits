import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Loader2, Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { pictureFit, PictureFit, PictureSize } from '../utils/pictureShape';
import { playSoftTap } from '../utils/sound';
import type { BitVideo } from '../utils/useBitVideo';

interface FullScreenMediaProps {
  /** The photo, or the poster frame of a video. */
  photoUrl?: string;
  /** Tiny placeholder with the same shape, shown while the photo loads. */
  proxyUrl?: string;
  alt: string;
  video?: BitVideo;
  /** CSS filter chosen in the studio. */
  filter?: string;
  /** Only the card on screen shows that it is still loading. */
  active?: boolean;
  onPictureClick?: (e: React.MouseEvent) => void;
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
 * What is left over shows a soft, blurred copy of the same picture.
 */
export const FullScreenMedia: React.FC<FullScreenMediaProps> = ({
  photoUrl,
  proxyUrl,
  alt,
  video,
  filter,
  active = true,
  onPictureClick,
  children,
}) => {
  const photoRef = useRef<HTMLImageElement>(null);
  const [proxySize, setProxySize] = useState<PictureSize | null>(null);
  const [photoSize, setPhotoSize] = useState<PictureSize | null>(null);
  const [photoFailed, setPhotoFailed] = useState(false);
  const [slow, setSlow] = useState(false);

  // A photo the browser already has is shown at once, without a fade
  useLayoutEffect(() => {
    const img = photoRef.current;
    setPhotoSize(img?.complete ? sizeOf(img) : null);
    setPhotoFailed(false);
  }, [photoUrl]);

  const hasVideo = Boolean(video?.hasVideo);
  const loaded = Boolean(photoSize) || photoFailed || Boolean(video?.size) || Boolean(video?.failed);

  useEffect(() => {
    setSlow(false);
    if (loaded || !active) return;
    const t = window.setTimeout(() => setSlow(true), 220);
    return () => window.clearTimeout(t);
  }, [loaded, active]);

  const size = video?.size ?? photoSize ?? proxySize;
  const fit = size ? pictureFit(size) : 'full-height';
  const aspectRatio = size ? `${size.width} / ${size.height}` : undefined;
  const backdropUrl = proxyUrl ?? photoUrl;
  const fullWidth = fit === 'full-width';

  return (
    <div className="absolute inset-0 overflow-hidden flex items-center" data-fit={size ? fit : undefined}>
      {backdropUrl && (
        <img
          src={backdropUrl}
          alt=""
          aria-hidden="true"
          draggable={false}
          onLoad={(e) => {
            if (proxyUrl) setProxySize(sizeOf(e.currentTarget));
          }}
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
          {proxyUrl && proxySize && (
            <img
              src={proxyUrl}
              alt=""
              aria-hidden="true"
              draggable={false}
              className="absolute inset-0 w-full h-full object-cover scale-110 blur-lg"
            />
          )}
          {photoUrl && (
            <img
              ref={photoRef}
              src={photoUrl}
              alt={alt}
              decoding="async"
              draggable={false}
              onLoad={(e) => setPhotoSize(sizeOf(e.currentTarget))}
              onError={() => setPhotoFailed(true)}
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

      {!loaded && slow && (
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
  if (video.failed) {
    return (
      <p className="relative z-10 mx-auto px-4 py-2 rounded-full bg-black/55 backdrop-blur-md text-white text-[12.5px] font-medium">
        This video can&apos;t play on this phone
      </p>
    );
  }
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

/** Pause, real position and sound: the same row wherever a video is shown full screen. */
export const VideoControls: React.FC<{ video: BitVideo }> = ({ video }) => {
  const round =
    'relative after:absolute after:-inset-2 w-7 h-7 rounded-full bg-white/18 backdrop-blur-md text-white flex items-center justify-center shrink-0 cursor-pointer';
  return (
    <div className="flex items-center gap-2 pt-0.5" onClick={(e) => e.stopPropagation()}>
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
      <div className="flex-1 h-1 rounded-full bg-white/30 overflow-hidden">
        <div
          data-testid="video-progress"
          className="h-full bg-white rounded-full transition-[width] duration-200 ease-linear"
          style={{ width: `${video.progress * 100}%` }}
        />
      </div>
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
    </div>
  );
};
