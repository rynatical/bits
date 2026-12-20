import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { motion } from 'framer-motion';
import { Camera, Image as ImageIcon, Loader2, MicOff, RefreshCw, Video } from 'lucide-react';
import { createCameraZoomController, CameraZoomController, formatZoomLabel, zoomedCrop } from '../utils/cameraZoom';
import { embedBitsSignatureInJpegDataUrl, stampBitsSignatureOnVideoBlob } from '../utils/mediaAuth';
import { usePageVisible } from '../utils/pageVisibility';
import { watchTrack } from '../utils/lostTrack';
import { proxyPictureSize, savedPictureSize, verticalCrop } from '../utils/pictureShape';
import type { CheckedVideo } from '../utils/recordedVideo';
import { rememberLocalBlob } from '../utils/postDrafts';
import { playDetentClick, playSoftTap, playVoiceNoteCue } from '../utils/sound';
import { formatAudioTime } from './AudioBubble';
import { canRedraw, openVerticalStream, VerticalStream } from '../utils/verticalStream';
import { TryAgainButton } from './TryAgainButton';

/** mediaUrl is a signed JPEG data URL: the photo itself, or the video's poster frame. */
export type InlineCameraCaptureResult =
  | { kind: 'photo'; mediaUrl: string; proxyDataUrl: string }
  | {
      kind: 'video';
      mediaUrl: string;
      videoUrl: string;
      durationSec: number;
      /** There was no microphone */
      silent: boolean;
      /** Why it is over although the person did not stop it */
      endedBecause?: string;
    };

/** Why the camera is not there: the person said no, there is none (or it is busy), or this browser has no access. */
export type CameraProblem = 'refused' | 'missing' | 'unsupported';

const CAMERA_PROBLEM_TEXT: Record<CameraProblem, string> = {
  refused: "bits can't use the camera. Allow it in your browser settings, or use your phone's camera.",
  missing: 'bits found no camera it can use. Another app may be using it.',
  unsupported: "The camera can't open inside bits here. Use your phone's camera instead.",
};

const ENDED_BY_ITSELF = 'The recording ended by itself.';
const NOTHING_RECORDED = 'Nothing was recorded. Please try again.';

/** Only said when nothing else has ended the recording. */
const MISSING_TEXT: Record<NonNullable<CheckedVideo['missing']>, string> = {
  picture: 'The picture stopped early, so the video ends there.',
  sound: 'The sound stopped early, so the video ends there.',
  'first sound': 'The beginning of this video has no sound.',
  'all sound': 'The microphone gave no sound, so this video has none.',
};

/** Looking into a video must not take longer than this: then it is offered as it is. */
const LONGEST_CHECK_MS = 5000;
const loadCheck = () => import('../utils/recordedVideo');

/** Null when it is no video after all. What can't be looked into is taken as it is, rather than lost. */
async function lookInto(recorded: Blob, withSound: boolean, ranSec: number): Promise<CheckedVideo | null> {
  const asItIs: CheckedVideo = { file: recorded, sec: ranSec, silent: !withSound, missing: null };
  const check = loadCheck().then(({ checkVideo }) => checkVideo(recorded, withSound, ranSec));
  const tooLong = new Promise<CheckedVideo>((done) => window.setTimeout(() => done(asItIs), LONGEST_CHECK_MS));
  return Promise.race([check.catch(() => asItIs), tooLong]);
}

const problemOf = (err: unknown): CameraProblem => {
  const name = err instanceof DOMException ? err.name : '';
  return name === 'NotAllowedError' || name === 'SecurityError' ? 'refused' : 'missing';
};

const canHear = (microphone?: MediaStreamTrack) => microphone?.readyState === 'live' && !microphone.muted;

