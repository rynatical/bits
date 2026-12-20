import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { MessageSquareText, Mic, Square, Trash2 } from 'lucide-react';
import { ComposeContext, ComposeMode } from '../types';
import { AudioBubble, formatAudioTime } from './AudioBubble';
import { CapturedPhoto, CapturedVideo, CaptureStage } from './CaptureStage';
import { playSoftTap } from '../utils/sound';
import { MAX_VOICE_SEC, useVoiceRecorder, VoiceRecording } from '../utils/useVoiceRecorder';

export type { CapturedVideo } from './CaptureStage';

interface ComposeSheetProps {
  context: ComposeContext;
  onClose: () => void;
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
}

const SEGMENTS: { id: ComposeMode; label: string }[] = [
  { id: 'discussion', label: 'Talk' },
  { id: 'photo', label: 'Photo' },
  { id: 'video', label: 'Video' },
];

const ComposeTabs: React.FC<{
  mode: ComposeMode;
  onChoose: (mode: ComposeMode) => void;
  disabled?: boolean;
  /** Drawn over the camera or a picture, which is dark in every appearance. */
  overPicture?: boolean;
}> = ({ mode, onChoose, disabled, overPicture = false }) => (
  <div
    className={`relative grid grid-cols-3 p-1 ${
      overPicture ? 'rounded-full bg-black/45 backdrop-blur-md' : 'rounded-[14px] bg-[var(--bg-secondary)]'
    }`}
  >
    {SEGMENTS.map((seg) => {
      const active = mode === seg.id;
      const colour = overPicture
        ? active ? 'text-[#141413]' : 'text-white/85'
        : active ? 'text-[var(--label-primary)]' : 'text-[var(--label-secondary)]';
      return (
        <button
          key={seg.id}
          type="button"
          disabled={disabled}
          aria-pressed={active}
          onClick={() => onChoose(seg.id)}
          className={`relative z-10 text-[13px] font-semibold transition-colors cursor-pointer ${
            overPicture ? 'px-3.5 py-1 rounded-full' : 'py-1.5 rounded-[10px]'
          } ${colour}`}
        >
          {active && (
            <motion.span
              layoutId={overPicture ? 'capture-segment-pill' : 'compose-segment-pill'}
              transition={{ type: 'spring', stiffness: 480, damping: 34 }}
              className={`absolute inset-0 -z-10 ${
                overPicture ? 'rounded-full bg-white' : 'rounded-[10px] bg-[var(--bg-card)] shadow-2xs'
              }`}
            />
          )}
          {seg.label}
        </button>
      );
    })}
  </div>
);

