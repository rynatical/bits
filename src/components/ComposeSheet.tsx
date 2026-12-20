import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { MessageSquareText, Mic, Square, Trash2 } from 'lucide-react';
import { ComposeContext, ComposeMode } from '../types';
import { AudioBubble, formatAudioTime } from './AudioBubble';
import { CaptureStage } from './CaptureStage';
import { DiscardDialog, Question, useAskBeforeLeaving } from './DiscardDialog';
import { CharactersLeft } from './FormParts';
import { Segments } from './Segments';
import { SendCard } from './SendStatus';
import { Overlay, useOverlayFocus } from './Sheet';
import { useBackLayer } from '../utils/backStack';
import { CapturedPhoto, CapturedVideo } from '../utils/captureFile';
import { currentDraftAccount } from '../utils/drafts';
import { useSmallerVideo } from '../studio/useSmallerVideo';
import { listNames } from '../utils/listNames';
import {
  clearPostDraft,
  forgetLocalBlob,
  loadPostDraft,
  postDraftSlot,
  readPostDraftWordsSync,
  savePostDraft,
} from '../utils/postDrafts';
import { playSoftTap } from '../utils/sound';
import { isTooLong, TEXT_LIMITS } from '../utils/textLimits';
import { SendState } from '../utils/useSend';
import { MAX_VOICE_SEC, useVoiceRecorder, VoiceRecording } from '../utils/useVoiceRecorder';

interface ComposeSheetProps {
  context: ComposeContext;
  /** Signed-in account id for per-account post draft persistence across app drops. */
  userId?: string;
  /** The studio lies on top; the clip then stops. */
  covered?: boolean;
  onClose: () => void;
  /** How far sending is, or why it failed. */
  sendStatus?: SendState;
  /** The server can write down what is said in a voice memo. */
  writesCaptions?: boolean;
  /** The publish callbacks resolve to whether the post went out; the sheet stays open if it did not. */
  onPublishDiscussion: (text: string, voiceMemo?: VoiceRecording) => Promise<boolean>;
  onPublishPhoto: (mediaUrl: string, caption: string, proxyDataUrl?: string) => Promise<boolean>;
  onPublishVideoQuick: (
    video: CapturedVideo,
    caption: string,
    replyingTo?: ComposeContext['replyingTo']
  ) => Promise<boolean>;
  onOpenVideoStudio: (
    init: CapturedVideo & { caption: string; replyingTo?: ComposeContext['replyingTo'] }
  ) => void;
  onShowToast: (message: string) => void;
}

const TABS: { id: ComposeMode; label: string }[] = [
  { id: 'discussion', label: 'Talk' },
  { id: 'photo', label: 'Photo' },
  { id: 'video', label: 'Video' },
];