interface InlineCameraViewfinderProps {
  mode: 'photo' | 'video';
  maxVideoSec?: number;
  onCapture: (result: InlineCameraCaptureResult) => void;
  onFallbackNativeCamera: () => void;
  /** Told once per failed start, so the parent can offer something else. Until it does, the reason shows here. */
  onUnavailable?: (problem: CameraProblem) => void;
  /** Choose an existing file instead. Without it there is no Upload button. */
  onUpload?: () => void;
  /** So the parent can clear its own buttons away while a recording runs. */
  onRecordingChange?: (recording: boolean) => void;
  /** Shown below the free row at the top, such as the Daily Prompt's question. Cleared away while recording. */
  heading?: React.ReactNode;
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
 * So ask for the sensor's own wide shape: held upright, that arrives as 1080x1920 or 720x1280.
 */
const CAMERA_SIZE = {
  photo: { width: { ideal: 1920 }, height: { ideal: 1080 } },
  video: { width: { ideal: 1280 }, height: { ideal: 720 } },
};

/** 30 seconds come to about 10 MB; the server takes 14 MB. */
const RECORDING_BITRATE = { videoBitsPerSecond: 2_500_000, audioBitsPerSecond: 96_000 };

/** The second half of a double tap on the shutter must not end the recording it just started. */
const DOUBLE_TAP_MS = 400;
/** Holding down the capture button this long starts hold-to-record video (with vertical slide zoom). */
const HOLD_RECORD_MS = 220;
/** Optical zoom stops that emit a subtle tactile click as you cross them. */
const ZOOM_DETENTS = [0.5, 1, 2, 3, 5];

/** AAC sound by name first: plain "video/mp4" gives Opus in Chrome, which not every iPhone plays. */
const RECORDING_FORMATS = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm',
];

/** Camera with microphone when recording; if the microphone is refused, the camera alone. */
async function openCamera(facingMode: 'environment' | 'user', mode: 'photo' | 'video'): Promise<MediaStream> {
  const video = { facingMode: { ideal: facingMode }, ...CAMERA_SIZE[mode] };
  if (mode === 'video') {
    try {
      return await navigator.mediaDevices.getUserMedia({ video, audio: true });
    } catch {
      // refused or missing microphone; if it was the camera, the next call fails too
    }
  }
  return navigator.mediaDevices.getUserMedia({ video, audio: false });
}

/**
 * The camera inside bits. It fills its positioned parent, which should be the whole screen, and always takes an
 * upright 9:16 photo or video: the middle of what the camera delivers, also with the phone held sideways.
 * The picture fills the height like an upright post in the feed, so what is framed here is what friends see.
 *
 * Left free for the parent: the 44px row below the safe area (except "Flip camera" at its right end),
 * and about 40px above the shutter row.
 */
