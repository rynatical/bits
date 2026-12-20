import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ChevronLeft,
  Download,
  Layers,
  Pause,
  Play,
  RotateCcw,
  Sliders,
  SunMedium,
  Trash2,
  Type,
  Upload,
} from 'lucide-react';
import {
  downscaleImageTo720p,
  readCapturedVideo,
  verifyMediaAuthenticity,
  videoLimitReason,
} from '../utils/mediaAuth';
import { useBackLayer } from '../utils/backStack';
import { playSoftTap } from '../utils/sound';
import { SendState } from '../utils/useSend';
import { formatAudioTime } from './AudioBubble';
import { useAskBeforeLeaving } from './DiscardDialog';
import { SendCard } from './SendStatus';

export interface StudioEdits {
  caption: string;
  brightness: number;
  contrast: number;
  overlayText?: string;
  overlayTextY: number;
  secondLayer?: { url: string; kind: 'photo' | 'video' };
}

interface VideoStudioPageProps {
  videoUrl: string;
  posterUrl?: string;
  durationSec?: number;
  initialCaption?: string;
  /** How far sending is, or why it failed. */
  sendStatus?: SendState;
  onBack: () => void;
  /** Resolves to whether the post went out; the studio stays open if it did not. */
  onPublish: (edits: StudioEdits) => Promise<boolean>;
  onShowToast: (msg: string) => void;
}

const FILE_EXTENSION: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
};

/**
 * Full-page Video Studio. Every control here is something the published bit really carries:
 * a second photo or clip on top, brightness and contrast, and one line of text.
 */
