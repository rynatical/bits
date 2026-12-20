import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Camera, Loader2, MicOff, RefreshCw, Square, Video, X } from 'lucide-react';
import { embedBitsSignatureInJpegDataUrl, stampBitsSignatureOnVideoBlob } from '../utils/mediaAuth';
import { usePageVisible } from '../utils/pageVisibility';
import { proxyPictureSize, savedPictureSize } from '../utils/pictureShape';
import { playSoftTap, playVoiceNoteCue } from '../utils/sound';

/** mediaUrl is a signed JPEG data URL: the photo itself, or the video's poster frame. */
export type InlineCameraCaptureResult =
  | { kind: 'photo'; mediaUrl: string; proxyDataUrl: string }
  | { kind: 'video'; mediaUrl: string; videoUrl: string; durationSec: number };

/** Why the camera is not there: the person said no, there is none (or it is busy), or this browser has no access. */
export type CameraProblem = 'refused' | 'missing' | 'unsupported';

const CAMERA_PROBLEM_TEXT: Record<CameraProblem, string> = {
  refused: "bits can't use the camera. Allow it in your browser settings, or use your phone's camera.",
  missing: 'bits found no camera it can use. Another app may be using it.',
  unsupported: "The camera can't open inside bits here. Use your phone's camera instead.",
};

interface InlineCameraViewfinderProps {
  mode: 'photo' | 'video';
  maxVideoSec?: number;
  onCapture: (result: InlineCameraCaptureResult) => void;
  onFallbackNativeCamera: () => void;
  /** Told once per failed start, so the parent can offer something else. Until it does, the reason shows here. */
  onUnavailable?: (problem: CameraProblem) => void;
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
 * Cameras are mounted sideways in a phone and the browser turns the picture to match how it is held.
 * So ask for the sensor's own shape: upright then gives 960x1280 and sideways 1280x960. Asking for
 * 960x1280 instead makes Chrome cut a portrait strip out of a phone held sideways.
 */
const CAMERA_SIZE = { width: { ideal: 1280 }, height: { ideal: 960 } };

/** AAC sound by name first: plain "video/mp4" gives Opus in Chrome, which not every iPhone plays. */
const RECORDING_FORMATS = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm',
];

/** Camera with microphone when recording; if the microphone is refused, the camera alone. */
async function openCamera(facingMode: 'environment' | 'user', withSound: boolean): Promise<MediaStream> {
  const video = { facingMode: { ideal: facingMode }, ...CAMERA_SIZE };
  if (withSound) {
    try {
      return await navigator.mediaDevices.getUserMedia({ video, audio: true });
    } catch {
      // refused or missing microphone; if it was the camera, the next call fails too
    }
  }
  return navigator.mediaDevices.getUserMedia({ video, audio: false });
}

/**
 * Real Inline Camera Viewfinder (iOS Safari / iOS Standalone PWA + Android Chrome over HTTPS):
 * - Streams live camera directly inside Bits (`getUserMedia` + `<video playsInline muted autoPlay>`)
 * - Front / Back lens toggle
 * - Snaps a signed JPEG + 32px blur proxy on-device (Photo mode)
 * - Records MP4/WebM with sound via `MediaRecorder` + a signed poster frame (Video mode, 30s cap)
 * - Automatically falls back cleanly to native `<input capture>` when on plain HTTP LAN or permission denied.
 */
