import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Camera, RefreshCw, Square, Video, X } from 'lucide-react';
import { embedBitsSignatureInJpegDataUrl, stampBitsSignatureOnVideoBlob } from '../utils/mediaAuth';
import { playSoftTap, playVoiceNoteCue } from '../utils/sound';

export interface InlineCameraCaptureResult {
  kind: 'photo' | 'video';
  mediaUrl: string; // Signed 720p JPEG dataUrl (photo OR video poster!)
  videoUrl?: string; // blob: URL for recorded video
  proxyDataUrl?: string;
  durationSec?: number;
  sizeBytes: number;
}

interface InlineCameraViewfinderProps {
  mode: 'photo' | 'video';
  maxVideoSec?: number;
  onCapture: (result: InlineCameraCaptureResult) => void;
  onFallbackNativeCamera: () => void;
  onCancel?: () => void;
}

export function canUseInlineCamera(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia)
  );
}

/**
 * Real Inline Camera Viewfinder (iOS Safari / iOS Standalone PWA + Android Chrome over HTTPS):
 * - Streams live camera directly inside Bits (`getUserMedia` + `<video playsInline muted autoPlay>`)
 * - Front / Back lens toggle
 * - Snaps real 720p signed JPEG + 32px blur proxy on-device (Photo mode)
 * - Records real 720p MP4/WebM via `MediaRecorder` + extracts signed poster frame (Video mode, 30s cap)
 * - Automatically falls back cleanly to native `<input capture>` when on plain HTTP LAN or permission denied.
 */
