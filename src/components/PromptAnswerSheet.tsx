import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Camera, Clock, Flame, Loader2, Video, X } from 'lucide-react';
import { downscaleImageTo720p, readCapturedVideo, videoLimitReason } from '../utils/mediaAuth';
import {
  canUseInlineCamera,
  InlineCameraCaptureResult,
  InlineCameraViewfinder,
} from './InlineCameraViewfinder';
import { playSoftTap } from '../utils/sound';

interface PromptAnswerSheetProps {
  /** Either answering today's Daily Prompt OR replying visually (photo/video) to a friend's prompt bit */
  mode: 'answer' | 'visual-reply';
  targetFriendName?: string;
  question: string;
  expiresAt: number;
  onClose: () => void;
  onSeeAnswers: () => void;
  onCaptureComplete: (payload: {
    mediaType: 'photo' | 'video';
    mediaUrl?: string;
    videoUrl?: string;
    durationSec?: number;
  }) => Promise<boolean | void> | boolean | void;
}

function formatCountdown(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Pure In-The-Moment Daily Prompt Capture:
 * - Live Camera ONLY (Photo or Video)
 * - ZERO captions/notes, ZERO library imports, ZERO editing tools
 * - Answers close with the 10-minute window, even while this sheet is open; replies do not
 * - Runs its own local 1Hz countdown while mounted (Fixes M-P2-5)
 */
export const PromptAnswerSheet: React.FC<PromptAnswerSheetProps> = ({
  mode,
  targetFriendName,
  question,
  expiresAt,
  onClose,
  onSeeAnswers,
  onCaptureComplete,
}) => {
  const [mediaType, setMediaType] = useState<'photo' | 'video'>('photo');
  const [capturedUrl, setCapturedUrl] = useState<string | undefined>(undefined);
  const [capturedVideoUrl, setCapturedVideoUrl] = useState<string | undefined>(undefined);
  const [capturedSec, setCapturedSec] = useState<number | undefined>(undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const [inlineCamOpen, setInlineCamOpen] = useState<boolean>(() => canUseInlineCamera());
  const [submitting, setSubmitting] = useState(false);
  const [secondsRemaining, setSecondsRemaining] = useState(() =>
    Math.max(0, Math.floor((expiresAt - Date.now()) / 1000))
  );
  const cameraInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const sync = () => setSecondsRemaining(Math.max(0, Math.floor((expiresAt - Date.now()) / 1000)));
    sync();
    if (expiresAt <= Date.now()) return;
    const id = window.setInterval(sync, 1000);
    return () => window.clearInterval(id);
  }, [expiresAt]);

  const hasCaptured = Boolean(capturedUrl || capturedVideoUrl);
  const tooLate = mode === 'answer' && secondsRemaining === 0 && !submitting;

  const handleCameraCapture = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setProblem(null);
    if (file.type.startsWith('video/')) {
      const { posterUrl, durationSec } = await readCapturedVideo(file);
      const reason = videoLimitReason(file, durationSec);
      if (reason) {
        setProblem(reason);
      } else {
        setCapturedVideoUrl(URL.createObjectURL(file));
        setCapturedUrl(posterUrl);
        setCapturedSec(durationSec);
        setMediaType('video');
      }
    } else {
      setCapturedUrl(await downscaleImageTo720p(file));
      setCapturedVideoUrl(undefined);
      setMediaType('photo');
    }
    e.target.value = '';
  };

  const handleInlineCapture = (res: InlineCameraCaptureResult) => {
    setInlineCamOpen(false);
    setMediaType(res.kind);
    setCapturedUrl(res.mediaUrl || undefined);
    setCapturedVideoUrl(res.kind === 'video' ? res.videoUrl : undefined);
    setCapturedSec(res.kind === 'video' ? res.durationSec : undefined);
  };

  const handleSend = async () => {
    if (!hasCaptured || submitting) return;
    playSoftTap();
    setSubmitting(true);
    try {
      const ok = await onCaptureComplete({
        mediaType,
        mediaUrl: capturedUrl,
        videoUrl: capturedVideoUrl,
        durationSec: mediaType === 'video' ? capturedSec : undefined,
      });
      if (ok !== false) {
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={() => {
        if (!submitting) onClose();
      }}
      className="absolute inset-0 z-[58] flex items-end justify-center bg-black/72 backdrop-blur-md"
    >
      <motion.div
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%' }}
        transition={{ type: 'spring', stiffness: 360, damping: 34 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full rounded-t-[32px] bg-[#141413] text-white border-t border-white/12 shadow-2xl overflow-hidden px-5 pt-3 pb-7 safe-bottom space-y-4"
      >
        <div className="flex justify-center">
          <div className="w-9 h-1 rounded-full bg-white/25" />
        </div>

        <div className="flex items-center justify-between gap-2">
          {mode === 'answer' ? (
            <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--warm-accent-dark)] tabular-nums">
              <Clock className="w-3.5 h-3.5" />
              {formatCountdown(secondsRemaining)} left
            </span>
          ) : (
            <span className="text-[12.5px] font-semibold text-[var(--warm-accent-dark)]">
              Photo / Video reply to {targetFriendName}
            </span>
          )}

          <motion.button
            type="button"
            whileTap={{ scale: 0.9 }}
            disabled={submitting}
            onClick={onClose}
            aria-label="Close capture"
            className="w-8 h-8 rounded-full bg-white/12 text-white flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </motion.button>
        </div>

        <div>
          <p className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-white/45">
            {mode === 'answer' ? 'In-the-moment prompt' : 'Visual reply only'}
          </p>
          <h3 className="font-display text-[19px] font-bold leading-snug text-white mt-0.5">
            {mode === 'answer'
              ? question
              : `Send ${targetFriendName} a live photo or video back`}
          </h3>
        </div>

        {tooLate ? (
          <div className="rounded-[24px] bg-white/[0.07] border border-white/12 px-6 py-8 text-center space-y-4">
            <Clock className="w-6 h-6 text-[var(--warm-accent-dark)] mx-auto" />
            <div className="space-y-1">
              <p className="text-[15px] font-semibold text-white">The 10 minutes are up</p>
              <p className="text-[12.5px] text-white/60 leading-snug">
                You can still look at your friends&apos; answers and reply with a photo or video.
              </p>
            </div>
            <motion.button
              type="button"
              whileTap={{ scale: 0.96 }}
              onClick={onSeeAnswers}
              className="w-full h-11 rounded-full bg-white text-[#141413] text-[14px] font-bold cursor-pointer"
            >
              See answers
            </motion.button>
          </div>
        ) : (
          <>
            {!hasCaptured && inlineCamOpen ? (
              <InlineCameraViewfinder
                mode={mediaType}
                maxVideoSec={15}
                onCapture={handleInlineCapture}
                onFallbackNativeCamera={() => {
                  setInlineCamOpen(false);
                  cameraInputRef.current?.click();
                }}
              />
            ) : (
              <div className="relative rounded-[24px] overflow-hidden aspect-[4/3] bg-black border border-white/12 flex flex-col items-center justify-center">
                {hasCaptured ? (
                  mediaType === 'video' && capturedVideoUrl ? (
                    <video
                      src={capturedVideoUrl}
                      poster={capturedUrl}
                      muted
                      loop
                      playsInline
                      autoPlay
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    capturedUrl && (
                      <img src={capturedUrl} alt="Captured moment" className="w-full h-full object-cover" />
                    )
                  )
                ) : (
                  <div className="text-center px-6 space-y-2">
                    <div className="w-12 h-12 rounded-full bg-white/10 text-white/80 flex items-center justify-center mx-auto">
                      {mediaType === 'video' ? <Video className="w-5 h-5" /> : <Camera className="w-5 h-5" />}
                    </div>
                    <p className="text-[13.5px] font-semibold text-white">Live Camera Only</p>
                    <p className="text-[12px] text-white/55 leading-snug">
                      No notes, no filters, no library picks — just this moment.
                    </p>
                  </div>
                )}

                {hasCaptured && !submitting && (
                  <button
                    type="button"
                    onClick={() => {
                      playSoftTap();
                      setCapturedUrl(undefined);
                      setCapturedVideoUrl(undefined);
                      if (canUseInlineCamera()) setInlineCamOpen(true);
                    }}
                    className="absolute top-3 right-3 px-2.5 py-1 rounded-full bg-black/60 backdrop-blur-md text-[11px] font-semibold text-white cursor-pointer"
                  >
                    Retake
                  </button>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 p-1 rounded-full bg-white/10">
              {(['photo', 'video'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    playSoftTap();
                    setMediaType(t);
                    setCapturedUrl(undefined);
                    setCapturedVideoUrl(undefined);
                  }}
                  className={`py-1.5 rounded-full text-[13px] font-semibold capitalize cursor-pointer transition-colors ${
                    mediaType === t ? 'bg-white text-[#141413]' : 'text-white/65'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>

            <input
              ref={cameraInputRef}
              type="file"
              accept={mediaType === 'video' ? 'video/*' : 'image/*'}
              capture="environment"
              onChange={handleCameraCapture}
              className="hidden"
            />

            {!hasCaptured ? (
              <div className="space-y-2">
                {!inlineCamOpen && (
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.96 }}
                    onClick={() => {
                      if (canUseInlineCamera()) setInlineCamOpen(true);
                      else cameraInputRef.current?.click();
                    }}
                    className="w-full h-12 rounded-full bg-white text-[#141413] text-[14.5px] font-bold flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {mediaType === 'video' ? <Video className="w-4 h-4" /> : <Camera className="w-4 h-4" />}
                    <span>{mediaType === 'video' ? 'Record Live Video' : 'Snap Live Photo'}</span>
                  </motion.button>
                )}
                {problem && <p className="text-[12.5px] leading-snug text-white/75 text-center">{problem}</p>}
              </div>
            ) : (
              <motion.button
                type="button"
                disabled={submitting}
                whileTap={{ scale: 0.96 }}
                onClick={() => void handleSend()}
                className="w-full h-12 rounded-full bg-[var(--warm-accent-dark)] text-[var(--warm-accent-dark-fg)] text-[15px] font-bold flex items-center justify-center gap-2 cursor-pointer shadow-md"
              >
                {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>
                  {submitting
                    ? 'Uploading…'
                    : mode === 'answer'
                      ? 'Post Moment'
                      : 'Send Visual Reply'}
                </span>
              </motion.button>
            )}
          </>
        )}

        <p className="text-[11px] text-white/45 text-center flex items-center justify-center gap-1.5 leading-snug">
          <Flame className="w-3.5 h-3.5 text-[var(--warm-accent-dark)] shrink-0" />
          <span>Won&apos;t appear on your profile · Deleted when the next prompt drops</span>
        </p>
      </motion.div>
    </motion.div>
  );
};