export const ComposeSheet: React.FC<ComposeSheetProps> = ({
  context,
  onClose,
  onPublishDiscussion,
  onPublishPhoto,
  onPublishVideoQuick,
  onOpenVideoStudio,
}) => {
  const [mode, setMode] = useState<ComposeMode>(context.mode);
  const [text, setText] = useState('');
  const [caption, setCaption] = useState('');

  // Talk voice memo (one minute at most)
  const [voiceMemo, setVoiceMemo] = useState<VoiceRecording | null>(null);
  const recorder = useVoiceRecorder(setVoiceMemo, 28);

  // Captures start empty: only the camera, or a file that passes the authenticity check, fills them.
  const [photo, setPhoto] = useState<CapturedPhoto | null>(null);
  const [video, setVideo] = useState<CapturedVideo | null>(null);
  const [posting, setPosting] = useState(false);

  const toggleMemoRecord = () => {
    if (recorder.recording) recorder.stop();
    else void recorder.start();
  };

  const chooseMode = (next: ComposeMode) => {
    playSoftTap();
    recorder.stop();
    setMode(next);
  };

  const hasSomethingToPost =
    mode === 'discussion'
      ? !recorder.recording && (text.trim().length > 0 || voiceMemo !== null)
      : mode === 'photo'
        ? photo !== null
        : video !== null;
  const canPost = hasSomethingToPost && !posting;

  const publish = (): Promise<boolean> => {
    if (mode === 'discussion') return onPublishDiscussion(text.trim(), voiceMemo ?? undefined);
    if (mode === 'photo') return onPublishPhoto(photo!.url, caption.trim(), photo!.proxyUrl);
    return onPublishVideoQuick(video!, caption.trim(), context.replyingTo);
  };

  const handlePost = async () => {
    if (!canPost) return;
    playSoftTap();
    setPosting(true);
    const posted = await publish();
    setPosting(false);
    if (posted) onClose();
  };

  const handleClose = () => {
    if (!posting) onClose();
  };

  const handleEnterStudio = () => {
    if (!video) return;
    playSoftTap();
    onOpenVideoStudio({ ...video, caption: caption.trim(), replyingTo: context.replyingTo });
  };

  if (mode !== 'discussion') {
    return (
      <motion.div
        key="capture"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="absolute inset-0 z-50"
      >
        <CaptureStage
          kind={mode === 'photo' ? 'photo' : 'video'}
          photo={photo}
          video={video}
          onPhoto={setPhoto}
          onVideo={setVideo}
          caption={caption}
          onCaption={setCaption}
          posting={posting}
          onPost={() => void handlePost()}
          onCancel={handleClose}
          onOpenStudio={handleEnterStudio}
          replyingTo={mode === 'video-reply' ? context.replyingTo : undefined}
          heading={
            mode === 'video-reply' ? (
              <h3 className="text-[15.5px] font-semibold">Video Reply</h3>
            ) : (
              <ComposeTabs mode={mode} onChoose={chooseMode} disabled={posting} overPicture />
            )
          }
        />
      </motion.div>
    );
  }

  return (
    <motion.div
      key="talk"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="absolute inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-xs"
      onClick={handleClose}
    >
      <motion.div
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%' }}
        transition={{ type: 'spring', stiffness: 360, damping: 34 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-h-[92%] rounded-t-[32px] bg-[var(--bg-grouped)] border-t border-[var(--glass-border)] shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="pt-2.5 pb-1 flex justify-center shrink-0">
          <div className="w-9 h-1 rounded-full bg-[var(--label-tertiary)]/45" />
        </div>

        {/* Header */}
        <div className="px-4 py-2 flex items-center justify-between shrink-0">
          <button
            type="button"
            onClick={handleClose}
            className="text-[15px] font-medium text-[var(--label-secondary)] px-1 cursor-pointer"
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
            onClick={() => void handlePost()}
            className={`px-3.5 py-1.5 rounded-full text-[14px] font-semibold transition-colors ${
              canPost
                ? 'bg-[var(--accent)] text-[var(--accent-fg)] cursor-pointer'
                : 'bg-[var(--bg-tertiary)] text-[var(--label-tertiary)]'
            }`}
          >
            {posting ? 'Posting…' : 'Post'}
          </motion.button>
        </div>

        <div className="px-4 pb-3 shrink-0">
          <ComposeTabs mode={mode} onChoose={chooseMode} disabled={posting} />
        </div>

        <div className="overflow-y-auto no-scrollbar px-4 pb-7 safe-bottom">
          <div className="space-y-3">
            <div className="ios-card rounded-[22px] p-4 space-y-3">
              <div className="flex items-center gap-2 text-[12px] font-semibold text-[var(--warm-accent)]">
                <MessageSquareText className="w-4 h-4" />
                Talk · Text or Voice Memo
              </div>
              <textarea
                rows={4}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Write a thought, ask a question, or record a voice memo below..."
                className="w-full bg-transparent text-[16px] leading-relaxed text-[var(--label-primary)] placeholder:text-[var(--label-tertiary)] outline-none resize-none"
                autoFocus
              />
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
                        URL.revokeObjectURL(voiceMemo.audioUrl);
                        setVoiceMemo(null);
                      }}
                      aria-label="Remove voice memo"
                      className="w-8 h-8 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] flex items-center justify-center cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                  {!text.trim() && (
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
    </motion.div>
  );
};
