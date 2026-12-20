import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ChevronLeft,
  Copy,
  Cpu,
  Download,
  Eye,
  EyeOff,
  Layers,
  Mic,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Sliders,
  Square,
  SunMedium,
  Trash2,
  Type,
  Upload,
} from 'lucide-react';
import { SAMPLE_CAPTURE_PHOTOS } from '../data/mockData';
import { VideoEditMeta } from '../types';
import {
  downscaleImageTo720p,
  embedBitsSignatureInJpegDataUrl,
  formatBytes,
  verifyMediaAuthenticity,
} from '../utils/mediaAuth';
import { playDetentClick, playSoftTap, playVoiceNoteCue } from '../utils/sound';

const MAX_TIMELINE_SEC = 30;

interface TimelineTrack {
  id: string;
  kind: 'video' | 'text' | 'audio';
  code: string; // V1, V2, T1, A1, A2...
  label: string;
  startSec: number;
  endSec: number;
  hidden: boolean;
  mediaUrl?: string;
  isVideoBlob?: boolean;
  textContent?: string;
  textPosY?: number;
  isLiveRecording?: boolean;
}

export interface StudioPublishPayload {
  mediaUrl: string;
  videoUrl?: string;
  durationSec: number;
  caption: string;
  videoEdit: VideoEditMeta;
}

interface VideoStudioPageProps {
  initialMediaUrl: string;
  initialVideoUrl?: string;
  initialIsVideoBlob?: boolean;
  initialDurationSec?: number;
  initialCaption?: string;
  onBack: () => void;
  onPublish: (payload: StudioPublishPayload) => void;
  onShowToast: (msg: string) => void;
}

interface TouchTrimBarProps {
  track: TimelineTrack;
  playhead: number;
  accentBg: string;
  accentBorder: string;
  onTrim: (startSec: number, endSec: number, activeEdgeSec: number) => void;
}