export const InlineCameraViewfinder: React.FC<InlineCameraViewfinderProps> = ({
  mode,
  maxVideoSec = 30,
  onCapture,
  onFallbackNativeCamera,
  onUnavailable,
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
  const [problem, setProblem] = useState<CameraProblem | null>(null);
  const [noSound, setNoSound] = useState(false);

  const onUnavailableRef = useRef(onUnavailable);
  onUnavailableRef.current = onUnavailable;

  // The camera and microphone are only held while someone is looking, or until a recording is wrapped up
  const pageVisible = usePageVisible();
  const cameraWanted = pageVisible || recording;

  const stopStream = useCallback(() => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.onstop = null; // leaving mid-recording discards it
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
    if (!cameraWanted) return;
    let cancelled = false;
    setReady(false);
    setProblem(null);

    const report = (reason: CameraProblem) => {
      if (cancelled) return;
      stopStream();
      setReady(false);
      setProblem(reason);
      onUnavailableRef.current?.(reason);
    };

    if (!canUseInlineCamera()) {
      report('unsupported');
      return;
    }

    openCamera(facingMode, mode === 'video')
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        setNoSound(mode === 'video' && stream.getAudioTracks().length === 0);
        // Only fires when something else ends it: access taken away, or another app took the camera
        stream.getVideoTracks()[0]?.addEventListener('ended', () => {
          if (recorderRef.current?.state !== 'recording') report('missing');
        });
        const vid = videoRef.current;
        if (vid) {
          vid.srcObject = stream;
          vid.play().catch(() => {});
        }
      })
      .catch((err: unknown) => {
        const name = err instanceof DOMException ? err.name : '';
        report(name === 'NotAllowedError' || name === 'SecurityError' ? 'refused' : 'missing');
      });

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [facingMode, mode, stopStream, cameraWanted]);

  const snapCanvasFrame = useCallback(
    (mirrored: boolean): { photoUrl: string; proxyUrl: string } | null => {
      const vid = videoRef.current;
      if (!vid || !vid.videoWidth || !vid.videoHeight) return null;

      const size = savedPictureSize({ width: vid.videoWidth, height: vid.videoHeight });
      const canvas = document.createElement('canvas');
      canvas.width = size.width;
      canvas.height = size.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;

      if (mirrored) {
        ctx.translate(size.width, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(vid, 0, 0, size.width, size.height);
      const photoUrl = embedBitsSignatureInJpegDataUrl(
        canvas.toDataURL('image/jpeg', 0.77),
        `source=bits_inline|res=${size.width}x${size.height}`
      );

      // Tiny ~1.2 KB blurred proxy, same shape as the photo
      const proxySize = proxyPictureSize(size);
      const pCanvas = document.createElement('canvas');
      pCanvas.width = proxySize.width;
      pCanvas.height = proxySize.height;
      pCanvas.getContext('2d')?.drawImage(canvas, 0, 0, proxySize.width, proxySize.height);
      return { photoUrl, proxyUrl: pCanvas.toDataURL('image/jpeg', 0.45) };
    },
    []
  );

  const handleSnapPhoto = () => {
    playSoftTap();
    const frame = snapCanvasFrame(facingMode === 'user'); // a selfie looks like the preview did
    if (!frame) return;
    stopStream();
    onCapture({ kind: 'photo', mediaUrl: frame.photoUrl, proxyDataUrl: frame.proxyUrl });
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

  // Locking the phone or leaving the app ends the recording and keeps what there is
  useEffect(() => {
    if (!pageVisible) finishVideoRecording();
  }, [pageVisible, finishVideoRecording]);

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

    const mimeType = RECORDING_FORMATS.find((c) => MediaRecorder.isTypeSupported(c)) ?? '';
    chunksRef.current = [];
    posterDuringRecRef.current = snapCanvasFrame(false)?.photoUrl; // the recording is not mirrored
    recStartRef.current = Date.now();

    try {
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 1_100_000, audioBitsPerSecond: 96_000 })
        : new MediaRecorder(stream);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        const elapsed = Math.max(1, Math.min(maxVideoSec, Math.round((Date.now() - recStartRef.current) / 1000)));
        // The server takes the plain type only, without ";codecs=..."
        const outMime = (recorder.mimeType || mimeType || 'video/mp4').split(';')[0];
        const rawBlob = new Blob(chunksRef.current, { type: outMime });
        const signedBlob = stampBitsSignatureOnVideoBlob(rawBlob);
        const videoUrl = URL.createObjectURL(signedBlob);
        stopStream();
        onCapture({
          kind: 'video',
          mediaUrl: posterDuringRecRef.current ?? '',
          videoUrl,
          durationSec: elapsed,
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

  if (problem) {
    return (
      <div className="relative rounded-[22px] overflow-hidden aspect-[4/3] bg-[#0e0e10] border border-white/12 p-5 flex flex-col items-center justify-center text-center gap-3">
        <p className="text-[12.5px] text-white/75 leading-snug max-w-[260px]">{CAMERA_PROBLEM_TEXT[problem]}</p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onFallbackNativeCamera}
            className="h-10 px-4 rounded-full bg-[var(--warm-accent-dark)] text-[var(--warm-accent-dark-fg)] text-[13px] font-bold flex items-center gap-1.5 cursor-pointer"
          >
            {mode === 'video' ? <Video className="w-4 h-4" /> : <Camera className="w-4 h-4" />}
            <span>Open phone camera</span>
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
        onLoadedMetadata={() => setReady(true)}
        className={`w-full h-full object-cover ${facingMode === 'user' ? 'scale-x-[-1]' : ''}`}
      />

      {!ready && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span className="text-white/75 text-[12px] font-medium inline-flex items-center gap-1.5">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            Opening camera…
          </span>
        </div>
      )}

      {/* Top Overlay Controls */}
      <div className="absolute top-2.5 inset-x-2.5 flex items-center justify-between">
        {recording ? (
          <span className="px-2.5 py-1 rounded-full bg-[var(--warm-accent-dark)] text-[var(--warm-accent-dark-fg)] text-[11px] font-bold tabular-nums flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-current animate-pulse" />
            0:{String(recSec).padStart(2, '0')} / 0:{String(maxVideoSec).padStart(2, '0')}
          </span>
        ) : (
          <span className="px-2.5 py-1 rounded-full bg-black/55 backdrop-blur-md text-white text-[11px] font-semibold">
            Live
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

      {noSound && (
        <span className="absolute top-12 left-2.5 px-2.5 py-1 rounded-full bg-black/55 backdrop-blur-md text-white text-[11px] font-semibold flex items-center gap-1.5">
          <MicOff className="w-3 h-3" />
          Microphone is off. No sound in this video.
        </span>
      )}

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