export const VideoStudioPage: React.FC<VideoStudioPageProps> = ({
  videoUrl,
  posterUrl,
  durationSec,
  initialCaption = '',
  sendStatus,
  onBack,
  onPublish,
  onShowToast,
}) => {
  const [toolTab, setToolTab] = useState<'layers' | 'light' | 'text'>('layers');
  const [playing, setPlaying] = useState(false);
  const [positionSec, setPositionSec] = useState(0);
  const [clipSec, setClipSec] = useState(durationSec ?? 0);
  const [caption, setCaption] = useState(initialCaption);
  const [brightness, setBrightness] = useState(0);
  const [contrast, setContrast] = useState(0);
  const [overlayText, setOverlayText] = useState('');
  const [overlayTextY, setOverlayTextY] = useState(50);
  const [secondLayer, setSecondLayer] = useState<StudioEdits['secondLayer']>(undefined);
  const [publishing, setPublishing] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const mainVideoRef = useRef<HTMLVideoElement>(null);
  const layerVideoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    for (const v of [mainVideoRef.current, layerVideoRef.current]) {
      if (!v) continue;
      if (playing) v.play().catch(() => {});
      else v.pause();
    }
  }, [playing, secondLayer]);

  const handleAddLayer = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    const check = await verifyMediaAuthenticity(file);
    if (!check.ok) {
      onShowToast(check.reason ?? "This file can't be shared.");
    } else if (file.type.startsWith('video/')) {
      const { durationSec: layerSec } = await readCapturedVideo(file);
      const reason = videoLimitReason(file, layerSec);
      if (reason) onShowToast(reason);
      else setSecondLayer({ url: URL.createObjectURL(file), kind: 'video' });
    } else {
      setSecondLayer({ url: await downscaleImageTo720p(file), kind: 'photo' });
    }
    input.value = '';
  };

  const handleSaveClip = async () => {
    playSoftTap();
    try {
      const blob = await (await fetch(videoUrl)).blob();
      const a = document.createElement('a');
      a.href = videoUrl;
      a.download = `bits-${Date.now()}.${FILE_EXTENSION[blob.type.split(';')[0]] ?? 'mp4'}`;
      a.click();
      onShowToast('Saving your clip, without the edits');
    } catch {
      onShowToast('Could not save the clip');
    }
  };

  const handlePublishClick = async () => {
    if (publishing) return;
    playSoftTap();
    setPublishing(true);
    await onPublish({
      caption: caption.trim(),
      brightness,
      contrast,
      overlayText: overlayText.trim() || undefined,
      overlayTextY,
      secondLayer,
    });
    setPublishing(false);
  };

  const { leave, question } = useAskBeforeLeaving(true, "Your video isn't posted yet, and it won't be kept.");
  const goBack = () => {
    if (!publishing) leave(onBack);
  };
  useBackLayer(goBack);

  const filterCss = `brightness(${1 + brightness / 100}) contrast(${1 + contrast / 100})`;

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
        onChange={(e) => void handleAddLayer(e)}
        className="hidden"
      />
      {question}

      {/* Top Studio Bar: Back | Save Clip | Publish */}
      <header className="shrink-0 px-3 pt-2.5 pb-2 flex items-center justify-between gap-1.5 safe-top border-b border-white/10">
        <motion.button
          type="button"
          whileTap={{ scale: 0.92 }}
          disabled={publishing}
          onClick={() => {
            playSoftTap();
            goBack();
          }}
          className="h-8 px-2.5 rounded-full bg-white/10 text-white text-[13px] font-semibold flex items-center gap-0.5 cursor-pointer shrink-0"
        >
          <ChevronLeft className="w-4 h-4 -ml-0.5" />
          <span>Back</span>
        </motion.button>

        <div className="flex items-center gap-1.5 shrink-0">
          <motion.button
            type="button"
            whileTap={{ scale: 0.92 }}
            onClick={() => void handleSaveClip()}
            className="h-8 px-2.5 rounded-full bg-white/12 text-white text-[12px] font-semibold flex items-center gap-1 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Save Clip</span>
          </motion.button>

          <motion.button
            type="button"
            whileTap={{ scale: 0.92 }}
            disabled={publishing}
            onClick={() => void handlePublishClick()}
            className="h-8 px-3.5 rounded-full bg-white text-[#141413] text-[12.5px] font-bold cursor-pointer"
          >
            {publishing ? 'Publishing…' : 'Publish'}
          </motion.button>
        </div>
      </header>

      <div className="mx-3 mt-2.5 empty:hidden">
        <SendCard status={sendStatus} onRetry={() => void handlePublishClick()} />
      </div>

      {/* Full-Page Live Video Preview */}
      <div className="relative flex-1 min-h-[210px] mx-3 mt-2.5 rounded-[22px] overflow-hidden bg-black border border-white/10">
        <video
          ref={mainVideoRef}
          src={videoUrl}
          poster={posterUrl || undefined}
          muted
          loop
          playsInline
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) setClipSec(d);
          }}
          onTimeUpdate={(e) => setPositionSec(e.currentTarget.currentTime)}
          style={{ filter: filterCss }}
          className="w-full h-full object-cover"
        />

        {/* Second layer (picture in picture) */}
        <AnimatePresence>
          {secondLayer && (
            <motion.div
              initial={{ opacity: 0, scale: 0.88 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.88 }}
              className="absolute top-3 right-3 w-22 h-28 rounded-[14px] overflow-hidden border-2 border-white/85 shadow-lg bg-black"
            >
              {secondLayer.kind === 'video' ? (
                <video
                  ref={layerVideoRef}
                  src={secondLayer.url}
                  muted
                  loop
                  playsInline
                  style={{ filter: filterCss }}
                  className="w-full h-full object-cover"
                />
              ) : (
                <img
                  src={secondLayer.url}
                  alt="Second layer"
                  style={{ filter: filterCss }}
                  className="w-full h-full object-cover"
                />
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {overlayText.trim() && (
          <div
            className="pointer-events-none absolute inset-x-4 flex justify-center"
            style={{ top: `${overlayTextY}%`, transform: 'translateY(-50%)' }}
          >
            <span className="px-3 py-1 rounded-[12px] bg-black/58 backdrop-blur-md text-white font-display text-[16px] font-semibold text-center">
              {overlayText.trim()}
            </span>
          </div>
        )}

        {/* Preview transport */}
        <div className="absolute bottom-2.5 inset-x-3 flex items-center justify-between gap-2">
          <motion.button
            type="button"
            whileTap={{ scale: 0.9 }}
            onClick={() => {
              playSoftTap();
              setPlaying((p) => !p);
            }}
            aria-label={playing ? 'Pause preview' : 'Play preview'}
            className="h-8 px-3 rounded-full bg-black/65 backdrop-blur-md text-white text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            {playing ? <Pause className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current" />}
            <span className="tabular-nums">
              {formatAudioTime(Math.floor(positionSec))} / {formatAudioTime(clipSec)}
            </span>
          </motion.button>

          <input
            type="text"
            value={caption}
            readOnly={publishing}
            onChange={(e) => setCaption(e.target.value)}
            placeholder="Caption (optional)..."
            className="flex-1 max-w-[190px] h-8 px-3 rounded-full bg-black/55 backdrop-blur-md text-[16px] leading-none text-white placeholder:text-white/55 outline-none"
          />
        </div>
      </div>

      {/* Bottom Studio Deck: Tool Tabs + Active Panel */}
      <div className="shrink-0 px-3 pt-2.5 pb-4 safe-bottom space-y-2.5 max-h-[54%] flex flex-col">
        <div className="grid grid-cols-3 p-1 rounded-[13px] bg-white/10 shrink-0">
          {(
            [
              { id: 'layers', label: 'Layers', icon: Layers },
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

        {/* PANEL 1: CLIP + ONE LAYER ON TOP */}
        {toolTab === 'layers' && (
          <div className="rounded-[20px] bg-white/[0.07] border border-white/10 p-4 space-y-3">
            <div className="flex items-center gap-2">
              <span className="w-8 text-[11px] text-white/60 tabular-nums">
                {formatAudioTime(Math.floor(positionSec))}
              </span>
              <input
                type="range"
                min={0}
                max={Math.max(0.1, clipSec)}
                step={0.1}
                value={Math.min(positionSec, clipSec)}
                aria-label="Position in the clip"
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setPositionSec(next);
                  if (mainVideoRef.current) mainVideoRef.current.currentTime = next;
                }}
                className="flex-1 accent-[var(--warm-accent-dark)] h-1.5 cursor-pointer"
              />
              <span className="w-8 text-right text-[11px] text-white/60 tabular-nums">{formatAudioTime(clipSec)}</span>
            </div>

            <div className="flex items-center gap-2">
              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={() => fileInputRef.current?.click()}
                className="flex-1 h-10 rounded-full bg-white/14 text-white text-[12.5px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{secondLayer ? 'Replace the layer on top' : 'Add a photo or clip on top'}</span>
              </motion.button>
              {secondLayer && (
                <button
                  type="button"
                  onClick={() => {
                    playSoftTap();
                    setSecondLayer(undefined);
                  }}
                  aria-label="Remove the layer on top"
                  className="w-10 h-10 rounded-full bg-red-500/25 text-red-300 flex items-center justify-center cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* PANEL 2: BRIGHTNESS & CONTRAST */}
        {toolTab === 'light' && (
          <div className="rounded-[20px] bg-white/[0.07] border border-white/10 p-4 space-y-4">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-white">
                <Sliders className="w-3.5 h-3.5 text-[var(--warm-accent-dark)]" />
                Brightness &amp; Contrast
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

            {(
              [
                { label: 'Brightness', value: brightness, set: setBrightness },
                { label: 'Contrast', value: contrast, set: setContrast },
              ] as const
            ).map(({ label, value, set }) => (
              <div key={label} className="space-y-1.5">
                <div className="flex justify-between text-[13px]">
                  <span>{label}</span>
                  <span className="font-mono text-white/65 tabular-nums">{value > 0 ? `+${value}` : value}</span>
                </div>
                <input
                  type="range"
                  min={-40}
                  max={40}
                  step={1}
                  value={value}
                  aria-label={label}
                  onChange={(e) => set(Number(e.target.value))}
                  className="w-full accent-white h-2 cursor-pointer"
                />
              </div>
            ))}

            <p className="text-[11px] text-white/45 pt-1 border-t border-white/10">
              Nothing is uploaded until you publish.
            </p>
          </div>
        )}

        {/* PANEL 3: TEXT */}
        {toolTab === 'text' && (
          <div className="rounded-[20px] bg-white/[0.07] border border-white/10 p-4 space-y-3">
            <input
              type="text"
              value={overlayText}
              aria-label="Text over your video"
              onChange={(e) => setOverlayText(e.target.value)}
              placeholder="Type text to appear over your video..."
              maxLength={60}
              className="w-full rounded-[14px] bg-white/10 px-3.5 py-2.5 text-[16px] text-white placeholder:text-white/40 outline-none"
            />

            <div className="space-y-1.5">
              <div className="flex justify-between text-[12.5px]">
                <span>Vertical position</span>
                <span className="text-white/60">
                  {overlayTextY < 36 ? 'Top' : overlayTextY > 64 ? 'Bottom' : 'Center'}
                </span>
              </div>
              <input
                type="range"
                min={18}
                max={82}
                step={1}
                value={overlayTextY}
                aria-label="Vertical position"
                onChange={(e) => setOverlayTextY(Number(e.target.value))}
                className="w-full accent-white h-2 cursor-pointer"
              />
            </div>
          </div>
        )}
      </div>
    </motion.div>
  );
};