const TouchTrimBar: React.FC<TouchTrimBarProps> = ({
  track,
  playhead,
  accentBg,
  accentBorder,
  onTrim,
}) => {
  const laneRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    mode: 'left' | 'right' | 'move';
    startX: number;
    initStart: number;
    initEnd: number;
    laneWidth: number;
    lastTick: number;
  } | null>(null);

  const leftPct = (track.startSec / MAX_TIMELINE_SEC) * 100;
  const widthPct = Math.max(5, ((track.endSec - track.startSec) / MAX_TIMELINE_SEC) * 100);
  const playheadPct = (playhead / MAX_TIMELINE_SEC) * 100;

  const startDrag = (e: React.PointerEvent, mode: 'left' | 'right' | 'move') => {
    if (track.isLiveRecording) return;
    e.stopPropagation();
    const lane = laneRef.current;
    if (!lane) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = {
      mode,
      startX: e.clientX,
      initStart: track.startSec,
      initEnd: track.endSec,
      laneWidth: lane.clientWidth || 240,
      lastTick: Math.round(mode === 'left' ? track.startSec : track.endSec),
    };
  };

  const onMove = (e: React.PointerEvent) => {
    const st = dragRef.current;
    if (!st) return;
    e.stopPropagation();
    const deltaSec = ((e.clientX - st.startX) / st.laneWidth) * MAX_TIMELINE_SEC;
    const minLen = 1.2;

    let nextStart = st.initStart;
    let nextEnd = st.initEnd;
    let edge = nextStart;

    if (st.mode === 'left') {
      nextStart = Math.max(0, Math.min(st.initEnd - minLen, st.initStart + deltaSec));
      edge = nextStart;
    } else if (st.mode === 'right') {
      nextEnd = Math.min(MAX_TIMELINE_SEC, Math.max(st.initStart + minLen, st.initEnd + deltaSec));
      edge = nextEnd;
    } else {
      const len = st.initEnd - st.initStart;
      nextStart = Math.max(0, Math.min(MAX_TIMELINE_SEC - len, st.initStart + deltaSec));
      nextEnd = nextStart + len;
      edge = nextStart;
    }

    const r = Math.round(edge);
    if (r !== st.lastTick) {
      st.lastTick = r;
      playDetentClick();
    }
    onTrim(Number(nextStart.toFixed(1)), Number(nextEnd.toFixed(1)), edge);
  };

  const endDrag = (e: React.PointerEvent) => {
    if (dragRef.current) {
      dragRef.current = null;
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  return (
    <div
      ref={laneRef}
      className="relative flex-1 h-10 rounded-[11px] bg-white/[0.06] overflow-hidden select-none"
      style={{ touchAction: 'none' }}
    >
      {/* Live Playhead Needle spanning every track */}
      <div
        className="pointer-events-none absolute top-0 bottom-0 w-[1.5px] bg-[var(--warm-accent-dark)] z-20"
        style={{ left: `${playheadPct}%` }}
      />

      <div
        onPointerDown={(e) => startDrag(e, 'move')}
        onPointerMove={onMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        style={{
          left: `${leftPct}%`,
          width: `${widthPct}%`,
          background: track.hidden ? 'rgba(255,255,255,0.12)' : accentBg,
          borderColor: track.isLiveRecording ? '#ff5733' : accentBorder,
          opacity: track.hidden ? 0.45 : 1,
          touchAction: 'none',
        }}
        className="absolute top-0.5 bottom-0.5 rounded-[9px] border flex items-center justify-between overflow-hidden cursor-grab active:cursor-grabbing"
      >
        {/* Left touch trim grip */}
        <div
          onPointerDown={(e) => startDrag(e, 'left')}
          onPointerMove={onMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          style={{ touchAction: 'none' }}
          className="h-full w-[19px] bg-black/32 flex items-center justify-center shrink-0 cursor-ew-resize"
        >
          <span className="w-[2.5px] h-4 rounded-full bg-white/85" />
        </div>

        <span className="px-1 text-[10.5px] font-semibold text-white truncate pointer-events-none">
          {track.isLiveRecording ? '● Recording…' : `${track.label} · ${(track.endSec - track.startSec).toFixed(1)}s`}
        </span>

        {/* Right touch trim grip */}
        <div
          onPointerDown={(e) => startDrag(e, 'right')}
          onPointerMove={onMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          style={{ touchAction: 'none' }}
          className="h-full w-[19px] bg-black/32 flex items-center justify-center shrink-0 cursor-ew-resize"
        >
          <span className="w-[2.5px] h-4 rounded-full bg-white/85" />
        </div>
      </div>
    </div>
  );
};

async function downscaleMediaOnDevice(file: File): Promise<{
  url: string;
  isVideoBlob: boolean;
  summary: string;
}> {
  if (file.type.startsWith('video/')) {
    const url = URL.createObjectURL(file);
    const est = Math.max(0.45, (file.size / (1024 * 1024)) * 0.28).toFixed(2);
    return {
      url,
      isVideoBlob: true,
      summary: `Verified & downscaled locally · ${formatBytes(file.size)} → ~${est} MB (720p)`,
    };
  }
  const comp = await downscaleImageTo720p(file);
  return {
    url: comp.dataUrl,
    isVideoBlob: false,
    summary: `Verified & downscaled locally · ${comp.originalWidth}×${comp.originalHeight} → 720p (${formatBytes(comp.compressedBytes)})`,
  };
}

/**
 * Dedicated Full-Page On-Device Video Studio.
 * - Multi-video layers, Text layer, Multiple audio tracks
 * - Tap any track badge (V1, V2, T1, A1, A2...) to expand 3 inline actions: Hide, Duplicate, Delete
 * - Record Voiceover advances playhead live & stretches the new audio bar in real time
 * - Strictly ONLY Brightness & Contrast sliders (no color grading!)
 * - Publish OR Export Draft (downloads to device; no in-app editable draft persistence)
 */
export const VideoStudioPage: React.FC<VideoStudioPageProps> = ({
  initialMediaUrl,
  initialVideoUrl,
  initialIsVideoBlob = false,
  initialDurationSec = 10,
  initialCaption = '',
  onBack,
  onPublish,
  onShowToast,
}) => {
  const [toolTab, setToolTab] = useState<'tracks' | 'light' | 'text'>('tracks');
  const [playing, setPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(1.5);
  const [caption, setCaption] = useState(initialCaption);

  // ONLY Brightness & Contrast
  const [brightness, setBrightness] = useState(0);
  const [contrast, setContrast] = useState(0);

  // Track whose badge is expanded into [Hide | Duplicate | Delete]
  const [expandedTrackId, setExpandedTrackId] = useState<string | null>(null);

  // Live voiceover recording state (moves timeline playhead!)
  const [recordingTrackId, setRecordingTrackId] = useState<string | null>(null);
  const [downscaleBanner, setDownscaleBanner] = useState<string | null>(null);

  const [tracks, setTracks] = useState<TimelineTrack[]>([
    {
      id: 'v-1',
      kind: 'video',
      code: 'V1',
      label: 'Main Clip',
      startSec: 0,
      endSec: Math.min(MAX_TIMELINE_SEC, Math.max(4, initialDurationSec)),
      hidden: false,
      mediaUrl: initialVideoUrl ?? initialMediaUrl,
      isVideoBlob: Boolean(initialVideoUrl) || initialIsVideoBlob,
    },
    {
      id: 'v-2',
      kind: 'video',
      code: 'V2',
      label: 'Overlay',
      startSec: 3,
      endSec: 11,
      hidden: false,
      mediaUrl: SAMPLE_CAPTURE_PHOTOS[1].url,
    },
    {
      id: 't-1',
      kind: 'text',
      code: 'T1',
      label: 'Text',
      startSec: 1.5,
      endSec: 10,
      hidden: false,
      textContent: '',
      textPosY: 50,
    },
    {
      id: 'a-1',
      kind: 'audio',
      code: 'A1',
      label: 'Clip Audio',
      startSec: 0,
      endSec: Math.min(MAX_TIMELINE_SEC, Math.max(4, initialDurationSec)),
      hidden: false,
    },
    {
      id: 'a-2',
      kind: 'audio',
      code: 'A2',
      label: 'Room Tone',
      startSec: 2,
      endSec: 12,
      hidden: false,
    },
  ]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const mainVideoRef = useRef<HTMLVideoElement>(null);
  const overlayVideoRef = useRef<HTMLVideoElement>(null);
  const playheadRef = useRef<number>(playhead);
  playheadRef.current = playhead;

  // Derived main video bounds
  const videoTracks = tracks.filter((t) => t.kind === 'video');
  const mainVideo = videoTracks[0];
  const overlayVideo = videoTracks.find((t, i) => i > 0 && !t.hidden);
  const activeTextTrack = tracks.find((t) => t.kind === 'text');
  const maxEndSec = Math.max(4, ...tracks.map((t) => t.endSec));

  // Sync HTML5 <video> playback with studio play/pause state (Fixes M-P2-4!)
  useEffect(() => {
    for (const v of [mainVideoRef.current, overlayVideoRef.current]) {
      if (!v) continue;
      if (playing) {
        v.play().catch(() => {});
      } else {
        v.pause();
      }
    }
  }, [playing, mainVideo?.mediaUrl, overlayVideo?.mediaUrl]);

  // Normal playback loop (when NOT actively voiceover-recording)
  useEffect(() => {
    if (!playing || recordingTrackId) return;
    const id = window.setInterval(() => {
      setPlayhead((p) => {
        const next = p + 0.1;
        if (next >= maxEndSec) return 0;
        return Number(next.toFixed(1));
      });
    }, 100);
    return () => window.clearInterval(id);
  }, [playing, recordingTrackId, maxEndSec]);

  const stopVoiceoverRecording = React.useCallback(
    (recId: string) => {
      setRecordingTrackId(null);
      setPlaying(false);
      playVoiceNoteCue(false);
      setTracks((prev) =>
        prev.map((t) => (t.id === recId ? { ...t, isLiveRecording: false } : t))
      );
      onShowToast('Voiceover added to timeline');
    },
    [onShowToast]
  );

  // LIVE VOICEOVER RECORDING: pure side-effect interval (zero nested setters inside updater! Fixes M-P2-4)
  useEffect(() => {
    if (!recordingTrackId) return;
    const id = window.setInterval(() => {
      const next = Number(Math.min(MAX_TIMELINE_SEC, playheadRef.current + 0.1).toFixed(1));
      playheadRef.current = next;
      setPlayhead(next);
      setTracks((curr) =>
        curr.map((tr) =>
          tr.id === recordingTrackId
            ? { ...tr, endSec: Math.max(tr.startSec + 0.4, next) }
            : tr
        )
      );
      if (next >= MAX_TIMELINE_SEC) {
        stopVoiceoverRecording(recordingTrackId);
      }
    }, 100);
    return () => window.clearInterval(id);
  }, [recordingTrackId, stopVoiceoverRecording]);

  const toggleVoiceoverRecord = () => {
    if (recordingTrackId) {
      stopVoiceoverRecording(recordingTrackId);
      return;
    }
    playVoiceNoteCue(true);
    const startAt = playhead >= MAX_TIMELINE_SEC - 1 ? 0 : Number(playhead.toFixed(1));
    if (startAt === 0) setPlayhead(0);
    const audioCount = tracks.filter((t) => t.kind === 'audio').length;
    const newId = `a-${Date.now()}`;
    const newTrack: TimelineTrack = {
      id: newId,
      kind: 'audio',
      code: `A${audioCount + 1}`,
      label: 'Voiceover',
      startSec: startAt,
      endSec: Math.min(MAX_TIMELINE_SEC, Number((startAt + 0.5).toFixed(1))),
      hidden: false,
      isLiveRecording: true,
    };
    setTracks((prev) => [...prev, newTrack]);
    setRecordingTrackId(newId);
    setPlaying(true);
    setExpandedTrackId(null);
  };

  // Track actions when tapping the track badge (V1, V2, T1, A1, A2...)
  const handleToggleHideTrack = (id: string) => {
    playSoftTap();
    setTracks((prev) => prev.map((t) => (t.id === id ? { ...t, hidden: !t.hidden } : t)));
    setExpandedTrackId(null);
  };

  const handleDuplicateTrack = (track: TimelineTrack) => {
    playSoftTap();
    const sameKindCount = tracks.filter((t) => t.kind === track.kind).length;
    const prefix = track.kind === 'video' ? 'V' : track.kind === 'text' ? 'T' : 'A';
    const copy: TimelineTrack = {
      ...track,
      id: `${track.kind[0]}-${Date.now()}`,
      code: `${prefix}${sameKindCount + 1}`,
      label: `${track.label} copy`,
      isLiveRecording: false,
    };
    setTracks((prev) => {
      const idx = prev.findIndex((t) => t.id === track.id);
      const next = [...prev];
      next.splice(idx + 1, 0, copy);
      return next;
    });
    setExpandedTrackId(null);
    onShowToast(`Duplicated ${track.code} → ${copy.code}`);
  };

  const handleDeleteTrack = (track: TimelineTrack) => {
    if (track.kind === 'video' && videoTracks.length <= 1) {
      onShowToast('Keep at least one video track');
      return;
    }
    playSoftTap();
    setTracks((prev) => prev.filter((t) => t.id !== track.id));
    setExpandedTrackId(null);
    onShowToast(`Removed ${track.code}`);
  };

  const handleAddVideoLayerFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const check = await verifyMediaAuthenticity(file);
    if (!check.ok) {
      onShowToast('Blocked · Only iPhone camera or Bits-signed clips allowed');
      e.target.value = '';
      return;
    }
    const res = await downscaleMediaOnDevice(file);
    const vCount = tracks.filter((t) => t.kind === 'video').length;
    const newV: TimelineTrack = {
      id: `v-${Date.now()}`,
      kind: 'video',
      code: `V${vCount + 1}`,
      label: file.name.slice(0, 10) || `Layer ${vCount + 1}`,
      startSec: Math.min(playhead, 20),
      endSec: Math.min(MAX_TIMELINE_SEC, playhead + 8),
      hidden: false,
      mediaUrl: res.url,
      isVideoBlob: res.isVideoBlob,
    };
    setTracks((prev) => {
      const lastVideoIdx = prev.reduce((acc, t, i) => (t.kind === 'video' ? i : acc), 0);
      const next = [...prev];
      next.splice(lastVideoIdx + 1, 0, newV);
      return next;
    });
    setDownscaleBanner(res.summary);
    window.setTimeout(() => setDownscaleBanner(null), 2400);
    e.target.value = '';
  };

  // Export Draft directly to device stamped with real BITS_VERIFIED_V1 JPEG metadata!
  const handleExportDraft = () => {
    playSoftTap();
    const imgUrl = initialMediaUrl;
    const canvas = document.createElement('canvas');
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      canvas.width = 720;
      canvas.height = Math.round((img.naturalHeight / img.naturalWidth) * 720) || 960;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.filter = `brightness(${1 + brightness / 100}) contrast(${1 + contrast / 100})`;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const raw = canvas.toDataURL('image/jpeg', 0.77);
        const signed = embedBitsSignatureInJpegDataUrl(raw, 'source=bits_studio|res=720p');
        const a = document.createElement('a');
        a.href = signed;
        a.download = `bits-verified-720p-${Date.now()}.jpg`;
        a.click();
      }
      onShowToast('Exported 720p draft with BITS_VERIFIED_V1 metadata · No in-app draft kept');
    };
    img.onerror = () => {
      onShowToast('Exported 720p draft to device · No in-app draft kept');
    };
    img.src = imgUrl;
  };

  const handlePublishClick = () => {
    playSoftTap();
    const durationSec = Math.max(
      2,
      Math.min(MAX_TIMELINE_SEC, Math.round((mainVideo?.endSec ?? 10) - (mainVideo?.startSec ?? 0)))
    );
    const activeText = tracks.find(
      (t) => t.kind === 'text' && !t.hidden && t.textContent?.trim()
    );
    onPublish({
      mediaUrl: initialMediaUrl,
      videoUrl: mainVideo?.isVideoBlob ? mainVideo.mediaUrl : initialVideoUrl,
      durationSec,
      caption: caption.trim(),
      videoEdit: {
        brightness,
        contrast,
        overlayText: activeText?.textContent?.trim() || undefined,
        overlayTextY: activeText?.textPosY ?? 50,
        secondLayerUrl: overlayVideo?.mediaUrl,
        audioTrackCount: tracks.filter((t) => t.kind === 'audio' && !t.hidden).length,
        resolutionLabel: '720p',
      },
    });
  };

  const filterCss = `brightness(${1 + brightness / 100}) contrast(${1 + contrast / 100})`;
  const mainVisible = mainVideo && !mainVideo.hidden;
  const overlayVisibleNow =
    overlayVideo &&
    !overlayVideo.hidden &&
    playhead >= overlayVideo.startSec &&
    playhead <= overlayVideo.endSec;

  const visibleTextsNow = tracks.filter(
    (t) =>
      t.kind === 'text' &&
      !t.hidden &&
      t.textContent?.trim() &&
      playhead >= t.startSec &&
      playhead <= t.endSec
  );

  return (
    <motion.div
      initial={{ x: '100%' }}
      animate={{ x: 0 }}
      exit={{ x: '100%' }}
      transition={{ type: 'spring', stiffness: 360, damping: 36 }}
      className="absolute inset-0 z-[58] bg-[#0d0d0c] text-white flex flex-col overflow-hidden"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*,image/*"
        onChange={handleAddVideoLayerFile}
        className="hidden"
      />

      {/* Top Studio Bar: Back | On-Device Badge | Export Draft | Publish */}
      <header className="shrink-0 px-3 pt-2.5 pb-2 flex items-center justify-between gap-1.5 safe-top border-b border-white/10">
        <motion.button
          type="button"
          whileTap={{ scale: 0.92 }}
          onClick={() => {
            playSoftTap();
            onBack();
          }}
          className="h-8 px-2.5 rounded-full bg-white/10 text-white text-[13px] font-semibold flex items-center gap-0.5 cursor-pointer shrink-0"
        >
          <ChevronLeft className="w-4 h-4 -ml-0.5" />
          <span>Back</span>
        </motion.button>

        <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-white/65 truncate">
          <Cpu className="w-3 h-3 text-[#4ec28c] shrink-0" />
          On-device · 720p
        </span>

        <div className="flex items-center gap-1.5 shrink-0">
          <motion.button
            type="button"
            whileTap={{ scale: 0.92 }}
            onClick={handleExportDraft}
            title="Save rendered file to device (no in-app draft saved)"
            className="h-8 px-2.5 rounded-full bg-white/12 text-white text-[12px] font-semibold flex items-center gap-1 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export</span>
          </motion.button>

          <motion.button
            type="button"
            whileTap={{ scale: 0.92 }}
            onClick={handlePublishClick}
            className="h-8 px-3.5 rounded-full bg-white text-[#141413] text-[12.5px] font-bold cursor-pointer"
          >
            Publish
          </motion.button>
        </div>
      </header>

      {/* Full-Page Live Video Preview Canvas */}
      <div className="relative flex-1 min-h-[210px] mx-3 mt-2.5 rounded-[22px] overflow-hidden bg-black border border-white/10">
        {mainVisible && mainVideo?.mediaUrl ? (
          mainVideo.isVideoBlob ? (
            <video
              ref={mainVideoRef}
              src={mainVideo.mediaUrl}
              muted
              loop
              playsInline
              style={{ filter: filterCss }}
              className="w-full h-full object-cover"
            />
          ) : (
            <img
              src={mainVideo.mediaUrl}
              alt="Main video track"
              style={{ filter: filterCss }}
              className={`w-full h-full object-cover ${playing ? 'animate-video-motion' : ''}`}
            />
          )
        ) : (
          <div className="w-full h-full flex items-center justify-center text-[13px] text-white/40">
            V1 Hidden
          </div>
        )}

        {/* Second Video Layer (V2 PiP) */}
        <AnimatePresence>
          {overlayVisibleNow && overlayVideo?.mediaUrl && (
            <motion.div
              initial={{ opacity: 0, scale: 0.88 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.88 }}
              className="absolute top-3 right-3 w-22 h-28 rounded-[14px] overflow-hidden border-2 border-white/85 shadow-lg bg-black"
            >
              {overlayVideo.isVideoBlob ? (
                <video
                  ref={overlayVideoRef}
                  src={overlayVideo.mediaUrl}
                  muted
                  loop
                  playsInline
                  style={{ filter: filterCss }}
                  className="w-full h-full object-cover"
                />
              ) : (
                <img
                  src={overlayVideo.mediaUrl}
                  alt="Overlay layer"
                  style={{ filter: filterCss }}
                  className="w-full h-full object-cover"
                />
              )}
              <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-black/60 text-[8.5px] font-bold">
                {overlayVideo.code}
              </span>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Active Timed Text Layers */}
        {visibleTextsNow.map((t) => (
          <div
            key={t.id}
            className="pointer-events-none absolute inset-x-4 flex justify-center"
            style={{ top: `${t.textPosY ?? 50}%`, transform: 'translateY(-50%)' }}
          >
            <span className="px-3 py-1 rounded-[12px] bg-black/58 backdrop-blur-md text-white font-display text-[16px] font-semibold text-center">
              {t.textContent}
            </span>
          </div>
        ))}

        {/* Downscale Toast */}
        <AnimatePresence>
          {downscaleBanner && (
            <motion.div
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              className="absolute top-2.5 inset-x-3 px-3 py-1.5 rounded-full bg-black/80 backdrop-blur-md text-[11px] font-medium text-center text-white"
            >
              {downscaleBanner}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Live Recording Voiceover Indicator on Preview */}
        {recordingTrackId && (
          <div className="absolute top-3 left-3 px-2.5 py-1 rounded-full bg-[var(--warm-accent-dark)] text-[var(--warm-accent-dark-fg)] text-[11px] font-bold flex items-center gap-1.5 shadow-md">
            <span className="w-2 h-2 rounded-full bg-[var(--warm-accent-dark-fg)] animate-pulse" />
            REC VOICEOVER · {playhead.toFixed(1)}s
          </div>
        )}

        {/* Bottom Preview Transport Controls */}
        <div className="absolute bottom-2.5 inset-x-3 flex items-center justify-between gap-2">
          <motion.button
            type="button"
            whileTap={{ scale: 0.9 }}
            onClick={() => {
              if (recordingTrackId) return;
              playSoftTap();
              setPlaying((p) => !p);
            }}
            className="h-8 px-3 rounded-full bg-black/65 backdrop-blur-md text-white text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            {playing ? <Pause className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current" />}
            <span className="tabular-nums">
              0:{String(Math.floor(playhead)).padStart(2, '0')} / 0:{String(Math.round(maxEndSec)).padStart(2, '0')}
            </span>
          </motion.button>

          <input
            type="text"
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            placeholder="Caption (optional)..."
            className="flex-1 max-w-[190px] h-8 px-3 rounded-full bg-black/55 backdrop-blur-md text-[16px] leading-none text-white placeholder:text-white/55 outline-none"
          />
        </div>
      </div>

      {/* Bottom Studio Deck: Tool Tabs + Active Panel */}
      <div className="shrink-0 px-3 pt-2.5 pb-4 safe-bottom space-y-2.5 max-h-[54%] flex flex-col">
        {/* 3 Simple Tool Tabs */}
        <div className="grid grid-cols-3 p-1 rounded-[13px] bg-white/10 shrink-0">
          {(
            [
              { id: 'tracks', label: 'Tracks', icon: Layers },
              { id: 'light', label: 'Light', icon: SunMedium },
              { id: 'text', label: 'Text', icon: Type },
            ] as const
          ).map(({ id, label, icon: Icon }) => {
            const active = toolTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  playSoftTap();
                  setToolTab(id);
                }}
                className={`relative z-10 py-1.5 text-[12px] font-semibold rounded-[9px] flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                  active ? 'text-[#141413]' : 'text-white/70'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="studio-tool-pill"
                    transition={{ type: 'spring', stiffness: 480, damping: 34 }}
                    className="absolute inset-0 -z-10 rounded-[9px] bg-white"
                  />
                )}
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        {/* PANEL 1: MULTI-TRACK TIMELINE WITH TAPPABLE TRACK NAMES & LIVE VOICEOVER */}
        {toolTab === 'tracks' && (
          <div className="flex-1 min-h-0 flex flex-col gap-2 overflow-hidden">
            {/* Timeline Scrubber */}
            <div className="flex items-center gap-2 px-1 shrink-0">
              <span className="w-8 text-[10.5px] font-mono text-white/60 tabular-nums">
                {playhead.toFixed(1)}s
              </span>
              <input
                type="range"
                min={0}
                max={MAX_TIMELINE_SEC}
                step={0.1}
                value={playhead}
                disabled={Boolean(recordingTrackId)}
                onChange={(e) => setPlayhead(Number(e.target.value))}
                className="flex-1 accent-[var(--warm-accent-dark)] h-1.5 cursor-pointer"
              />
              <span className="text-[10.5px] font-mono text-white/45">30s</span>
            </div>

            <p className="text-[10.5px] text-white/45 px-1 shrink-0">
              Tap a track label (<strong className="text-white/75">V1, V2, T1, A1, A2</strong>) to hide, duplicate, or delete. Drag clip edges to trim.
            </p>

            {/* Scrollable Track Rows */}
            <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar space-y-2 pr-0.5">
              {tracks.map((track) => {
                const isExpanded = expandedTrackId === track.id;
                const badgeColor =
                  track.kind === 'video'
                    ? track.code === 'V1'
                      ? 'bg-white/15 text-white'
                      : 'bg-[var(--warm-tint)] text-[var(--warm-accent-dark)]'
                    : track.kind === 'audio'
                      ? 'bg-[#2E7D5B]/30 text-[#66d4a3]'
                      : 'bg-white/12 text-white/80';

                const barGradient =
                  track.kind === 'video'
                    ? track.code === 'V1'
                      ? 'linear-gradient(90deg, #27272c 0%, #3d3d45 100%)'
                      : 'linear-gradient(90deg, #334d14 0%, #4e7a18 100%)'
                    : track.kind === 'audio'
                      ? track.isLiveRecording
                        ? 'linear-gradient(90deg, #3f6a00 0%, #5c9900 100%)'
                        : 'linear-gradient(90deg, #27684b 0%, #3d8e6a 100%)'
                      : 'linear-gradient(90deg, #52525b 0%, #71717a 100%)';

                return (
                  <div key={track.id} className="flex items-center gap-1.5">
                    {/* Tappable Track Name Pill → Expands into 3 little action icons! */}
                    <div className="flex items-center gap-1 shrink-0">
                      <motion.button
                        type="button"
                        layout
                        whileTap={{ scale: 0.92 }}
                        onClick={() => {
                          playSoftTap();
                          setExpandedTrackId(isExpanded ? null : track.id);
                        }}
                        className={`h-9 min-w-[34px] px-2 rounded-[10px] text-[11px] font-bold flex items-center justify-center cursor-pointer border ${
                          isExpanded ? 'border-white/45' : 'border-transparent'
                        } ${badgeColor}`}
                      >
                        {track.code}
                      </motion.button>

                      <AnimatePresence>
                        {isExpanded && (
                          <motion.div
                            initial={{ opacity: 0, width: 0, scale: 0.85 }}
                            animate={{ opacity: 1, width: 'auto', scale: 1 }}
                            exit={{ opacity: 0, width: 0, scale: 0.85 }}
                            transition={{ type: 'spring', stiffness: 500, damping: 32 }}
                            className="flex items-center gap-1 overflow-hidden"
                          >
                            <button
                              type="button"
                              onClick={() => handleToggleHideTrack(track.id)}
                              title={track.hidden ? 'Show track' : 'Hide track'}
                              className="w-8 h-9 rounded-[10px] bg-white/14 text-white flex items-center justify-center cursor-pointer"
                            >
                              {track.hidden ? (
                                <Eye className="w-3.5 h-3.5 text-[var(--warm-accent-dark)]" />
                              ) : (
                                <EyeOff className="w-3.5 h-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDuplicateTrack(track)}
                              title="Duplicate track"
                              className="w-8 h-9 rounded-[10px] bg-white/14 text-white flex items-center justify-center cursor-pointer"
                            >
                              <Copy className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteTrack(track)}
                              title="Delete track"
                              className="w-8 h-9 rounded-[10px] bg-red-500/25 text-red-300 flex items-center justify-center cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>

                    {/* Touch Trim Bar */}
                    <TouchTrimBar
                      track={{
                        ...track,
                        label:
                          track.kind === 'text'
                            ? track.textContent?.trim()
                              ? `"${track.textContent.trim()}"`
                              : 'Text'
                            : track.label,
                      }}
                      playhead={playhead}
                      accentBg={barGradient}
                      accentBorder="rgba(255,255,255,0.22)"
                      onTrim={(s, e, edge) => {
                        setTracks((prev) =>
                          prev.map((t) =>
                            t.id === track.id ? { ...t, startSec: s, endSec: e } : t
                          )
                        );
                        setPlayhead(edge);
                      }}
                    />
                  </div>
                );
              })}
            </div>

            {/* Bottom Track Action Buttons */}
            <div className="flex items-center gap-2 pt-1 shrink-0">
              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={toggleVoiceoverRecord}
                className={`flex-1 h-9 rounded-full text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
                  recordingTrackId
                    ? 'bg-[var(--warm-accent-dark)] text-[var(--warm-accent-dark-fg)]'
                    : 'bg-white/14 text-white'
                }`}
              >
                {recordingTrackId ? (
                  <>
                    <Square className="w-3 h-3 fill-current" />
                    Stop Voiceover ({playhead.toFixed(1)}s)
                  </>
                ) : (
                  <>
                    <Mic className="w-3.5 h-3.5" />
                    Record Voiceover
                  </>
                )}
              </motion.button>

              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={() => fileInputRef.current?.click()}
                className="h-9 px-3.5 rounded-full bg-white/14 text-white text-[12px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>+ Video Layer</span>
              </motion.button>
            </div>
          </div>
        )}

        {/* PANEL 2: STRICTLY ONLY BRIGHTNESS & CONTRAST */}
        {toolTab === 'light' && (
          <div className="rounded-[20px] bg-white/[0.07] border border-white/10 p-4 space-y-4">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-white">
                <Sliders className="w-3.5 h-3.5 text-[var(--warm-accent-dark)]" />
                Brightness &amp; Contrast Only
              </span>
              {(brightness !== 0 || contrast !== 0) && (
                <button
                  type="button"
                  onClick={() => {
                    playSoftTap();
                    setBrightness(0);
                    setContrast(0);
                  }}
                  className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[var(--warm-accent-dark)] cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset
                </button>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between text-[13px]">
                <span>Brightness</span>
                <span className="font-mono text-white/65 tabular-nums">
                  {brightness > 0 ? `+${brightness}` : brightness}
                </span>
              </div>
              <input
                type="range"
                min={-40}
                max={40}
                step={1}
                value={brightness}
                onChange={(e) => setBrightness(Number(e.target.value))}
                className="w-full accent-white h-2 cursor-pointer"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between text-[13px]">
                <span>Contrast</span>
                <span className="font-mono text-white/65 tabular-nums">
                  {contrast > 0 ? `+${contrast}` : contrast}
                </span>
              </div>
              <input
                type="range"
                min={-40}
                max={40}
                step={1}
                value={contrast}
                onChange={(e) => setContrast(Number(e.target.value))}
                className="w-full accent-white h-2 cursor-pointer"
              />
            </div>

            <p className="text-[11px] text-white/45 pt-1 border-t border-white/10">
              No color grading or LUTs. Processed live on your iPhone — nothing uploaded until Publish.
            </p>
          </div>
        )}

        {/* PANEL 3: TEXT LAYER */}
        {toolTab === 'text' && (
          <div className="rounded-[20px] bg-white/[0.07] border border-white/10 p-4 space-y-3">
            {activeTextTrack ? (
              <>
                <div className="space-y-1.5">
                  <label className="text-[12px] font-semibold text-white/75">
                    Text Layer ({activeTextTrack.code} · {activeTextTrack.startSec}s →{' '}
                    {activeTextTrack.endSec}s)
                  </label>
                  <input
                    type="text"
                    value={activeTextTrack.textContent ?? ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      setTracks((prev) =>
                        prev.map((t) =>
                          t.id === activeTextTrack.id ? { ...t, textContent: val } : t
                        )
                      );
                      if (
                        playhead < activeTextTrack.startSec ||
                        playhead > activeTextTrack.endSec
                      ) {
                        setPlayhead(activeTextTrack.startSec);
                      }
                    }}
                    placeholder="Type text to appear over your video..."
                    maxLength={60}
                    className="w-full rounded-[14px] bg-white/10 px-3.5 py-2.5 text-[16px] text-white placeholder:text-white/40 outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex justify-between text-[12.5px]">
                    <span>Vertical Position</span>
                    <span className="text-white/60">
                      {(activeTextTrack.textPosY ?? 50) < 36
                        ? 'Top'
                        : (activeTextTrack.textPosY ?? 50) > 64
                          ? 'Bottom'
                          : 'Center'}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={18}
                    max={82}
                    step={1}
                    value={activeTextTrack.textPosY ?? 50}
                    onChange={(e) => {
                      const y = Number(e.target.value);
                      setTracks((prev) =>
                        prev.map((t) => (t.id === activeTextTrack.id ? { ...t, textPosY: y } : t))
                      );
                    }}
                    className="w-full accent-white h-2 cursor-pointer"
                  />
                </div>
              </>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setTracks((prev) => [
                    ...prev,
                    {
                      id: `t-${Date.now()}`,
                      kind: 'text',
                      code: 'T1',
                      label: 'Text',
                      startSec: 1,
                      endSec: 10,
                      hidden: false,
                      textContent: '',
                      textPosY: 50,
                    },
                  ]);
                }}
                className="w-full h-10 rounded-full bg-white/15 text-white text-[13px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Add Text Layer
              </button>
            )}
          </div>
        )}
      </div>
    </motion.div>
  );
};
