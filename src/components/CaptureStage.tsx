import React, { useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { CornerDownRight, Loader2, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { ComposeContext } from '../types';
import { useBackLayer } from '../utils/backStack';
import { CapturedPhoto, CapturedVideo, cannotOpen, prepareFile } from '../utils/captureFile';
import { MAX_VIDEO_SEC, verifyMediaAuthenticity } from '../utils/mediaAuth';
import { playSoftTap } from '../utils/sound';
import { isTooLong, TEXT_LIMITS } from '../utils/textLimits';
import { SendState } from '../utils/useSend';
import { AuthenticityModal, AuthenticityModalState } from './AuthenticityModal';
import { CaptureNote, CaptureTop, overPictureButton, PostButton } from './CaptureLayer';
import { CapturePreview } from './CapturePreview';
import { useAskBeforeLeaving } from './DiscardDialog';
import { CharactersLeft } from './FormParts';
import { InlineCameraCaptureResult, InlineCameraViewfinder } from './InlineCameraViewfinder';
import { SendCard } from './SendStatus';

interface CaptureStageProps {
  kind: 'photo' | 'video';
  photo: CapturedPhoto | null;
  video: CapturedVideo | null;
  onPhoto: (photo: CapturedPhoto | null) => void;
  onVideo: (video: CapturedVideo | null) => void;
  caption: string;
  onCaption: (caption: string) => void;
  posting: boolean;
  /** True while the studio lies on top. */
  covered?: boolean;
  sendStatus?: SendState;
  onPost: () => void;
  onCancel: () => void;
  onOpenStudio: (video: CapturedVideo) => void;
  replyingTo?: ComposeContext['replyingTo'];
  onShowToast: (message: string) => void;
  /** The Talk / Photo / Video switch, or the title of a video reply. */
  heading: React.ReactNode;
}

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
  covered = false,
  sendStatus,
  onPost,
  onCancel,
  onOpenStudio,
  replyingTo,
  onShowToast,
  heading,
}) => {
  const made = kind === 'photo' ? photo?.url : video?.videoUrl;
  const [preparing, setPreparing] = useState(false);
  const [recording, setRecording] = useState(false);
  const [authModal, setAuthModal] = useState<AuthenticityModalState | null>(null);
  useBackLayer(() => {}, { open: recording }); // a slip of the thumb must not end a recording
  useBackLayer(() => setAuthModal(null), { open: authModal?.phase === 'failed' });
  // capture="environment" opens the phone's own camera; the other input picks an existing file
  const phoneCameraRef = useRef<HTMLInputElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const captured = kind === 'photo' ? photo !== null : video !== null;
  const tooLong = kind === 'video' && video?.fit === 'choose';
  const captionTooLong = isTooLong(caption, TEXT_LIMITS.caption);

  /** Takes the file, or puts the reason it cannot be used on screen. */
  const takeFile = async (file: File) => {
    const result = await prepareFile(file, kind, { canEdit: true });
    if ('reason' in result) {
      setAuthModal({ phase: 'failed', ...result });
    } else if ('photo' in result) {
      if (kind === 'photo') onPhoto(result.photo);
      setAuthModal(kind === 'photo' ? null : { phase: 'failed', title: 'This is a photo', reason: 'Switch to Photo to share it.' });
    } else {
      if (kind === 'video') {
        onVideo(result.video);
        // Too long to post: the person chooses a part of it there.
        if (result.video.fit === 'choose') onOpenStudio(result.video);
      } else {
        URL.revokeObjectURL(result.video.videoUrl);
      }
      setAuthModal(kind === 'video' ? null : { phase: 'failed', title: 'This is a video', reason: 'Switch to Video to share it.' });
    }
  };

  const handlePhoneCamera = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    setPreparing(true);
    try {
      // On a computer, and on some phones, any file can be picked here too.
      const check = kind === 'video' ? await verifyMediaAuthenticity(file) : { ok: true };
      if (check.ok) await takeFile(file);
      else setAuthModal({ phase: 'failed', reason: check.reason });
    } catch {
      setAuthModal({ phase: 'failed', ...cannotOpen(kind) });
    }
    setPreparing(false);
    input.value = '';
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    setAuthModal({ phase: 'checking' });
    try {
      const check = await verifyMediaAuthenticity(file);
      if (check.ok) await takeFile(file);
      else setAuthModal({ phase: 'failed', reason: check.reason });
    } catch {
      setAuthModal({ phase: 'failed', ...cannotOpen(kind) });
    }
    input.value = '';
  };

  const handleInlineCapture = (res: InlineCameraCaptureResult) => {
    if (res.kind === 'photo') onPhoto({ url: res.mediaUrl, proxyUrl: res.proxyDataUrl });
    else onVideo({ videoUrl: res.videoUrl, posterUrl: res.mediaUrl, durationSec: res.durationSec });
  };

  const { leave: askFirst, question } = useAskBeforeLeaving(
    true,
    `Your ${kind} isn't posted yet, and it won't be kept.`,
    'Keep it'
  );
  const handleRetake = () => {
    playSoftTap();
    if (kind === 'photo') onPhoto(null);
    else onVideo(null);
  };

  return (
    <div className="absolute inset-0 bg-black text-white overflow-hidden">
      <input
        ref={phoneCameraRef}
        type="file"
        accept={kind === 'photo' ? 'image/*' : 'video/*'}
        capture="environment"
        onChange={(e) => void handlePhoneCamera(e)}
        className="hidden"
      />
      <input
        ref={uploadRef}
        type="file"
        accept={kind === 'photo' ? 'image/*' : 'video/*'}
        onChange={(e) => void handleUpload(e)}
        className="hidden"
      />

      {captured ? (
        <CapturePreview
          key={kind}
          photoUrl={kind === 'photo' ? photo?.url : video?.posterUrl}
          videoUrl={kind === 'video' ? video?.videoUrl : undefined}
          durationSec={kind === 'video' ? video?.durationSec : undefined}
          covered={posting || covered}
        >
          <SendCard
            status={tooLong ? undefined : sendStatus}
            onRetry={onPost}
            made={made ? { url: made, kind, onShowToast } : undefined}
          />
          <input
            type="text"
            value={caption}
            readOnly={posting}
            onChange={(e) => onCaption(e.target.value)}
            aria-label="Caption"
            placeholder="Add a caption (optional)"
            className="w-full h-12 px-4 rounded-full bg-black/45 backdrop-blur-md border border-white/18 text-[16px] text-white placeholder:text-white/75 outline-none"
          />
          <CharactersLeft text={caption} max={TEXT_LIMITS.caption} overPicture />
          <div className="flex items-center gap-2">
            <button type="button" disabled={posting} onClick={() => askFirst(handleRetake)} className={overPictureButton}>
              <RotateCcw className="w-4 h-4" />
              Retake
            </button>
            {video && kind === 'video' && !tooLong && (
              <button
                type="button"
                disabled={posting || captionTooLong}
                onClick={() => onOpenStudio(video)}
                aria-label="Edit in Video Studio"
                className={overPictureButton}
              >
                <SlidersHorizontal className="w-4 h-4" />
                Studio
              </button>
            )}
            {video && tooLong ? (
              <PostButton
                busy={false}
                disabled={captionTooLong}
                label="Choose up to 30 seconds"
                busyLabel=""
                onClick={() => onOpenStudio(video)}
              />
            ) : (
              <PostButton
                busy={posting}
                disabled={captionTooLong || (sendStatus?.kind === 'failed' && sendStatus.final)}
                label="Post"
                busyLabel="Posting…"
                onClick={onPost}
              />
            )}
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
            mode={kind}
            maxVideoSec={MAX_VIDEO_SEC}
            onCapture={handleInlineCapture}
            onFallbackNativeCamera={() => phoneCameraRef.current?.click()}
            onUpload={() => uploadRef.current?.click()}
            onRecordingChange={setRecording}
          />
          {!recording && (
            <CaptureNote>Only live camera captures, phone camera, or Bits exported media allowed.</CaptureNote>
          )}
        </>
      )}

      {!(recording && !captured) && (
        <CaptureTop
          leaveLabel="Cancel"
          leave="Cancel"
          onLeave={onCancel}
          disabled={posting}
          below={
            replyingTo && (
              <div className="flex items-start gap-2">
                <CornerDownRight className="w-4 h-4 text-[var(--warm-accent-dark)] mt-0.5 shrink-0" />
                <div className="min-w-0">
                  <p className="text-[12px] font-semibold">Video reply to {replyingTo.authorName}</p>
                  <p className="text-[12px] text-white/80 truncate">&ldquo;{replyingTo.snippet}&rdquo;</p>
                </div>
              </div>
            )
          }
        >
          {heading}
        </CaptureTop>
      )}

      {question}
      <AnimatePresence>
        {authModal && <AuthenticityModal state={authModal} onDismiss={() => setAuthModal(null)} />}
      </AnimatePresence>
    </div>
  );
};
