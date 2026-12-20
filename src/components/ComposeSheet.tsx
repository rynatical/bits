import React, { useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowRight,
  Camera,
  CornerDownRight,
  Image as ImageIcon,
  Loader2,
  MessageSquareText,
  Mic,
  ShieldCheck,
  Square,
  Trash2,
  Video,
} from 'lucide-react';
import { ComposeContext, ComposeMode } from '../types';
import {
  downscaleImageTo720p,
  MAX_VIDEO_SEC,
  readCapturedVideo,
  verifyMediaAuthenticity,
  videoLimitReason,
} from '../utils/mediaAuth';
import { AudioBubble, formatAudioTime } from './AudioBubble';
import { AuthenticityModal, AuthenticityModalState } from './AuthenticityModal';
import {
  canUseInlineCamera,
  InlineCameraCaptureResult,
  InlineCameraViewfinder,
} from './InlineCameraViewfinder';
import { generateLowResProxyDataUrl } from '../utils/mediaCache';
import { playSoftTap } from '../utils/sound';
import { MAX_VOICE_SEC, useVoiceRecorder, VoiceRecording } from '../utils/useVoiceRecorder';

export interface CapturedVideo {
  videoUrl: string;
  posterUrl?: string;
  durationSec?: number;
}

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

/** What the preview box shows before there is a capture. */
const NothingCaptured: React.FC<{ icon: React.ReactNode; label: string; busy: boolean }> = ({
  icon,
  label,
  busy,
}) => (
  <div className="rounded-[22px] aspect-[4/3] bg-[var(--bg-secondary)] border border-[var(--separator)] flex flex-col items-center justify-center gap-2.5">
    <div className="w-12 h-12 rounded-full bg-[var(--bg-card)] text-[var(--label-tertiary)] flex items-center justify-center">
      {busy ? <Loader2 className="w-5 h-5 animate-spin text-[var(--warm-accent)]" /> : icon}
    </div>
    <p className="text-[13px] font-medium text-[var(--label-secondary)]">{busy ? 'One moment…' : label}</p>
  </div>
);