export const InlineCameraViewfinder: React.FC<InlineCameraViewfinderProps> = ({
  mode,
  maxVideoSec = 30,
  onCapture,
  onFallbackNativeCamera,
  onUnavailable,
  onUpload,
  onRecordingChange,
  heading,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const extraAudioTrackRef = useRef<MediaStreamTrack | null>(null);
  const zoomCtrlRef = useRef<CameraZoomController | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const verticalRef = useRef<VerticalStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const posterDuringRecRef = useRef<string | undefined>(undefined);
  const recStartRef = useRef<number>(0);
  const recordTriggerRef = useRef<'tap' | 'hold' | null>(null);
  const suppressNextClickRef = useRef(false);
  const holdRef = useRef<{
    pointerId: number;
    startY: number;
    currentY: number;
    baseY: number;
    anchorRaw: number;
    holding: boolean;
    starting: boolean;
    cancelled: boolean;
    timer: number;
  } | null>(null);
  const pinchRef = useRef<{
    source: 'touch' | 'pointer';
    startDist: number;
    anchorRaw: number;
  } | null>(null);
  const activePointersRef = useRef(new Map<number, { x: number; y: number }>());
  const zoomHideTimerRef = useRef(0);
  const lastZoomDisplayRef = useRef(1);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [ready, setReady] = useState(false);
  const [recording, setRecording] = useState(false);
  const [holdRecording, setHoldRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);
  const [zoomDisplay, setZoomDisplay] = useState(1);
  const [digitalScale, setDigitalScale] = useState(1);
  const [zoomBadgeVisible, setZoomBadgeVisible] = useState(false);
  const [problem, setProblem] = useState<CameraProblem | null>(null);
  const [noSound, setNoSound] = useState(false);
  /** Between the end of a recording and the video */
  const [finishing, setFinishing] = useState(false);
  const [misfire, setMisfire] = useState<string | null>(null);
  const endedBecauseRef = useRef<string | undefined>(undefined);
  /** The camera that another try has opened */
  const [reopened, setReopened] = useState<MediaStream | null>(null);

  const onUnavailableRef = useRef(onUnavailable);
  onUnavailableRef.current = onUnavailable;
  const onRecordingChangeRef = useRef(onRecordingChange);
  onRecordingChangeRef.current = onRecordingChange;

  const busy = recording || finishing;
  useEffect(() => {
    if (!busy) return;
    onRecordingChangeRef.current?.(true);
    return () => onRecordingChangeRef.current?.(false);
  }, [busy]);

  const wrapUpRef = useRef<(() => Promise<void>) | null>(null);
  const isOpenRef = useRef(true);
  useEffect(() => {
    isOpenRef.current = true;
    return () => void (isOpenRef.current = false);
  }, []);

  // Fetched early, because the connection may be gone by the time it is needed
  useEffect(() => {
    loadCheck().catch(() => {});
  }, [mode]);

  // A selfie is kept the way the viewfinder shows it, so it is only shown mirrored where it can be kept that way
  const mirrored = facingMode === 'user' && (mode === 'photo' || canRedraw());

  // The camera and microphone are only held while someone is looking, or until a recording is wrapped up
  const pageVisible = usePageVisible();
  const cameraWanted = pageVisible || recording;

  const stopStream = useCallback(() => {
    if (holdRef.current) {
      window.clearTimeout(holdRef.current.timer);
      holdRef.current.cancelled = true;
      holdRef.current = null;
    }
    window.clearTimeout(zoomHideTimerRef.current);
    zoomHideTimerRef.current = 0;
    pinchRef.current = null;
    activePointersRef.current.clear();
    recordTriggerRef.current = null;
    zoomCtrlRef.current?.dispose();
    zoomCtrlRef.current = null;
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.onstop = null; // leaving mid-recording discards it
      recorderRef.current.onerror = null;
      try {
        recorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    recorderRef.current = null;
    verticalRef.current?.stop();
    verticalRef.current = null;
    if (extraAudioTrackRef.current) {
      extraAudioTrackRef.current.stop();
      extraAudioTrackRef.current = null;
    }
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

  /** Which camera is wanted right now, if any. One that arrives after that has changed is let go again. */
  const wanted = cameraWanted ? `${facingMode} ${mode}` : null;
  const wantedRef = useRef(wanted);
  useLayoutEffect(() => {
    wantedRef.current = wanted;
    return () => void (wantedRef.current = null);
  }, [wanted]);

  // A layout effect, so the camera is let go in the same moment the view leaves the screen
  useLayoutEffect(() => {
    if (!cameraWanted) {
      reopened?.getTracks().forEach((t) => t.stop());
      return;
    }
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

    const isFresh = reopened?.getTracks().every((t) => t.readyState === 'live');
    (isFresh ? Promise.resolve(reopened!) : openCamera(facingMode, mode))
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        zoomCtrlRef.current?.dispose();
        const videoTrack = stream.getVideoTracks()[0];
        const ctrl = createCameraZoomController(videoTrack, () => {
          setDigitalScale(ctrl.digitalScale());
        });
        zoomCtrlRef.current = ctrl;
        lastZoomDisplayRef.current = ctrl.displayZoom();
        setZoomDisplay(ctrl.displayZoom());
        setDigitalScale(ctrl.digitalScale());
        setZoomBadgeVisible(false);
        // A recording has its own way of ending when one of them is lost
        const isRecording = () => recorderRef.current?.state === 'recording';
        const [microphone] = stream.getAudioTracks();
        const listen = () => {
          if (!isRecording()) setNoSound(mode === 'video' && !canHear(microphone));
        };
        listen();
        for (const event of ['ended', 'mute', 'unmute']) microphone?.addEventListener(event, listen);
        // Only fires when something else ends it: access taken away, or another app took the camera
        videoTrack?.addEventListener('ended', () => {
          if (!isRecording()) report('missing');
        });
        const vid = videoRef.current;
        if (vid) {
          vid.srcObject = stream;
          vid.play().catch(() => {});
        }
      })
      .catch((err: unknown) => report(problemOf(err)));

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [facingMode, mode, stopStream, cameraWanted, reopened]);

  // Asked first, with the reason still on screen: without a permission the answer is no at once
  const reopeningRef = useRef<Promise<void> | null>(null);
  const tryAgain = useCallback(() => {
    const reopen = async () => {
      try {
        const camera = await openCamera(facingMode, mode);
        if (wantedRef.current === `${facingMode} ${mode}`) flushSync(() => setReopened(camera));
        else camera.getTracks().forEach((t) => t.stop());
      } catch (err) {
        setProblem(problemOf(err));
      }
    };
    return (reopeningRef.current ??= reopen().finally(() => (reopeningRef.current = null)));
  }, [facingMode, mode]);

  // Allowed in the browser's settings: those can open above the page, without leaving it
  const missingPermission = problem === 'refused' ? 'camera' : noSound && !busy ? 'microphone' : null;
  useEffect(() => {
    if (!missingPermission) return;
    let permission: PermissionStatus | null = null;
    let isOver = false;
    navigator.permissions
      ?.query({ name: missingPermission as PermissionName })
      .then((found) => {
        if (isOver) return;
        permission = found;
        found.onchange = () => {
          if (found.state === 'granted') void tryAgain(); // "prompt" would ask the person out of nowhere
        };
      })
      .catch(() => {}); // this browser does not tell; there is still the button
    return () => {
      isOver = true;
      if (permission) permission.onchange = null;
    };
  }, [missingPermission, tryAgain]);

  const syncZoomUI = useCallback((ctrl: CameraZoomController) => {
    const next = ctrl.displayZoom();
    const prev = lastZoomDisplayRef.current;
    for (const stop of ZOOM_DETENTS) {
      if ((prev < stop && next >= stop) || (prev > stop && next <= stop)) {
        playDetentClick();
        break;
      }
    }
    lastZoomDisplayRef.current = next;
    setZoomDisplay(next);
    setDigitalScale(ctrl.digitalScale());
    setZoomBadgeVisible(true);
    window.clearTimeout(zoomHideTimerRef.current);
    zoomHideTimerRef.current = window.setTimeout(() => {
      if (Math.abs(lastZoomDisplayRef.current - 1) < 0.05) setZoomBadgeVisible(false);
    }, 1200);
  }, []);

  const snapCanvasFrame = useCallback((): { photoUrl: string; proxyUrl: string } | null => {
    const vid = videoRef.current;
    if (!vid || !vid.videoWidth || !vid.videoHeight) return null;

    const baseCrop = verticalCrop({ width: vid.videoWidth, height: vid.videoHeight });
    const crop = zoomedCrop(baseCrop, zoomCtrlRef.current?.digitalScale() ?? 1);
    const size = savedPictureSize(baseCrop);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    if (mirrored) {
      ctx.translate(size.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(vid, crop.x, crop.y, crop.width, crop.height, 0, 0, size.width, size.height);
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
  }, [mirrored]);

  const handleSnapPhoto = () => {
    playSoftTap();
    const frame = snapCanvasFrame();
    if (!frame) return;
    stopStream();
    onCapture({ kind: 'photo', mediaUrl: frame.photoUrl, proxyDataUrl: frame.proxyUrl });
  };

  const finishVideoRecording = useCallback((because?: string) => {
    const rec = recorderRef.current;
    if (!rec || rec.state === 'inactive') return;
    endedBecauseRef.current = because;
    recordTriggerRef.current = null;
    setRecording(false);
    setHoldRecording(false);
    setFinishing(true);
    playVoiceNoteCue(false);
    rec.stop();
    const wrapUp = wrapUpRef.current;
    window.setTimeout(() => wrapUp?.(), LONGEST_CHECK_MS); // a recorder that never says that it has stopped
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
    if (!pageVisible) finishVideoRecording('The recording ended when you left bits.');
  }, [pageVisible, finishVideoRecording]);

  const handlePictureSize = () => {
    const vid = videoRef.current;
    if (!vid) return;
    if (recording) {
      // Turned while recording the camera directly: the rest would lie on its side
      if (verticalRef.current?.direct) finishVideoRecording('The recording ended when the phone was turned.');
      return;
    }
    if (mode === 'video' && vid.videoWidth > vid.videoHeight) {
      // Only the middle is kept, so ask for more detail. Cameras that have none simply stay as they are.
      const [camera] = streamRef.current?.getVideoTracks() ?? [];
      void camera?.applyConstraints?.(CAMERA_SIZE.photo).catch(() => {});
    }
  };

  const startVideoRecording = async (options?: { fromHold?: boolean }) => {
    const fromHold = Boolean(options?.fromHold);
    const vid = videoRef.current;
    const camera = streamRef.current;
    if (!vid || !camera || typeof MediaRecorder === 'undefined') {
      if (!fromHold) onFallbackNativeCamera();
      return;
    }

    const [picture] = camera.getVideoTracks();
    let microphone = camera.getAudioTracks().find(canHear);
    let tempAudioTrack: MediaStreamTrack | null = null;
    if (!microphone && fromHold && mode === 'photo' && camera.getAudioTracks().length === 0) {
      try {
        const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (!isOpenRef.current || holdRef.current?.cancelled) {
          audioOnly.getTracks().forEach((t) => t.stop());
          return;
        }
        const [mic] = audioOnly.getAudioTracks();
        audioOnly.getVideoTracks().forEach((t) => t.stop());
        if (mic && canHear(mic)) {
          microphone = mic;
          tempAudioTrack = mic;
          extraAudioTrackRef.current = mic;
        } else {
          mic?.stop();
        }
      } catch {
        // microphone unavailable or denied during QuickTake; record video silently
      }
      if (!isOpenRef.current || holdRef.current?.cancelled) {
        tempAudioTrack?.stop();
        if (extraAudioTrackRef.current === tempAudioTrack) extraAudioTrackRef.current = null;
        return;
      }
    }

    const mimeType = RECORDING_FORMATS.find((c) => MediaRecorder.isTypeSupported(c)) ?? '';
    chunksRef.current = [];
    setMisfire(null);
    posterDuringRecRef.current = snapCanvasFrame()?.photoUrl;
    recStartRef.current = Date.now();
    endedBecauseRef.current = ENDED_BY_ITSELF;
    const withSound = microphone !== undefined;

    try {
      // With a dead microphone in it some browsers wait for its sound and record next to nothing
      const baseStream = tempAudioTrack
        ? new MediaStream([picture, tempAudioTrack])
        : withSound || camera.getAudioTracks().length === 0
          ? camera
          : new MediaStream([picture]);
      const getDigitalZoom = () => zoomCtrlRef.current?.digitalScale() ?? 1;
      const needsDigitalRedraw = fromHold && !zoomCtrlRef.current?.isHardware && canRedraw();
      const vertical = openVerticalStream(vid, baseStream, mirrored, {
        getDigitalZoom,
        forceRedraw: needsDigitalRedraw,
      });
      verticalRef.current = vertical;
      const recorder = new MediaRecorder(vertical.stream, {
        ...(mimeType && { mimeType }),
        ...RECORDING_BITRATE,
      });

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      const stopWatching = [
        watchTrack(picture, () => finishVideoRecording('The recording ended because the camera stopped.')),
        ...(microphone ? [watchTrack(microphone, () => finishVideoRecording('The recording ended because the microphone stopped.'))] : []),
      ];
      let isOver = false;
      const wrapUp = async () => {
        if (isOver) return;
        isOver = true;
        stopWatching.forEach((stop) => stop());
        if (tempAudioTrack) {
          tempAudioTrack.stop();
          if (extraAudioTrackRef.current === tempAudioTrack) extraAudioTrackRef.current = null;
        }
        const ranSec = Math.min(maxVideoSec, (Date.now() - recStartRef.current) / 1000);
        // The server takes the plain type only, without ";codecs=..."
        const outMime = (recorder.mimeType || mimeType || 'video/mp4').split(';')[0];
        const recorded = new Blob(chunksRef.current, { type: outMime });
        const endedBecause = endedBecauseRef.current;
        vertical.stop();
        recordTriggerRef.current = null;
        setRecording(false); // the browser can end it too
        setHoldRecording(false);
        setFinishing(true);
        const video = recorded.size > 0 ? await lookInto(recorded, withSound, ranSec) : null;
        if (!isOpenRef.current) return;
        setFinishing(false);
        if (!video) {
          setMisfire(recorded.size > 0 ? "The recording didn't turn out. Please try again." : NOTHING_RECORDED);
          if (picture.readyState === 'ended') setProblem('missing');
          else setNoSound(mode === 'video' && !canHear(microphone));
          return;
        }
        const signedBlob = stampBitsSignatureOnVideoBlob(video.file);
        const videoUrl = URL.createObjectURL(signedBlob);
        rememberLocalBlob(videoUrl, signedBlob);
        stopStream();
        onCapture({
          kind: 'video',
          mediaUrl: posterDuringRecRef.current ?? '',
          videoUrl,
          durationSec: Math.max(1, Math.min(maxVideoSec, Math.round(video.sec))),
          silent: video.silent,
          endedBecause: endedBecause ?? (video.missing ? MISSING_TEXT[video.missing] : undefined),
        });
      };
      wrapUpRef.current = wrapUp;
      recorder.onstop = () => void wrapUp();
      // It should stop by itself then, and hand over what it has
      recorder.onerror = () => void window.setTimeout(() => void wrapUp(), 500);

      recorderRef.current = recorder;
      recordTriggerRef.current = fromHold ? 'hold' : 'tap';
      setRecSec(0);
      setRecording(true);
      if (fromHold) setHoldRecording(true);
      playVoiceNoteCue(true);
      recorder.start(250);
    } catch {
      tempAudioTrack?.stop();
      if (extraAudioTrackRef.current === tempAudioTrack) extraAudioTrackRef.current = null;
      recordTriggerRef.current = null;
      setHoldRecording(false);
      onFallbackNativeCamera();
    }
  };

  const handleToggleRecordVideo = () => {
    if (recording) {
      if (Date.now() - recStartRef.current > DOUBLE_TAP_MS) finishVideoRecording();
      return;
    }
    void startVideoRecording({ fromHold: false });
  };

  // --- capture button hold-to-record + vertical finger-slide zoom --------------------------------

  const beginHoldRecord = () => {
    const hold = holdRef.current;
    if (!hold || hold.holding || hold.starting || hold.cancelled || !ready || finishing || recording) return;
    window.clearTimeout(hold.timer);
    hold.holding = true;
    hold.starting = true;
    hold.baseY = hold.currentY;
    hold.anchorRaw = zoomCtrlRef.current?.value ?? 1;
    recordTriggerRef.current = 'hold';
    suppressNextClickRef.current = true;
    // Cancel any in-progress pinch when hold-recording starts
    pinchRef.current = null;
    void startVideoRecording({ fromHold: true });
  };

  const handleShutterPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!ready || finishing || recording) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore synthetic or inactive pointer ids
    }
    const timer = window.setTimeout(beginHoldRecord, HOLD_RECORD_MS);
    holdRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      currentY: e.clientY,
      baseY: e.clientY,
      anchorRaw: zoomCtrlRef.current?.value ?? 1,
      holding: false,
      starting: false,
      cancelled: false,
      timer,
    };
  };

  const handleShutterPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const hold = holdRef.current;
    if (!hold || hold.pointerId !== e.pointerId) return;
    hold.currentY = e.clientY;
    if (!hold.holding) {
      // Sliding upward immediately begins hold-to-record + zoom smoothly
      if (hold.startY - e.clientY > 14) beginHoldRecord();
      return;
    }
    const ctrl = zoomCtrlRef.current;
    if (!ctrl) return;
    const dyUp = hold.baseY - e.clientY;
    const before = ctrl.value;
    ctrl.zoomByVerticalDrag(hold.anchorRaw, dyUp);
    // Re-anchor at min/max bounds so reversing finger direction responds with zero dead zone
    if ((ctrl.value >= ctrl.caps.max - 0.0005 && dyUp > 0) || (ctrl.value <= ctrl.caps.min + 0.0005 && dyUp < 0)) {
      hold.baseY = e.clientY;
      hold.anchorRaw = ctrl.value;
    }
    if (Math.abs(ctrl.value - before) > 0.0005) syncZoomUI(ctrl);
  };

  const endShutterHold = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const hold = holdRef.current;
    if (!hold || hold.pointerId !== e.pointerId) return;
    window.clearTimeout(hold.timer);
    const wasHolding = hold.holding;
    hold.cancelled = true;
    holdRef.current = null;
    if (wasHolding) {
      suppressNextClickRef.current = true;
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 120);
      setHoldRecording(false);
      recordTriggerRef.current = null;
      finishVideoRecording();
    }
  };

  const handleShutterClick = () => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    if (recording) {
      handleToggleRecordVideo();
      return;
    }
    if (mode === 'photo') handleSnapPhoto();
    else handleToggleRecordVideo();
  };

  // --- two-finger pinch-to-zoom on viewfinder (disabled while hold-recording!) -------------------

  const canPinchZoom = () =>
    ready && !finishing && zoomCtrlRef.current !== null && recordTriggerRef.current !== 'hold' && !holdRef.current?.holding;

  const startPinch = (source: 'touch' | 'pointer', dist: number) => {
    const ctrl = zoomCtrlRef.current;
    if (!ctrl || !canPinchZoom()) return;
    pinchRef.current = { source, startDist: Math.max(10, dist), anchorRaw: ctrl.value };
  };

  const updatePinch = (source: 'touch' | 'pointer', dist: number) => {
    const pinch = pinchRef.current;
    const ctrl = zoomCtrlRef.current;
    if (!pinch || pinch.source !== source || !ctrl || !canPinchZoom()) return;
    const before = ctrl.value;
    ctrl.zoomByFactor(pinch.anchorRaw, Math.max(10, dist) / pinch.startDist);
    if (Math.abs(ctrl.value - before) > 0.0005) syncZoomUI(ctrl);
  };

  const handleViewfinderTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2 && canPinchZoom()) {
      const dist = Math.hypot(
        e.touches[1].clientX - e.touches[0].clientX,
        e.touches[1].clientY - e.touches[0].clientY
      );
      startPinch('touch', dist);
    }
  };

  const handleViewfinderTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2 && pinchRef.current?.source === 'touch') {
      const dist = Math.hypot(
        e.touches[1].clientX - e.touches[0].clientX,
        e.touches[1].clientY - e.touches[0].clientY
      );
      updatePinch('touch', dist);
    }
  };

  const handleViewfinderTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length < 2 && pinchRef.current?.source === 'touch') {
      pinchRef.current = null;
    }
  };

  const handleViewfinderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pinchRef.current?.source === 'touch') return;
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activePointersRef.current.size === 2 && canPinchZoom()) {
      const [a, b] = Array.from(activePointersRef.current.values());
      startPinch('pointer', Math.hypot(b.x - a.x, b.y - a.y));
    }
  };

  const handleViewfinderPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!activePointersRef.current.has(e.pointerId)) return;
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activePointersRef.current.size === 2 && pinchRef.current?.source === 'pointer') {
      const [a, b] = Array.from(activePointersRef.current.values());
      updatePinch('pointer', Math.hypot(b.x - a.x, b.y - a.y));
    }
  };

  const handleViewfinderPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2 && pinchRef.current?.source === 'pointer') {
      pinchRef.current = null;
    }
  };

  const uploadButton = onUpload && (
    <button
      type="button"
      onClick={() => {
        playSoftTap();
        onUpload();
      }}
      className="min-w-14 h-14 px-2 rounded-[18px] bg-black/45 backdrop-blur-md border border-white/18 text-white text-[12px] font-semibold flex flex-col items-center justify-center gap-0.5 cursor-pointer"
    >
      <ImageIcon className="w-5 h-5" />
      Upload
    </button>
  );

  const headingBlock = heading && (
    <div className="w-full text-center [text-shadow:0_1px_4px_rgb(0_0_0/0.6)]">{heading}</div>
  );

  if (problem) {
    return (
      <div className="absolute inset-0 overflow-hidden bg-black text-white px-6 safe-top safe-bottom flex flex-col items-center text-center">
        <div className="h-11 mb-2.5 shrink-0" />
        {headingBlock}
        <div className="flex-1 flex flex-col items-center justify-center gap-5">
          <p className="text-[15px] text-white/85 leading-snug max-w-[290px]">{CAMERA_PROBLEM_TEXT[problem]}</p>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onFallbackNativeCamera}
              className="h-14 px-5 rounded-[18px] bg-[var(--warm-accent-dark)] text-[var(--warm-accent-dark-fg)] text-[14px] font-bold flex items-center gap-2 cursor-pointer"
            >
              {mode === 'video' ? <Video className="w-4.5 h-4.5" /> : <Camera className="w-4.5 h-4.5" />}
              <span>Open phone camera</span>
            </button>
            {uploadButton}
          </div>
          {problem !== 'unsupported' && (
            <TryAgainButton onTry={tryAgain} className="h-11 px-5 bg-white/15 text-white text-[14px]" />
          )}
        </div>
      </div>
    );
  }

  const pill =
    'px-3 py-1.5 rounded-full bg-black/55 backdrop-blur-md text-white text-[12.5px] font-semibold flex items-center gap-1.5';

  const showZoomBadge = ready && !finishing && (zoomBadgeVisible || Math.abs(zoomDisplay - 1) >= 0.05);

  return (
    <div
      onTouchStart={handleViewfinderTouchStart}
      onTouchMove={handleViewfinderTouchMove}
      onTouchEnd={handleViewfinderTouchEnd}
      onTouchCancel={handleViewfinderTouchEnd}
      onPointerDown={handleViewfinderPointerDown}
      onPointerMove={handleViewfinderPointerMove}
      onPointerUp={handleViewfinderPointerUp}
      onPointerCancel={handleViewfinderPointerUp}
      className="absolute inset-0 overflow-hidden bg-black text-white touch-none select-none"
    >
      {/* Same rule as an upright post in the feed: full height, the sides may fall outside a narrow phone */}
      <div className="absolute inset-0 flex justify-center">
        <div data-testid="viewfinder-picture" className="relative h-full aspect-[9/16] shrink-0 overflow-hidden">
          <video
            ref={videoRef}
            autoPlay
            muted
            playsInline
            onLoadedMetadata={() => {
              setReady(true);
              handlePictureSize();
            }}
            onResize={handlePictureSize}
            style={
              digitalScale > 1.001
                ? {
                    transform: mirrored ? `scaleX(-1) scale(${digitalScale})` : `scale(${digitalScale})`,
                    transformOrigin: 'center center',
                  }
                : undefined
            }
            className={`absolute inset-0 w-full h-full object-cover ${mirrored ? 'scale-x-[-1]' : ''}`}
          />
        </div>
      </div>
      <div className="foot-fade pointer-events-none absolute inset-x-0 bottom-0 h-[calc(env(safe-area-inset-bottom,0px)+150px+6rem)]" />

      {!ready && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span className="text-white/85 text-[14px] font-medium inline-flex items-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            Opening camera…
          </span>
        </div>
      )}
      {finishing && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.3 }} // most of the time it is over by then
          className="pointer-events-none absolute inset-0 flex items-center justify-center"
        >
          <span className="px-4 py-2 rounded-full bg-black/55 backdrop-blur-md text-white text-[14px] font-medium inline-flex items-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            One moment…
          </span>
        </motion.div>
      )}

      <div className="isolate pointer-events-none absolute inset-x-0 top-0 safe-top">
        <div className="head-fade absolute inset-x-0 top-0 -bottom-24 -z-10" />
        <div className="h-11 px-2 flex justify-end">
          {!busy && (
            <button
              type="button"
              onClick={() => {
                playSoftTap();
                setFacingMode((f) => (f === 'environment' ? 'user' : 'environment'));
              }}
              aria-label="Flip camera"
              className="pointer-events-auto w-11 h-11 rounded-full bg-black/45 backdrop-blur-md text-white flex items-center justify-center cursor-pointer"
            >
              <RefreshCw className="w-4.5 h-4.5" />
            </button>
          )}
        </div>
        <div className="mt-2.5 px-4 flex flex-col items-center gap-2.5">
          {!busy && headingBlock}
          {recording && (
            <span className="px-3 py-1.5 rounded-full bg-[var(--warm-accent-dark)] text-[var(--warm-accent-dark-fg)] text-[13px] font-bold tabular-nums flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-current animate-pulse" />
              <span>{`${formatAudioTime(recSec)} / ${formatAudioTime(maxVideoSec)}`}</span>
            </span>
          )}
          {noSound && (
            <span className={pill}>
              <MicOff className="w-3.5 h-3.5" />
              Microphone is off. No sound in this video.
            </span>
          )}
          {misfire && !busy && <span className={pill}>{misfire}</span>}
        </div>
      </div>

      <div className="pointer-events-none absolute inset-x-0 bottom-0 safe-bottom">
        {showZoomBadge && (
          <div className="flex justify-center mb-2">
            <span
              data-testid="camera-zoom-badge"
              className="px-2.5 py-1 rounded-full bg-black/60 backdrop-blur-md border border-white/15 text-white text-[12px] font-bold tabular-nums"
            >
              {formatZoomLabel(zoomDisplay)}
            </span>
          </div>
        )}
        <div className="relative h-[76px] mb-2 flex items-center justify-center">
          {!busy && uploadButton && (
            <div className="pointer-events-auto absolute left-6">{uploadButton}</div>
          )}
          <motion.button
            type="button"
            disabled={!ready || finishing}
            whileTap={{ scale: 0.92 }}
            onPointerDown={handleShutterPointerDown}
            onPointerMove={handleShutterPointerMove}
            onPointerUp={endShutterHold}
            onPointerCancel={endShutterHold}
            onContextMenu={(e) => e.preventDefault()}
            onClick={handleShutterClick}
            aria-label={recording ? 'Stop recording' : mode === 'photo' ? 'Snap photo' : 'Record video'}
            className={`pointer-events-auto w-[76px] h-[76px] rounded-full border-4 bg-black/20 flex items-center justify-center cursor-pointer disabled:opacity-50 touch-none select-none transition-transform duration-150 ${
              holdRecording ? 'scale-110 border-[var(--warm-accent-dark)]' : 'border-white'
            }`}
          >
            {recording ? (
              <span
                className={
                  holdRecording
                    ? 'w-[54px] h-[54px] rounded-full bg-[var(--warm-accent-dark)]'
                    : 'w-7 h-7 rounded-[8px] bg-[var(--warm-accent-dark)]'
                }
              />
            ) : mode === 'photo' ? (
              <span className="w-[60px] h-[60px] rounded-full bg-white" />
            ) : (
              <span className="w-[60px] h-[60px] rounded-full bg-[var(--warm-accent-dark)]" />
            )}
          </motion.button>
        </div>
      </div>
    </div>
  );
};