export const ComposeSheet: React.FC<ComposeSheetProps> = ({
  context,
  userId,
  covered,
  onClose,
  sendStatus,
  writesCaptions = false,
  onPublishDiscussion,
  onPublishPhoto,
  onPublishVideoQuick,
  onOpenVideoStudio,
  onShowToast,
}) => {
  const draftAccount = userId ?? currentDraftAccount();
  const slot = postDraftSlot(context.replyingTo);
  const isVideoReply = context.mode === 'video-reply';
  const initialWordsRef = useRef(draftAccount ? readPostDraftWordsSync(draftAccount, slot) : null);

  const [mode, setMode] = useState<ComposeMode>(() => {
    if (isVideoReply) return 'video-reply';
    const saved = initialWordsRef.current?.mode;
    return saved && saved !== 'video-reply' ? saved : context.mode;
  });
  const [text, setText] = useState(() => initialWordsRef.current?.text ?? '');
  const [caption, setCaption] = useState(() => initialWordsRef.current?.caption ?? '');

  // Talk voice memo (one minute at most)
  const [voiceMemo, setVoiceMemo] = useState<VoiceRecording | null>(null);
  // Captures start empty: only the camera, or a file that passes the authenticity check, fills them.
  const [photo, setPhoto] = useState<CapturedPhoto | null>(null);
  const [video, setVideo] = useState<CapturedVideo | null>(null);
  // The phone keeps a clip in its memory for as long as it has an address.
  const clipUrl = video?.videoUrl;
  useEffect(() => () => void (clipUrl && URL.revokeObjectURL(clipUrl)), [clipUrl]);
  const [posting, setPosting] = useState(false);
  const postingRef = useRef(false); // known at once, so two quick taps never post twice
  const { getSmaller, progress } = useSmallerVideo();
  const [asked, setAsked] = useState<Question | null>(null);
  const [draftHydrated, setDraftHydrated] = useState(!draftAccount);

  const clearedRef = useRef(false);
  const editedRef = useRef({
    mode: false,
    text: false,
    caption: false,
    photo: false,
    video: false,
    voiceMemo: false,
  });
  const hasEditedRef = useRef(false);

  const markEdited = useCallback((field: keyof typeof editedRef.current) => {
    editedRef.current[field] = true;
    hasEditedRef.current = true;
  }, []);

  const updateText = useCallback((next: string) => {
    markEdited('text');
    setText(next);
  }, [markEdited]);

  const updateCaption = useCallback((next: string) => {
    markEdited('caption');
    setCaption(next);
  }, [markEdited]);

  const updatePhoto = useCallback((next: CapturedPhoto | null) => {
    markEdited('photo');
    setPhoto((prev) => {
      if (prev && prev.url !== next?.url && prev.url.startsWith('blob:')) {
        forgetLocalBlob(prev.url);
        URL.revokeObjectURL(prev.url);
      }
      return next;
    });
  }, [markEdited]);

  const updateVideo = useCallback((next: CapturedVideo | null) => {
    markEdited('video');
    setVideo((prev) => {
      if (prev && prev.videoUrl !== next?.videoUrl && prev.videoUrl.startsWith('blob:')) {
        forgetLocalBlob(prev.videoUrl);
        URL.revokeObjectURL(prev.videoUrl);
      }
      if (prev?.posterUrl && prev.posterUrl !== next?.posterUrl && prev.posterUrl.startsWith('blob:')) {
        forgetLocalBlob(prev.posterUrl);
        URL.revokeObjectURL(prev.posterUrl);
      }
      return next;
    });
  }, [markEdited]);

  const updateVoiceMemo = useCallback((next: VoiceRecording | null) => {
    markEdited('voiceMemo');
    setVoiceMemo((prev) => {
      if (prev && prev.audioUrl !== next?.audioUrl && prev.audioUrl.startsWith('blob:')) {
        forgetLocalBlob(prev.audioUrl);
        URL.revokeObjectURL(prev.audioUrl);
      }
      return next;
    });
  }, [markEdited]);

  const recorder = useVoiceRecorder(updateVoiceMemo, 28);

  const clearDraftNow = useCallback(() => {
    clearedRef.current = true;
    if (draftAccount) void clearPostDraft(draftAccount, slot);
  }, [draftAccount, slot]);

  // Restore any unposted draft (words + photo/video/voice memo blobs) for this account; never auto-posts.
  useEffect(() => {
    if (!draftAccount) return;
    let cancelled = false;
    void loadPostDraft(draftAccount, { slot }).then((restored) => {
      if (cancelled || clearedRef.current) return;
      if (restored) {
        if (!isVideoReply && !editedRef.current.mode && restored.mode !== 'video-reply') {
          setMode(restored.mode);
        }
        if (!editedRef.current.text && restored.text) setText(restored.text);
        if (!editedRef.current.caption && restored.caption) setCaption(restored.caption);
        if (!editedRef.current.photo && restored.photo) setPhoto(restored.photo);
        if (!editedRef.current.video && restored.video) setVideo(restored.video);
        if (!editedRef.current.voiceMemo && restored.voiceMemo) setVoiceMemo(restored.voiceMemo);
      }
      setDraftHydrated(true);
    });
    return () => {
      cancelled = true;
    };
  }, [draftAccount, slot, isVideoReply]);

  // Persist unposted changes to IndexedDB (+ lightweight words backup) so an app drop loses nothing.
  useEffect(() => {
    if (!draftAccount || clearedRef.current || !draftHydrated || !hasEditedRef.current) return;
    void savePostDraft(draftAccount, { mode, text, caption, photo, video, voiceMemo }, { slot });
  }, [draftAccount, slot, mode, text, caption, photo, video, voiceMemo, draftHydrated]);

  const toggleMemoRecord = () => {
    if (recorder.recording) recorder.stop();
    else void recorder.start();
  };

  const chooseMode = (next: ComposeMode) => {
    recorder.stop();
    markEdited('mode');
    setMode(next);
  };

  const hasSomethingToPost =
    mode === 'discussion'
      ? !recorder.recording && (text.trim().length > 0 || voiceMemo !== null)
      : mode === 'photo'
        ? photo !== null
        : video !== null && video.fit !== 'choose';
  const tooLong = mode === 'discussion' ? isTooLong(text, TEXT_LIMITS.talk) : isTooLong(caption, TEXT_LIMITS.caption);
  const canPost = hasSomethingToPost && !tooLong && !posting;

  /** One post is one tab. What the other tabs hold is only given up once the person has agreed. */
  const withoutOtherTabs = (only: string, confirmLabel: string, goOn: () => void) => {
    const others = [
      mode !== 'discussion' && (text.trim() || voiceMemo) && 'Talk',
      mode !== 'photo' && photo && 'photo',
      mode !== 'video' && mode !== 'video-reply' && video && 'video',
      mode === 'discussion' && !photo && !video && caption.trim() && 'caption',
    ].filter((what) => typeof what === 'string' && what !== '') as string[];
    if (others.length === 0) return goOn();
    const yours = `your ${listNames(others)}`;
    setAsked({
      title: `Discard ${yours}?`,
      text: `${only} Y${yours.slice(1)} won't be kept.`,
      confirmLabel,
      onConfirm: () => {
        setAsked(null);
        if (mode === 'discussion') updateCaption('');
        else {
          updateText('');
          updateVoiceMemo(null);
        }
        if (mode !== 'photo') updatePhoto(null);
        if (mode !== 'video' && mode !== 'video-reply') updateVideo(null);
        goOn();
      },
    });
  };

  const publish = async (): Promise<boolean> => {
    if (mode === 'discussion') return onPublishDiscussion(text.trim(), voiceMemo ?? undefined);
    if (mode === 'photo') return onPublishPhoto(photo!.url, caption.trim(), photo!.proxyUrl);
    const toSend = video!.fit === 'smaller' ? await getSmaller(video!.file!) : video!;
    return toSend !== null && onPublishVideoQuick(toSend, caption.trim(), context.replyingTo);
  };

  const post = async () => {
    if (postingRef.current) return;
    postingRef.current = true;
    setPosting(true);
    const posted = await publish();
    postingRef.current = false;
    setPosting(false);
    if (posted) {
      clearDraftNow();
      onClose();
    }
  };
  const handlePost = () => {
    if (!canPost) return;
    playSoftTap();
    const what = mode === 'discussion' ? 'Talk' : mode === 'photo' ? 'photo' : 'video';
    withoutOtherTabs(`Only this ${what} gets posted.`, 'Post and discard', () => void post());
  };

  const { leave, question } = useAskBeforeLeaving(
    recorder.recording || voiceMemo !== null || photo !== null || video !== null || `${text}${caption}`.trim() !== '',
    "It isn't posted yet, and it won't be kept."
  );
  const handleClose = () => {
    if (!posting) {
      leave(() => {
        clearDraftNow();
        onClose();
      });
    }
  };
  useBackLayer(handleClose);
  const box = useOverlayFocus(handleClose);
  const isTalk = mode === 'discussion';
  useEffect(() => {
    // The tab that was tapped goes with its screen, and the focus with it
    if (!box.current?.contains(document.activeElement)) box.current?.focus({ preventScroll: true });
  }, [box, isTalk]);

  const handleEnterStudio = (clip: CapturedVideo) => {
    playSoftTap();
    withoutOtherTabs('Only this video goes on to the studio.', 'Discard and go on', () =>
      onOpenVideoStudio({ ...clip, caption: caption.trim(), replyingTo: context.replyingTo })
    );
  };

  const questions = (
    <>
      {question}
      <AnimatePresence>{asked && <DiscardDialog {...asked} onCancel={() => setAsked(null)} />}</AnimatePresence>
    </>
  );

  const inDialog = (screen: React.ReactNode) => (
    <div
      ref={box}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'video-reply' ? 'Video Reply' : 'New Bit'}
      className="absolute inset-0 z-50 outline-none"
    >
      {screen}
    </div>
  );

  if (!isTalk) {
    return inDialog(
      <motion.div
        key="capture"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        inert={covered}
        className="absolute inset-0 z-50"
      >
        <CaptureStage
          kind={mode === 'photo' ? 'photo' : 'video'}
          photo={photo}
          video={video}
          onPhoto={updatePhoto}
          onVideo={(next) => {
            updateVideo(next);
            if (next && mode === 'photo') {
              markEdited('mode');
              setMode('video');
            }
          }}
          caption={caption}
          onCaption={updateCaption}
          posting={posting}
          covered={covered}
          sendStatus={sendStatus}
          onPost={handlePost}
          onCancel={handleClose}
          onOpenStudio={handleEnterStudio}
          replyingTo={mode === 'video-reply' ? context.replyingTo : undefined}
          onShowToast={onShowToast}
          heading={
            mode === 'video-reply' ? (
              <h3 className="text-[15.5px] font-semibold">Video Reply</h3>
            ) : (
              <Segments options={TABS} value={mode} onChoose={chooseMode} disabled={posting} overPicture />
            )
          }
        />
        {progress}
        {questions}
      </motion.div>
    );
  }

  return (
    <Overlay key="talk" onTapOutside={handleClose} className="items-end">
      <motion.div
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="New Bit"
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%' }}
        transition={{ type: 'spring', stiffness: 360, damping: 34 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-h-[92%] rounded-t-[32px] bg-[var(--bg-grouped)] border-t border-[var(--glass-border)] shadow-2xl flex flex-col overflow-hidden outline-none"
      >
        <div className="pt-2.5 pb-1 flex justify-center shrink-0">
          <div className="w-9 h-1 rounded-full bg-[var(--label-tertiary)]/45" />
        </div>

        {/* Header */}
        <div className="px-4 py-2 flex items-center justify-between shrink-0">
          <button
            type="button"
            onClick={handleClose}
            className="tap-area text-[15px] font-medium text-[var(--label-secondary)] px-1 cursor-pointer"
          >
            Cancel
          </button>
          <h3 className="text-[15.5px] font-semibold text-[var(--label-primary)]">
            New Bit
          </h3>
          <motion.button
            type="button"
            disabled={!canPost}
            whileTap={canPost ? { scale: 0.94 } : undefined}
            onClick={handlePost}
            className={`tap-area px-3.5 py-1.5 rounded-full text-[14px] font-semibold transition-colors ${
              canPost
                ? 'bg-[var(--accent)] text-[var(--accent-fg)] cursor-pointer'
                : 'bg-[var(--bg-tertiary)] text-[var(--label-tertiary)]'
            }`}
          >
            {posting ? 'Posting…' : 'Post'}
          </motion.button>
        </div>

        <div className="px-4 pb-3 shrink-0">
          <Segments options={TABS} value={mode} onChoose={chooseMode} disabled={posting} />
        </div>

        <div className="overflow-y-auto no-scrollbar px-4 pb-7 safe-bottom">
          <div className="space-y-3">
            <SendCard status={sendStatus} onRetry={handlePost} />
            <div className="ios-card rounded-[22px] p-4 space-y-3">
              <div className="flex items-center gap-2 text-[12px] font-semibold text-[var(--warm-accent)]">
                <MessageSquareText className="w-4 h-4" />
                Talk · Text or Voice Memo
              </div>
              <textarea
                rows={4}
                value={text}
                readOnly={posting}
                onChange={(e) => updateText(e.target.value)}
                placeholder="Write a thought, ask a question, or record a voice memo below..."
                className="w-full bg-transparent text-[16px] leading-relaxed text-[var(--label-primary)] placeholder:text-[var(--label-tertiary)] outline-none resize-none"
                autoFocus
              />
              <CharactersLeft text={text} max={TEXT_LIMITS.talk} />
            </div>

            <div className="ios-card rounded-[20px] p-3.5 space-y-2.5">
              {voiceMemo ? (
                <>
                  <div className="flex items-center justify-between gap-3">
                    <AudioBubble
                      audioUrl={voiceMemo.audioUrl}
                      durationSec={voiceMemo.durationSec}
                      bars={voiceMemo.bars.filter((_, i) => i % 2 === 0)}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        playSoftTap();
                        updateVoiceMemo(null);
                      }}
                      aria-label="Remove voice memo"
                      className="tap-area w-8 h-8 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] flex items-center justify-center cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                  {voiceMemo.note && (
                    <p role="alert" className="text-[12px] leading-snug text-[var(--label-secondary)] px-1">
                      {voiceMemo.note}
                    </p>
                  )}
                  {writesCaptions && !text.trim() && (
                    <p className="text-[12px] leading-snug text-[var(--label-tertiary)] px-1">
                      A caption is added after you post.
                    </p>
                  )}
                </>
              ) : (
                <div className="space-y-2">
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.97 }}
                    onClick={toggleMemoRecord}
                    className={`w-full h-10 rounded-full text-[13.5px] font-semibold flex items-center justify-center gap-2 cursor-pointer ${
                      recorder.recording
                        ? 'bg-[var(--warm-accent)] text-[var(--warm-accent-fg)]'
                        : 'bg-[var(--bg-secondary)] text-[var(--label-primary)]'
                    }`}
                  >
                    {recorder.recording ? (
                      <>
                        <Square className="w-3 h-3 fill-current" />
                        <span className="tabular-nums">
                          Recording · {formatAudioTime(recorder.seconds)} / 1:00 (Tap to stop)
                        </span>
                      </>
                    ) : (
                      <>
                        <Mic className="w-4 h-4 text-[var(--warm-accent)]" />
                        <span>Record Voice Memo (1:00 max)</span>
                      </>
                    )}
                  </motion.button>
                  {recorder.error && (
                    <p className="text-[12px] leading-snug text-[var(--warm-accent)] px-1">{recorder.error}</p>
                  )}
                  {recorder.recording && (
                    <div className="h-1 w-full rounded-full bg-[var(--bg-secondary)] overflow-hidden">
                      <div
                        className="h-full bg-[var(--warm-accent)] rounded-full transition-all duration-300"
                        style={{ width: `${Math.min(100, (recorder.seconds / MAX_VOICE_SEC) * 100)}%` }}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </motion.div>
      {questions}
    </Overlay>
  );
};