const SEGMENTS: { id: ComposeMode; label: string }[] = [
  { id: 'discussion', label: 'Talk' },
  { id: 'photo', label: 'Photo' },
  { id: 'video', label: 'Video' },
];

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
  const [photo, setPhoto] = useState<{ url: string; proxyUrl?: string } | null>(null);
  const [video, setVideo] = useState<CapturedVideo | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [posting, setPosting] = useState(false);
  const [authModal, setAuthModal] = useState<AuthenticityModalState | null>(null);
  const [inlineCamOpen, setInlineCamOpen] = useState<boolean>(false);

  // Live camera inputs (capture="environment" opens the phone's own camera directly)
  const photoCameraRef = useRef<HTMLInputElement>(null);
  const videoCameraRef = useRef<HTMLInputElement>(null);
  // Existing files: only accepted when they come from a phone camera or from bits
  const photoImportRef = useRef<HTMLInputElement>(null);
  const videoImportRef = useRef<HTMLInputElement>(null);

  const isVideoReply = mode === 'video-reply';
  const isVideoMode = mode === 'video' || isVideoReply;

  const toggleMemoRecord = () => {
    if (recorder.recording) recorder.stop();
    else void recorder.start();
  };

  const loadPhoto = async (file: File) => {
    const [url, proxyUrl] = await Promise.all([downscaleImageTo720p(file), generateLowResProxyDataUrl(file)]);
    setPhoto({ url, proxyUrl });
  };

  /** Returns false, with the reason on screen, when the clip is over the limits. */
  const loadVideo = async (file: File): Promise<boolean> => {
    const { posterUrl, durationSec } = await readCapturedVideo(file);
    const reason = videoLimitReason(file, durationSec);
    if (reason) {
      setAuthModal({ phase: 'failed', title: "This video can't be shared", reason });
      return false;
    }
    setVideo({
      videoUrl: URL.createObjectURL(file),
      posterUrl,
      durationSec: durationSec === undefined ? undefined : Math.max(1, Math.round(durationSec)),
    });
    return true;
  };

  const handleLiveCamera = async (e: React.ChangeEvent<HTMLInputElement>, kind: 'photo' | 'video') => {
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

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>, kind: 'photo' | 'video') => {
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
    setInlineCamOpen(false);
    if (res.kind === 'photo') {
      setPhoto({ url: res.mediaUrl, proxyUrl: res.proxyDataUrl });
    } else {
      setVideo({ videoUrl: res.videoUrl, posterUrl: res.mediaUrl, durationSec: res.durationSec });
    }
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

  return (
    <motion.div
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
            {isVideoReply ? 'Video Reply' : 'New Bit'}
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

        {/* 3 Clean Tabs: Talk | Photo | Video */}
        {!isVideoReply && (
          <div className="px-4 pb-3 shrink-0">
            <div className="relative grid grid-cols-3 p-1 rounded-[14px] bg-[var(--bg-secondary)]">
              {SEGMENTS.map((seg) => {
                const active = mode === seg.id;
                return (
                  <button
                    key={seg.id}
                    type="button"
                    onClick={() => {
                      playSoftTap();
                      setInlineCamOpen(false);
                      recorder.stop();
                      setMode(seg.id);
                    }}
                    className={`relative z-10 py-1.5 text-[13px] font-semibold rounded-[10px] transition-colors cursor-pointer ${
                      active ? 'text-[var(--label-primary)]' : 'text-[var(--label-secondary)]'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="compose-segment-pill"
                        transition={{ type: 'spring', stiffness: 480, damping: 34 }}
                        className="absolute inset-0 -z-10 rounded-[10px] bg-[var(--bg-card)] shadow-2xs"
                      />
                    )}
                    {seg.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="overflow-y-auto no-scrollbar px-4 pb-7 space-y-3.5 safe-bottom">
          {isVideoReply && context.replyingTo && (
            <div className="ios-card rounded-[18px] p-3 flex items-start gap-2.5">
              <CornerDownRight className="w-4 h-4 text-[var(--warm-accent)] mt-0.5 shrink-0" />
              <div className="min-w-0">
                <p className="text-[12px] font-semibold text-[var(--label-primary)]">
                  Video reply to {context.replyingTo.authorName}
                </p>
                <p className="text-[12px] text-[var(--label-secondary)] truncate mt-0.5">
                  &ldquo;{context.replyingTo.snippet}&rdquo;
                </p>
              </div>
            </div>
          )}

          {/* TAB 1: TALK */}
          {mode === 'discussion' && (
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
          )}

          {(mode === 'photo' || isVideoMode) && (
            <div className="rounded-[18px] p-3 flex items-start gap-2.5 border bg-[var(--sage-tint)] border-[var(--sage-accent)]/25">
              <ShieldCheck className="w-4 h-4 text-[var(--sage-accent)] mt-0.5 shrink-0" />
              <p className="text-[12.5px] leading-snug text-[var(--label-primary)]">
                Only live camera captures, phone camera, or Bits exported media allowed.
              </p>
            </div>
          )}

          {/* TAB 2: PHOTO — camera only, no open photo library */}
          {mode === 'photo' && (
            <>
              <input
                ref={photoCameraRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={(e) => void handleLiveCamera(e, 'photo')}
                className="hidden"
              />
              <input
                ref={photoImportRef}
                type="file"
                accept="image/*"
                onChange={(e) => void handleImport(e, 'photo')}
                className="hidden"
              />

              {inlineCamOpen ? (
                <InlineCameraViewfinder
                  mode="photo"
                  onCapture={handleInlineCapture}
                  onFallbackNativeCamera={() => {
                    setInlineCamOpen(false);
                    photoCameraRef.current?.click();
                  }}
                  onCancel={() => setInlineCamOpen(false)}
                />
              ) : photo ? (
                <div className="relative rounded-[22px] overflow-hidden aspect-[4/3] bg-[#141413] border border-[var(--separator)]">
                  <img src={photo.url} alt="Your photo" className="w-full h-full object-cover" />
                </div>
              ) : (
                <NothingCaptured icon={<Camera className="w-5 h-5" />} label="No photo yet" busy={preparing} />
              )}

              {/* Live camera inside the app, or the phone's own camera where that is unavailable */}
              <div className="grid grid-cols-2 gap-2">
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  onClick={() => {
                    if (canUseInlineCamera()) setInlineCamOpen(true);
                    else photoCameraRef.current?.click();
                  }}
                  className="h-11 rounded-[16px] bg-[var(--accent)] text-[var(--accent-fg)] text-[13px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                  {photo ? 'Retake Photo' : 'Take Photo'}
                </motion.button>

                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  onClick={() => photoImportRef.current?.click()}
                  className="h-11 rounded-[16px] bg-[var(--bg-card)] border border-[var(--separator)] text-[var(--label-primary)] text-[12.5px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer px-2"
                >
                  <ImageIcon className="w-4 h-4 text-[var(--sage-accent)] shrink-0" />
                  <span className="truncate">Choose Photo</span>
                </motion.button>
              </div>

              <div className="ios-card rounded-[18px] px-3.5 py-2.5 flex items-center gap-2">
                <Camera className="w-4 h-4 text-[var(--label-tertiary)] shrink-0" />
                <input
                  type="text"
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                  placeholder="Add a short note (optional)..."
                  className="flex-1 bg-transparent text-[16px] text-[var(--label-primary)] placeholder:text-[var(--label-tertiary)] outline-none"
                />
              </div>
            </>
          )}

          {/* TAB 3: VIDEO — camera or Bits export, then optionally the Video Studio */}
          {isVideoMode && (
            <>
              <input
                ref={videoCameraRef}
                type="file"
                accept="video/*"
                capture="environment"
                onChange={(e) => void handleLiveCamera(e, 'video')}
                className="hidden"
              />
              <input
                ref={videoImportRef}
                type="file"
                accept="video/*"
                onChange={(e) => void handleImport(e, 'video')}
                className="hidden"
              />

              {inlineCamOpen ? (
                <InlineCameraViewfinder
                  mode="video"
                  maxVideoSec={MAX_VIDEO_SEC}
                  onCapture={handleInlineCapture}
                  onFallbackNativeCamera={() => {
                    setInlineCamOpen(false);
                    videoCameraRef.current?.click();
                  }}
                  onCancel={() => setInlineCamOpen(false)}
                />
              ) : video ? (
                <div className="relative rounded-[22px] overflow-hidden aspect-[4/3] bg-[#141413] border border-[var(--separator)]">
                  <video
                    key={video.videoUrl}
                    src={video.videoUrl}
                    poster={video.posterUrl || undefined}
                    muted
                    loop
                    playsInline
                    autoPlay
                    className="w-full h-full object-cover"
                  />
                  {video.durationSec !== undefined && (
                    <div className="absolute bottom-2.5 left-2.5 px-2.5 py-1 rounded-full bg-black/62 backdrop-blur-md text-white text-[11.5px] font-semibold tabular-nums">
                      {formatAudioTime(video.durationSec)} / {formatAudioTime(MAX_VIDEO_SEC)}
                    </div>
                  )}
                </div>
              ) : (
                <NothingCaptured icon={<Video className="w-5 h-5" />} label="No video yet" busy={preparing} />
              )}

              {/* Live camera inside the app, or the phone's own camera where that is unavailable */}
              <div className="grid grid-cols-2 gap-2">
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  onClick={() => {
                    if (canUseInlineCamera()) setInlineCamOpen(true);
                    else videoCameraRef.current?.click();
                  }}
                  className="h-11 rounded-[16px] bg-[var(--accent)] text-[var(--accent-fg)] text-[13px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Video className="w-4 h-4" />
                  {video ? 'Retake Video' : 'Take Video'}
                </motion.button>

                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  onClick={() => videoImportRef.current?.click()}
                  className="h-11 rounded-[16px] bg-[var(--bg-card)] border border-[var(--separator)] text-[var(--label-primary)] text-[12.5px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer px-2"
                >
                  <ImageIcon className="w-4 h-4 text-[var(--sage-accent)] shrink-0" />
                  <span className="truncate">Choose Video</span>
                </motion.button>
              </div>

              <div className="ios-card rounded-[18px] px-3.5 py-2.5">
                <input
                  type="text"
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                  placeholder="Add a caption (optional)..."
                  className="w-full bg-transparent text-[16px] text-[var(--label-primary)] placeholder:text-[var(--label-tertiary)] outline-none"
                />
              </div>

              {/* Optional Step 2: Next → Full-Page Video Studio */}
              <motion.button
                type="button"
                disabled={!video || posting}
                whileTap={video ? { scale: 0.97 } : undefined}
                onClick={handleEnterStudio}
                className={`w-full h-12 rounded-full text-[14.5px] font-semibold flex items-center justify-center gap-2 shadow-sm ${
                  video
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] cursor-pointer'
                    : 'bg-[var(--bg-tertiary)] text-[var(--label-tertiary)]'
                }`}
              >
                <span>Next · Open Video Studio</span>
                <ArrowRight className="w-4 h-4" />
              </motion.button>
            </>
          )}
        </div>
      </motion.div>

      <AnimatePresence>
        {authModal && <AuthenticityModal state={authModal} onDismiss={() => setAuthModal(null)} />}
      </AnimatePresence>
    </motion.div>
  );
};
