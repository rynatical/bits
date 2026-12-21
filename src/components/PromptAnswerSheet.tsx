import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Clock, Loader2, RotateCcw, X } from 'lucide-react';
import { useBackLayer } from '../utils/backStack';
import { CapturedPhoto, CapturedVideo, prepareFromPhoneCamera } from '../utils/captureFile';
import { playSoftTap } from '../utils/sound';
import { SendState } from '../utils/useSend';
import { CaptureNote, CaptureTop, overPictureButton, PostButton } from './CaptureLayer';
import { CapturePreview } from './CapturePreview';
import { useAskBeforeLeaving } from './DiscardDialog';
import { InlineCameraCaptureResult, InlineCameraViewfinder } from './InlineCameraViewfinder';
import { SaveButton } from './SaveButton';
import { Segments } from './Segments';
import { SendCard } from './SendStatus';
import { useOverlayFocus } from './Sheet';

interface PromptAnswerSheetProps {
  /** Either answering today's Daily Prompt OR replying visually (photo/video) to a friend's prompt bit */
  mode: 'answer' | 'visual-reply';
  targetFriendName?: string;
  question: string;
  expiresAt: number;
  /** The next prompt has started, so nothing can be sent for this one any more. */
  replaced?: boolean;
  /** How far sending is, or why it failed. */
  sendStatus?: SendState;
  onClose: () => void;
  onSeeAnswers: () => void;
  onCaptureComplete: (payload: {
    mediaType: 'photo' | 'video';
    mediaUrl?: string;
    videoUrl?: string;
    durationSec?: number;
  }) => Promise<boolean | void> | boolean | void;
  onShowToast: (message: string) => void;
}

type MediaType = 'photo' | 'video';
const MEDIA_TYPES: { id: MediaType; label: string }[] = [
  { id: 'photo', label: 'Photo' },
  { id: 'video', label: 'Video' },
];
const MAX_ANSWER_SEC = 15;