export const InlineCameraViewfinder: React.FC<InlineCameraViewfinderProps> = ({
  mode,
  maxVideoSec = 30,
  onCapture,
  onFallbackNativeCamera,
  onCancel,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const posterDuringRecRef = useRef<string | undefined>(undefined);
  const recStartRef = useRef<number>(0);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [ready, setReady] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const stopStream = useCallback(() => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    recorderRef.current = null;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    const vid = videoRef.current;
    if (vid) {
      vid.pause();
      vid.srcObject = null;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setReady(false);
    setErrorMsg(null);

    if (!canUseInlineCamera()) {
      setErrorMsg('Inline camera requires HTTPS (using native camera on local HTTP)');
      return;
    }

    navigator.mediaDevices
      .getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 960 },
          height: { ideal: 1280 },
        },
        audio: mode === 'video',
      })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        const vid = videoRef.current;
        if (vid) {
          vid.srcObject = stream;
          vid.play().catch(() => {});
        }
        setReady(true);
      })
      .catch(() => {
        if (!cancelled) {
          setErrorMsg('Camera access unavailable in browser — tap below to use native camera.');
        }
      });

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [facingMode, mode, stopStream]);

  const snapCanvasFrame = useCallback((): { signed720: string; proxy: string; sizeBytes: number } | null => {
    const vid = videoRef.current;
    if (!vid || !vid.videoWidth || !vid.videoHeight) return null;

    const targetW = Math.min(720, vid.videoWidth);
    const targetH = Math.max(1, Math.round((vid.videoHeight / vid.videoWidth) * targetW));
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    if (facingMode === 'user') {
      ctx.translate(targetW, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(vid, 0, 0, targetW, targetH);
    const rawJpeg = canvas.toDataURL('image/jpeg', 0.77);
    const signed720 = embedBitsSignatureInJpegDataUrl(rawJpeg, `source=bits_inline|res=${targetW}x${targetH}`);

    // Tiny ~1.2 KB blurred proxy
    const pCanvas = document.createElement('canvas');
    pCanvas.width = 32;
    pCanvas.height = Math.max(24, Math.round((targetH / targetW) * 32));
    const pCtx = pCanvas.getContext('2d');
    pCtx?.drawImage(canvas, 0, 0, pCanvas.width, pCanvas.height);
    const proxy = pCanvas.toDataURL('image/jpeg', 0.45);

    const b64Len = signed720.split(',')[1]?.length ?? 0;
    return { signed720, proxy, sizeBytes: Math.round((b64Len * 3) / 4) };
  }, [facingMode]);

  const handleSnapPhoto = () => {
    playSoftTap();
    const frame = snapCanvasFrame();
    if (!frame) return;
    stopStream();
    onCapture({
      kind: 'photo',
      mediaUrl: frame.signed720,
      proxyDataUrl: frame.proxy,
      sizeBytes: frame.sizeBytes,
    });
  };

  const finishVideoRecording = useCallback(() => {
    const rec = recorderRef.current;
    if (!rec || rec.state === 'inactive') return;
    setRecording(false);
    playVoiceNoteCue(false);
    rec.stop();
  }, []);

  useEffect(() => {
    if (!recording) return;
    const id = window.setInterval(() => {
      setRecSec((s) => Math.min(maxVideoSec, s + 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [recording, maxVideoSec]);

  useEffect(() => {
    if (recording && recSec >= maxVideoSec) {
      finishVideoRecording();
    }
  }, [recording, recSec, maxVideoSec, finishVideoRecording]);

  const handleToggleRecordVideo = () => {
    if (recording) {
      finishVideoRecording();
      return;
    }
    const stream = streamRef.current;
    if (!stream || typeof MediaRecorder === 'undefined') {
      onFallbackNativeCamera();
      return;
    }

    const candidates = [
      'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
      'video/mp4',
      'video/webm;codecs=vp9,opus',
      'video/webm',
    ];
    const mimeType = candidates.find((c) => MediaRecorder.isTypeSupported(c)) ?? '';
    chunksRef.current = [];
    posterDuringRecRef.current = snapCanvasFrame()?.signed720;
    recStartRef.current = Date.now();

    try {
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 1_100_000 })
        : new MediaRecorder(stream);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        const elapsed = Math.max(1, Math.min(maxVideoSec, Math.round((Date.now() - recStartRef.current) / 1000)));
        const outMime = recorder.mimeType || mimeType || 'video/mp4';
        const rawBlob = new Blob(chunksRef.current, { type: outMime });
        const signedBlob = stampBitsSignatureOnVideoBlob(rawBlob);
        const videoUrl = URL.createObjectURL(signedBlob);
        stopStream();
        onCapture({
          kind: 'video',
          mediaUrl: posterDuringRecRef.current ?? '',
          videoUrl,
          durationSec: elapsed,
          sizeBytes: signedBlob.size,
        });
      };

      recorderRef.current = recorder;
      setRecSec(0);
      setRecording(true);
      playVoiceNoteCue(true);
      recorder.start(250);
    } catch {
      onFallbackNativeCamera();
    }
  };

  if (errorMsg) {
    return (
      <div className="relative rounded-[22px] overflow-hidden aspect-[4/3] bg-[#0e0e10] border border-white/12 p-5 flex flex-col items-center justify-center text-center gap-3">
        <p className="text-[12.5px] text-white/75 leading-snug max-w-[260px]">{errorMsg}</p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onFallbackNativeCamera}
            className="h-10 px-4 rounded-full bg-[var(--warm-accent-dark)] text-[var(--warm-accent-dark-fg)] text-[13px] font-bold flex items-center gap-1.5 cursor-pointer"
          >
            {mode === 'video' ? <Video className="w-4 h-4" /> : <Camera className="w-4 h-4" />}
            <span>Open iPhone Camera</span>
          </button>
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="h-10 px-3 rounded-full bg-white/12 text-white text-[12.5px] font-semibold cursor-pointer"
            >
              Cancel
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="relative rounded-[22px] overflow-hidden aspect-[4/3] bg-black border border-white/15">
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        className={`w-full h-full object-cover ${facingMode === 'user' ? 'scale-x-[-1]' : ''}`}
      />

      {/* Top Overlay Controls */}
      <div className="absolute top-2.5 inset-x-2.5 flex items-center justify-between">
        {recording ? (
          <span className="px-2.5 py-1 rounded-full bg-[var(--warm-accent-dark)] text-[var(--warm-accent-dark-fg)] text-[11px] font-bold tabular-nums flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-current animate-pulse" />
            0:{String(recSec).padStart(2, '0')} / 0:{String(maxVideoSec).padStart(2, '0')}
          </span>
        ) : (
          <span className="px-2.5 py-1 rounded-full bg-black/55 backdrop-blur-md text-white text-[11px] font-semibold">
            Live · 720p
          </span>
        )}

        <div className="flex items-center gap-1.5">
          {!recording && (
            <button
              type="button"
              onClick={() => {
                playSoftTap();
                setFacingMode((f) => (f === 'environment' ? 'user' : 'environment'));
              }}
              aria-label="Flip camera"
              className="w-8 h-8 rounded-full bg-black/55 backdrop-blur-md text-white flex items-center justify-center cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          )}
          {onCancel && !recording && (
            <button
              type="button"
              onClick={() => {
                stopStream();
                onCancel();
              }}
              aria-label="Close live camera"
              className="w-8 h-8 rounded-full bg-black/55 backdrop-blur-md text-white flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Bottom Shutter Button */}
      <div className="absolute bottom-3 inset-x-0 flex items-center justify-center">
        <motion.button
          type="button"
          disabled={!ready}
          whileTap={{ scale: 0.9 }}
          onClick={mode === 'photo' ? handleSnapPhoto : handleToggleRecordVideo}
          aria-label={mode === 'photo' ? 'Snap photo' : recording ? 'Stop recording' : 'Record video'}
          className="w-15 h-15 rounded-full border-[3px] border-white flex items-center justify-center bg-black/25 backdrop-blur-xs cursor-pointer"
        >
          {mode === 'photo' ? (
            <span className="w-12 h-12 rounded-full bg-white" />
          ) : recording ? (
            <span className="w-6 h-6 rounded-[6px] bg-[var(--warm-accent-dark)] flex items-center justify-center">
              <Square className="w-3 h-3 fill-current text-[var(--warm-accent-dark-fg)]" />
            </span>
          ) : (
            <span className="w-12 h-12 rounded-full bg-[var(--warm-accent-dark)]" />
          )}
        </motion.button>
      </div>
    </div>
  );
};
