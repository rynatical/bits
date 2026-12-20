import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowRight,
  Camera,
  CheckCircle2,
  CornerDownRight,
  Cpu,
  MessageSquareText,
  Mic,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  Video,
} from 'lucide-react';
import { SAMPLE_CAPTURE_PHOTOS } from '../data/mockData';
import { AuthSource, ComposeContext, ComposeMode } from '../types';
import {
  downscaleImageTo720p,
  extractSignedVideoPosterDataUrl,
  formatBytes,
  verifyMediaAuthenticity,
} from '../utils/mediaAuth';
import { AudioBubble, formatAudioTime } from './AudioBubble';
import { AuthenticityModal, AuthenticityModalState } from './AuthenticityModal';
import {
  canUseInlineCamera,
  InlineCameraCaptureResult,
  InlineCameraViewfinder,
} from './InlineCameraViewfinder';
import { generateLowResProxyDataUrl } from '../utils/mediaCache';
import { playSoftTap, playVoiceNoteCue } from '../utils/sound';

interface ComposeSheetProps {
  context: ComposeContext;
  onClose: () => void;
  onPublishDiscussion: (
    text: string,
    voiceMemo?: { durationSec: number; bars: number[]; autoCaption?: string }
  ) => void;
  onPublishPhoto: (
    mediaUrl720p: string,
    caption: string,
    authSource: AuthSource,
    sizeKb?: number,
    proxyDataUrl?: string
  ) => void;
  onPublishVideoQuick: (
    mediaUrl: string,
    videoUrl720p: string | undefined,
    durationSec: number,
    caption: string,
    authSource: AuthSource,
    replyingTo?: ComposeContext['replyingTo']
  ) => void;
  onOpenVideoStudio: (init: {
    mediaUrl: string;
    videoUrl?: string;
    isVideoBlob: boolean;
    durationSec: number;
    caption: string;
    authSource: AuthSource;
    replyingTo?: ComposeContext['replyingTo'];
  }) => void;
}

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

  // Talk Voice Memo state (capped at 60 seconds / 1:00)
  const [recordingMemo, setRecordingMemo] = useState(false);
  const [memoSec, setMemoSec] = useState(0);
  const [voiceMemo, setVoiceMemo] = useState<{
    durationSec: number;
    bars: number[];
    autoCaption?: string;
  } | null>(null);

  // Authentic Capture state (NO open photo library allowed!)
  const [selectedPhotoUrl, setSelectedPhotoUrl] = useState<string>(SAMPLE_CAPTURE_PHOTOS[4].url);
  const [selectedProxyUrl, setSelectedProxyUrl] = useState<string | undefined>(undefined);
  const [photoSizeKb, setPhotoSizeKb] = useState<number>(113);
  const [authModal, setAuthModal] = useState<AuthenticityModalState | null>(null);

  const [selectedVideoPoster, setSelectedVideoPoster] = useState<string>(SAMPLE_CAPTURE_PHOTOS[5].url);
  const [selectedVideoSrc, setSelectedVideoSrc] = useState<string | undefined>(
    SAMPLE_CAPTURE_PHOTOS[5].videoUrl
  );
  const [selectedIsVideoBlob, setSelectedIsVideoBlob] = useState<boolean>(true);
  const [videoDurationSec, setVideoDurationSec] = useState<number>(10);
  const [inlineCamOpen, setInlineCamOpen] = useState<boolean>(false);

  // Verification status feedback
  const [authSource, setAuthSource] = useState<AuthSource>('bits-camera');
  const [verifyBanner, setVerifyBanner] = useState<{
    ok: boolean;
    title: string;
    detail: string;
  }>({
    ok: true,
    title: 'In-App Camera Ready · 720p Med-Light',
    detail: 'Only live camera captures, iPhone camera EXIF, or Bits exported drafts allowed.',
  });

  // Live camera inputs (capture="environment" opens native iPhone camera directly!)
  const photoCameraRef = useRef<HTMLInputElement>(null);
  const videoCameraRef = useRef<HTMLInputElement>(null);
  // Strictly verified metadata import (ONLY passes if EXIF = phone camera OR BITS_VERIFIED_V1 marker!)
  const verifiedPhotoImportRef = useRef<HTMLInputElement>(null);
  const verifiedVideoImportRef = useRef<HTMLInputElement>(null);

  const isVideoReply = mode === 'video-reply';
  const isVideoMode = mode === 'video' || isVideoReply;

  const finishMemo = (secs: number) => {
    setRecordingMemo(false);
    setMemoSec(0);
    playVoiceNoteCue(false);
    const dur = Math.min(60, Math.max(2, secs));
    setVoiceMemo({
      durationSec: dur,
      bars: Array.from({ length: 28 }, () => Math.floor(22 + Math.random() * 74)),
      autoCaption:
        "Quick voice update from my walk — thinking about catching up with everyone this weekend if you're around.",
    });
  };

  useEffect(() => {
    if (!recordingMemo) return;
    const id = window.setInterval(() => {
      setMemoSec((s) => Math.min(60, s + 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [recordingMemo]);

  useEffect(() => {
    if (recordingMemo && memoSec >= 60) {
      finishMemo(60);
    }
  }, [recordingMemo, memoSec]);

  const toggleMemoRecord = () => {
    if (recordingMemo) {
      finishMemo(memoSec || 3);
    } else {
      setVoiceMemo(null);
      setMemoSec(1);
      setRecordingMemo(true);
      playVoiceNoteCue(true);
    }
  };

  // Direct camera capture (auto-trusted as bits-camera + real on-device 720p medium-light compression!)
  const handleLiveCameraPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setAuthModal({ phase: 'checking' });
    const [compressed, proxy] = await Promise.all([
      downscaleImageTo720p(file),
      generateLowResProxyDataUrl(file),
    ]);
    setSelectedPhotoUrl(compressed.dataUrl);
    setSelectedProxyUrl(proxy);
    setPhotoSizeKb(Math.max(1, Math.round(compressed.compressedBytes / 1024)));
    setAuthSource('bits-camera');
    setVerifyBanner({
      ok: true,
      title: `Ready · 720p (${formatBytes(compressed.compressedBytes)})`,
      detail: `Compressed locally from ${compressed.originalWidth}×${compressed.originalHeight} (${formatBytes(compressed.originalBytes)})`,
    });
    window.setTimeout(() => setAuthModal(null), 450);
    e.target.value = '';
  };

  const handleLiveCameraVideo = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setAuthModal({ phase: 'checking' });
    const url = URL.createObjectURL(file);
    // Extract a signed 720p poster frame (never keep hardcoded demo /photos-720p/ path! Fixes H-P2-3)
    const poster = await extractSignedVideoPosterDataUrl(file);
    setSelectedVideoPoster(poster ?? '');
    setSelectedVideoSrc(url);
    setSelectedIsVideoBlob(true);
    setAuthSource('bits-camera');
    setVerifyBanner({
      ok: true,
      title: 'Camera clip ready · 720p',
      detail: `Downscaling ${formatBytes(file.size)} → 720p Med-Light locally on device`,
    });
    window.setTimeout(() => setAuthModal(null), 450);
    e.target.value = '';
  };

  // Silent background binary EXIF / QuickTime / BITS_VERIFIED_V1 verification with explainer + failure popup
  const handleVerifiedImport = async (
    e: React.ChangeEvent<HTMLInputElement>,
    kind: 'photo' | 'video'
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setAuthModal({ phase: 'checking' });
    const [check] = await Promise.all([
      verifyMediaAuthenticity(file),
      new Promise((r) => window.setTimeout(r, 420)),
    ]);
    if (!check.ok) {
      const reason = check.reason ?? 'Missing authentic camera metadata or bits capture signature.';
      setVerifyBanner({
        ok: false,
        title: 'Capture blocked',
        detail: reason,
      });
      setAuthModal({ phase: 'failed', reason });
      e.target.value = '';
      return;
    }

    const src = check.source ?? 'phone-camera';
    setAuthSource(src);

    if (kind === 'photo' && !file.type.startsWith('video/')) {
      const [compressed, proxy] = await Promise.all([
        downscaleImageTo720p(file),
        generateLowResProxyDataUrl(file),
      ]);
      setSelectedPhotoUrl(compressed.dataUrl);
      setSelectedProxyUrl(proxy);
      setPhotoSizeKb(Math.max(1, Math.round(compressed.compressedBytes / 1024)));
      setVerifyBanner({
        ok: true,
        title: `Ready · 720p (${formatBytes(compressed.compressedBytes)})`,
        detail: `Downscaled locally from ${compressed.originalWidth}×${compressed.originalHeight}`,
      });
    } else {
      const url = URL.createObjectURL(file);
      const poster = await extractSignedVideoPosterDataUrl(file);
      setSelectedVideoPoster(poster ?? '');
      setSelectedVideoSrc(url);
      setSelectedIsVideoBlob(true);
      setVerifyBanner({
        ok: true,
        title: 'Ready · Auto 720p Med-Light',
        detail: 'Processed locally on device',
      });
    }
    setAuthModal(null);
    e.target.value = '';
  };

  const handleInlineCapture = (res: InlineCameraCaptureResult) => {
    setInlineCamOpen(false);
    setAuthSource('bits-camera');
    if (res.kind === 'photo') {
      setSelectedPhotoUrl(res.mediaUrl);
      setSelectedProxyUrl(res.proxyDataUrl);
      setPhotoSizeKb(Math.max(1, Math.round(res.sizeBytes / 1024)));
      setVerifyBanner({
        ok: true,
        title: `Inline Capture Ready · 720p (${formatBytes(res.sizeBytes)})`,
        detail: 'Captured live inside bits & signed on-device',
      });
    } else {
      setSelectedVideoPoster(res.mediaUrl);
      setSelectedVideoSrc(res.videoUrl);
      setSelectedIsVideoBlob(true);
      setVideoDurationSec(res.durationSec ?? 10);
      setVerifyBanner({
        ok: true,
        title: `Inline Video Ready · 720p (${formatBytes(res.sizeBytes)})`,
        detail: 'Recorded live inside bits & signed on-device',
      });
    }
  };

  const canPost = (() => {
    if (mode === 'discussion') return text.trim().length > 0 || voiceMemo !== null;
    return verifyBanner.ok;
  })();

  const handlePost = () => {
    if (!canPost) return;
    playSoftTap();
    if (mode === 'discussion') {
      const trimmed = text.trim();
      const memoPayload = voiceMemo
        ? {
            durationSec: Math.min(60, voiceMemo.durationSec),
            bars: voiceMemo.bars,
            // Only attach on-device auto-caption when Talk is audio-only (no typed text)
            autoCaption: trimmed.length === 0 ? voiceMemo.autoCaption : undefined,
          }
        : undefined;
      onPublishDiscussion(trimmed, memoPayload);
    } else if (mode === 'photo') {
      onPublishPhoto(selectedPhotoUrl, caption.trim(), authSource, photoSizeKb, selectedProxyUrl);
    } else if (isVideoMode) {
      onPublishVideoQuick(
        selectedVideoPoster,
        selectedVideoSrc,
        Math.min(30, Math.max(2, videoDurationSec)),
        caption.trim(),
        authSource,
        context.replyingTo
      );
    }
    onClose();
  };

  const handleEnterStudio = () => {
    if (!verifyBanner.ok) return;
    playSoftTap();
    onOpenVideoStudio({
      mediaUrl: selectedVideoPoster,
      videoUrl: selectedVideoSrc,
      isVideoBlob: selectedIsVideoBlob,
      durationSec: Math.min(30, Math.max(3, videoDurationSec)),
      caption: caption.trim(),
      authSource,
      replyingTo: context.replyingTo,
    });
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="absolute inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-xs"
      onClick={onClose}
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
            onClick={onClose}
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
            onClick={handlePost}
            className={`px-3.5 py-1.5 rounded-full text-[14px] font-semibold transition-colors ${
              canPost
                ? 'bg-[var(--accent)] text-[var(--accent-fg)] cursor-pointer'
                : 'bg-[var(--bg-tertiary)] text-[var(--label-tertiary)]'
            }`}
          >
            Post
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
                      <AudioBubble durationSec={voiceMemo.durationSec} bars={voiceMemo.bars.slice(0, 16)} />
                      <button
                        type="button"
                        onClick={() => {
                          playSoftTap();
                          setVoiceMemo(null);
                        }}
                        aria-label="Remove voice memo"
                        className="w-8 h-8 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] flex items-center justify-center cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                    {text.trim().length === 0 && (
                      <p className="text-[11.5px] leading-snug text-[var(--label-secondary)] px-0.5">
                        Audio-only Talk · Will auto-caption on-device in smaller text below the
                        player.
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
                        recordingMemo
                          ? 'bg-[var(--warm-accent)] text-[var(--warm-accent-fg)]'
                          : 'bg-[var(--bg-secondary)] text-[var(--label-primary)]'
                      }`}
                    >
                      {recordingMemo ? (
                        <>
                          <Square className="w-3 h-3 fill-current" />
                          <span className="tabular-nums">
                            Recording · {formatAudioTime(memoSec)} / 1:00 (Tap to stop)
                          </span>
                        </>
                      ) : (
                        <>
                          <Mic className="w-4 h-4 text-[var(--warm-accent)]" />
                          <span>Record Voice Memo (1:00 max)</span>
                        </>
                      )}
                    </motion.button>
                    {recordingMemo && (
                      <div className="h-1 w-full rounded-full bg-[var(--bg-secondary)] overflow-hidden">
                        <div
                          className="h-full bg-[var(--warm-accent)] rounded-full transition-all duration-300"
                          style={{ width: `${Math.min(100, (memoSec / 60) * 100)}%` }}
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* AUTHENTICITY VERIFICATION BANNER (Shared for Photo & Video) */}
          {(mode === 'photo' || isVideoMode) && (
            <AnimatePresence mode="wait">
              <motion.div
                key={verifyBanner.title}
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                className={`rounded-[18px] p-3 flex items-start gap-2.5 border ${
                  verifyBanner.ok
                    ? 'bg-[var(--sage-tint)] border-[var(--sage-accent)]/25 text-[var(--label-primary)]'
                    : 'bg-[var(--warm-tint)] border-[var(--warm-accent)]/35 text-[var(--label-primary)]'
                }`}
              >
                {verifyBanner.ok ? (
                  <ShieldCheck className="w-4 h-4 text-[var(--sage-accent)] mt-0.5 shrink-0" />
                ) : (
                  <ShieldAlert className="w-4 h-4 text-[var(--warm-accent)] mt-0.5 shrink-0" />
                )}
                <div className="min-w-0">
                  <p className="text-[12.5px] font-semibold leading-snug">{verifyBanner.title}</p>
                  <p className="text-[11.5px] text-[var(--label-secondary)] leading-snug mt-0.5">
                    {verifyBanner.detail}
                  </p>
                </div>
              </motion.div>
            </AnimatePresence>
          )}

          {/* TAB 2: PHOTO — Authentic Camera Only (No Random Gallery Uploads!) */}
          {mode === 'photo' && (
            <>
              <input
                ref={photoCameraRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handleLiveCameraPhoto}
                className="hidden"
              />
              <input
                ref={verifiedPhotoImportRef}
                type="file"
                accept="image/*"
                onChange={(e) => handleVerifiedImport(e, 'photo')}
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
              ) : (
                <div className="relative rounded-[22px] overflow-hidden aspect-[4/3] bg-[#141413] border border-[var(--separator)]">
                  <img
                    src={selectedPhotoUrl}
                    alt="720p camera capture preview"
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-full bg-black/62 backdrop-blur-md text-white text-[11px] font-semibold inline-flex items-center gap-1.5">
                    <Cpu className="w-3 h-3 text-[#4ec28c]" />
                    <span>720p Med-Light · {photoSizeKb} KB</span>
                  </div>
                </div>
              )}

              {/* Camera Capture (Inline Live Viewfinder on HTTPS, Native Camera fallback on HTTP) */}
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
                  Take Photo
                </motion.button>

                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  onClick={() => verifiedPhotoImportRef.current?.click()}
                  className="h-11 rounded-[16px] bg-[var(--bg-card)] border border-[var(--separator)] text-[var(--label-primary)] text-[12.5px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer px-2"
                >
                  <ShieldCheck className="w-4 h-4 text-[var(--sage-accent)] shrink-0" />
                  <span className="truncate">Verify iPhone / Bits</span>
                </motion.button>
              </div>

              {/* Quick metadata verifier test buttons for easy demo */}
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={() => {
                    playSoftTap();
                    setSelectedPhotoUrl(SAMPLE_CAPTURE_PHOTOS[0].url);
                    setPhotoSizeKb(79);
                    setAuthSource('phone-camera');
                    setVerifyBanner({
                      ok: true,
                      title: 'iPhone Camera Verified · 720p (79 KB)',
                      detail: 'EXIF matched Apple iPhone Back Camera · Auto-downscaled locally',
                    });
                  }}
                  className="flex-1 py-1.5 px-2.5 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] font-semibold flex items-center justify-center gap-1 cursor-pointer"
                >
                  <CheckCircle2 className="w-3 h-3 text-[var(--sage-accent)]" />
                  Test Valid EXIF
                </button>
                <button
                  type="button"
                  onClick={() => {
                    playSoftTap();
                    const reason =
                      'No authentic phone camera EXIF or bits export signature was found. Screenshots and saved memes cannot be uploaded.';
                    setVerifyBanner({
                      ok: false,
                      title: 'Capture blocked',
                      detail: reason,
                    });
                    setAuthModal({ phase: 'failed', reason });
                  }}
                  className="flex-1 py-1.5 px-2.5 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] font-semibold flex items-center justify-center gap-1 cursor-pointer"
                >
                  <ShieldAlert className="w-3 h-3 text-[var(--warm-accent)]" />
                  Test Blocked Meme
                </button>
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

          {/* TAB 3: VIDEO — Step 1: Authentic Camera / Verified Bits Export → Optional Video Studio */}
          {isVideoMode && (
            <>
              <input
                ref={videoCameraRef}
                type="file"
                accept="video/*"
                capture="environment"
                onChange={handleLiveCameraVideo}
                className="hidden"
              />
              <input
                ref={verifiedVideoImportRef}
                type="file"
                accept="video/*,image/jpeg"
                onChange={(e) => handleVerifiedImport(e, 'video')}
                className="hidden"
              />

              {/* Official 720p Playable Video Preview OR Live Inline Video Recorder */}
              {inlineCamOpen ? (
                <InlineCameraViewfinder
                  mode="video"
                  maxVideoSec={30}
                  onCapture={handleInlineCapture}
                  onFallbackNativeCamera={() => {
                    setInlineCamOpen(false);
                    videoCameraRef.current?.click();
                  }}
                  onCancel={() => setInlineCamOpen(false)}
                />
              ) : (
                <div className="relative rounded-[22px] overflow-hidden aspect-[4/3] bg-[#141413] border border-[var(--separator)]">
                  {selectedVideoSrc ? (
                    <video
                      key={selectedVideoSrc}
                      src={selectedVideoSrc}
                      poster={selectedVideoPoster || undefined}
                      muted
                      loop
                      playsInline
                      autoPlay
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    selectedVideoPoster && (
                      <img
                        src={selectedVideoPoster}
                        alt="Video preview"
                        className="w-full h-full object-cover"
                      />
                    )
                  )}

                  <div className="absolute top-2.5 left-2.5 px-2.5 py-1 rounded-full bg-black/62 backdrop-blur-md text-white text-[11px] font-semibold inline-flex items-center gap-1.5">
                    <Cpu className="w-3 h-3 text-[#4ec28c]" />
                    <span>720p Med-Light · On-device</span>
                  </div>

                  <div className="absolute bottom-2.5 left-2.5 px-2.5 py-1 rounded-full bg-black/62 backdrop-blur-md text-white text-[11.5px] font-semibold tabular-nums">
                    0:{String(videoDurationSec).padStart(2, '0')} / 0:30
                  </div>
                </div>
              )}

              {/* Camera Capture (Inline on HTTPS, Native Camera on HTTP) + Metadata-Verified Import */}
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
                  Take Video
                </motion.button>

                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  onClick={() => verifiedVideoImportRef.current?.click()}
                  className="h-11 rounded-[16px] bg-[var(--bg-card)] border border-[var(--separator)] text-[var(--label-primary)] text-[12.5px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer px-2"
                >
                  <ShieldCheck className="w-4 h-4 text-[var(--sage-accent)] shrink-0" />
                  <span className="truncate">Verify iPhone / Bits</span>
                </motion.button>
              </div>

              {/* Switch between our 2 real 720p test clips or test blocked downloaded video */}
              <div className="flex items-center gap-1.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => {
                    playSoftTap();
                    setSelectedVideoPoster('/photos-720p/feed-vinyl.jpg');
                    setSelectedVideoSrc('/videos-720p/vinyl-720p.mp4');
                    setSelectedIsVideoBlob(true);
                    setVideoDurationSec(10);
                    setAuthSource('phone-camera');
                    setVerifyBanner({
                      ok: true,
                      title: 'iPhone Camera Video · 720p (475 KB)',
                      detail: 'QuickTime Apple metadata verified · 720×960 Med-Light',
                    });
                  }}
                  className="flex-1 py-1.5 px-2 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] font-semibold cursor-pointer"
                >
                  720p Vinyl (475 KB)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    playSoftTap();
                    setSelectedVideoPoster('/photos-720p/prompt-walk.jpg');
                    setSelectedVideoSrc('/videos-720p/walk-720p.mp4');
                    setSelectedIsVideoBlob(true);
                    setVideoDurationSec(10);
                    setAuthSource('bits-draft');
                    setVerifyBanner({
                      ok: true,
                      title: 'Bits Exported Draft · 720p (1.2 MB)',
                      detail: 'BITS_VERIFIED_V1 signature matched · 720×960 Med-Light',
                    });
                  }}
                  className="flex-1 py-1.5 px-2 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] font-semibold cursor-pointer"
                >
                  720p Walk (1.2 MB)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    playSoftTap();
                    const reason =
                      'No authentic phone camera QuickTime metadata or bits export signature was found. Downloaded videos cannot be posted.';
                    setVerifyBanner({
                      ok: false,
                      title: 'Capture blocked',
                      detail: reason,
                    });
                    setAuthModal({ phase: 'failed', reason });
                  }}
                  className="py-1.5 px-2.5 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] font-semibold cursor-pointer"
                >
                  Test Block
                </button>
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
                disabled={!verifyBanner.ok}
                whileTap={verifyBanner.ok ? { scale: 0.97 } : undefined}
                onClick={handleEnterStudio}
                className={`w-full h-12 rounded-full text-[14.5px] font-semibold flex items-center justify-center gap-2 shadow-sm ${
                  verifyBanner.ok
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