function formatCountdown(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Pure In-The-Moment Daily Prompt Capture, over the whole screen:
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
  replaced = false,
  sendStatus,
  onClose,
  onSeeAnswers,
  onCaptureComplete,
  onShowToast,
}) => {
  const [mediaType, setMediaType] = useState<MediaType>('photo');
  const [photo, setPhoto] = useState<CapturedPhoto | null>(null);
  const [video, setVideo] = useState<CapturedVideo | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [recording, setRecording] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [saved, setSaved] = useState(false);
  const [secondsRemaining, setSecondsRemaining] = useState(() =>
    Math.max(0, Math.floor((expiresAt - Date.now()) / 1000))
  );
  const phoneCameraRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const sync = () => setSecondsRemaining(Math.max(0, Math.floor((expiresAt - Date.now()) / 1000)));
    sync();
    if (expiresAt <= Date.now()) return;
    const id = window.setInterval(sync, 1000);
    return () => window.clearInterval(id);
  }, [expiresAt]);

  const captured = photo !== null || video !== null;
  const timeIsUp = mode === 'answer' && secondsRemaining === 0;
  const refusal = sendStatus?.kind === 'failed' && sendStatus.final ? sendStatus.message : null;
  const tooLate = (replaced || timeIsUp || refusal !== null) && !submitting;
  const { leave, question: leaveQuestion } = useAskBeforeLeaving(
    captured && !(tooLate && saved),
    tooLate ? "It isn't saved to your phone, and it won't be kept." : "It isn't sent yet, and it won't be kept.",
    'Keep it'
  );

  const handleClose = () => {
    if (!submitting) leave(onClose);
  };
  useBackLayer(handleClose);
  const box = useOverlayFocus(handleClose);
  useBackLayer(() => {}, { open: recording }); // a slip of the thumb must not end a recording

  const handlePhoneCamera = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    setProblem(null);
    setPreparing(true);
    const result = await prepareFromPhoneCamera(file, mediaType);
    setPreparing(false);
    input.value = '';
    if ('reason' in result) setProblem(`${result.title}. ${result.reason}`);
    else if ('photo' in result) setPhoto(result.photo);
    else setVideo(result.video);
  };

  const handleInlineCapture = (res: InlineCameraCaptureResult) => {
    if (res.kind === 'photo') setPhoto({ url: res.mediaUrl, proxyUrl: res.proxyDataUrl });
    else setVideo({ ...res, posterUrl: res.mediaUrl });
  };

  const handleRetake = () => {
    playSoftTap();
    setPhoto(null);
    setVideo(null);
  };

  const handleSend = async () => {
    if (!captured || submitting) return;
    playSoftTap();
    setSubmitting(true);
    try {
      const ok = await onCaptureComplete(
        video
          ? { mediaType: 'video', mediaUrl: video.posterUrl, videoUrl: video.videoUrl, durationSec: video.durationSec }
          : { mediaType: 'photo', mediaUrl: photo?.url }
      );
      if (ok !== false) onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const onlyCamera = recording && !captured && !tooLate;
  const kind = video ? 'video' : 'photo';
  const closedTitle = replaced ? 'The next prompt has started' : timeIsUp ? 'The 10 minutes are up' : refusal;
  const goOn = replaced ? 'See the next prompt' : 'See answers';
  const heading = (
    <div className="mx-auto max-w-[336px] rounded-[22px] bg-black/56 backdrop-blur-xl border border-white/16 px-4 py-3 text-center shadow-[0_10px_28px_rgba(0,0,0,0.45)] space-y-1.5">
      {mode === 'answer' ? (
        <div className="flex items-center justify-center gap-2">
          <span className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-white/60">
            Today&apos;s Prompt
          </span>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--warm-accent)]/22 text-[12px] font-bold text-[var(--warm-accent-dark)] tabular-nums">
            <Clock className="w-3 h-3" />
            {formatCountdown(secondsRemaining)} left
          </span>
        </div>
      ) : (
        <p className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-[var(--warm-accent-dark)]">
          Visual Reply
        </p>
      )}
      <h3 className="font-display text-[24px] font-bold leading-[1.18] tracking-[-0.02em] text-white">
        {mode === 'answer' ? question : `Reply to ${targetFriendName} with a photo or video`}
      </h3>
    </div>
  );

  return (
    <motion.div
      ref={box}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'answer' ? `Answer: ${question}` : `Reply to ${targetFriendName}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="absolute inset-0 z-[58] bg-black text-white overflow-hidden outline-none"
    >
      <input
        ref={phoneCameraRef}
        type="file"
        accept={mediaType === 'video' ? 'video/*' : 'image/*'}
        capture="environment"
        onChange={(e) => void handlePhoneCamera(e)}
        className="hidden"
      />

      {tooLate && captured ? (
        <CapturePreview
          photoUrl={video ? video.posterUrl : photo?.url}
          videoUrl={video?.videoUrl}
          durationSec={video?.durationSec}
        >
          <div className="px-1 space-y-1 text-center">
            <p className="text-[17px] font-semibold">{closedTitle}</p>
            <p className="text-[13.5px] leading-snug text-white/85">
              Your {kind} can&apos;t be {mode === 'answer' ? 'posted' : 'sent'} any more. You can keep it on your phone.
            </p>
          </div>
          <SaveButton
            url={(video?.videoUrl ?? photo?.url)!}
            kind={kind}
            onShowToast={onShowToast}
            onSaved={() => setSaved(true)}
            iconClass="w-4 h-4"
            className="w-full h-12 rounded-full bg-white text-[#141413] text-[14.5px] font-bold flex items-center justify-center gap-2 cursor-pointer"
          >
            Save to your phone
          </SaveButton>
          <button type="button" onClick={() => leave(onSeeAnswers)} className={`${overPictureButton} w-full`}>
            {goOn}
          </button>
        </CapturePreview>
      ) : tooLate ? (
        <div className="absolute inset-0 px-8 flex flex-col items-center justify-center text-center gap-4">
          <Clock className="w-7 h-7 text-[var(--warm-accent-dark)]" />
          <div className="space-y-1">
            <p className="text-[17px] font-semibold">{closedTitle}</p>
            <p className="text-[13.5px] text-white/75 leading-snug max-w-[280px]">
              {replaced
                ? 'The answers to the last one are gone.'
                : "You can still look at your friends' answers and reply with a photo or video."}
            </p>
          </div>
          <motion.button
            type="button"
            whileTap={{ scale: 0.96 }}
            onClick={onSeeAnswers}
            className="h-12 px-8 rounded-full bg-white text-[#141413] text-[14.5px] font-bold cursor-pointer"
          >
            {goOn}
          </motion.button>
        </div>
      ) : captured ? (
        <CapturePreview
          photoUrl={video ? video.posterUrl : photo?.url}
          videoUrl={video?.videoUrl}
          durationSec={video?.durationSec}
          silent={video?.silent}
          endedBecause={video?.endedBecause}
          covered={submitting}
        >
          <SendCard status={sendStatus} onRetry={() => void handleSend()} />
          <p className="text-center text-[12px] text-white/85">
            Won&apos;t appear on your profile · Deleted when the next prompt drops
          </p>
          <div className="flex items-center gap-2">
            <button type="button" disabled={submitting} onClick={() => leave(handleRetake)} className={overPictureButton}>
              <RotateCcw className="w-4 h-4" />
              Retake
            </button>
            <PostButton
              busy={submitting}
              label={mode === 'answer' ? 'Post' : 'Send'}
              busyLabel={mode === 'answer' ? 'Posting…' : 'Sending…'}
              onClick={() => void handleSend()}
            />
          </div>
        </CapturePreview>
      ) : preparing ? (
        <div className="absolute inset-0 flex items-center justify-center gap-2 text-white/85 text-[14px] font-medium">
          <Loader2 className="w-4 h-4 animate-spin" />
          One moment…
        </div>
      ) : (
        <>
          <InlineCameraViewfinder
            mode={mediaType}
            maxVideoSec={MAX_ANSWER_SEC}
            onCapture={handleInlineCapture}
            onFallbackNativeCamera={() => phoneCameraRef.current?.click()}
            onRecordingChange={setRecording}
            heading={heading}
          />
          {!recording && (
            <CaptureNote>
              {problem ?? <>Won&apos;t appear on your profile · Deleted when the next prompt drops</>}
            </CaptureNote>
          )}
        </>
      )}

      {!onlyCamera && (
        <CaptureTop
          leaveLabel="Close"
          leave={<X className="w-5 h-5" />}
          onLeave={() => leave(onClose)}
          disabled={submitting}
          plainBelow
          below={
            captured && !tooLate && heading
          }
        >
          {!captured && !tooLate && <Segments options={MEDIA_TYPES} value={mediaType} onChoose={setMediaType} overPicture />}
        </CaptureTop>
      )}
      {leaveQuestion}
    </motion.div>
  );
};
