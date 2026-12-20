// Hardware-first camera zoom controller.
// Uses native MediaStreamTrack optical/sensor zoom (iOS Safari 17+ AVCaptureDevice videoZoomFactor
// & Chrome Android) whenever exposed via track.getCapabilities().zoom, coalescing rapid gestures
// to at most one in-flight applyConstraints call. Falls back to sensor-crop digital zoom only
// on cameras/browsers that do not expose hardware zoom.

export interface CameraZoomCaps {
  mode: 'hardware' | 'digital';
  min: number;
  max: number;
  step: number;
  /** Initial zoom reading when the camera opened, treated as 1.0x for display. */
  neutral: number;
}

export interface CameraZoomController {
  readonly caps: CameraZoomCaps;
  /** Current raw zoom value in caps.min..caps.max. */
  readonly value: number;
  /** True when zoom is applied natively on the camera hardware track (zero CSS/digital blur). */
  readonly isHardware: boolean;
  /** Display zoom multiplier relative to the camera's natural 1x framing (e.g. 0.5, 1, 2.5). */
  displayZoom: () => number;
  /** Digital crop scale to apply when hardware zoom is unavailable (always 1 in hardware mode). */
  digitalScale: () => number;
  /** Sets absolute zoom value clamped to [min, max]. Returns applied displayZoom. */
  setZoom: (rawValue: number) => number;
  /** Multiplicative zoom relative to an anchor raw value (used by two-finger pinch). */
  zoomByFactor: (anchorRaw: number, factor: number) => number;
  /** Vertical finger drag zoom relative to an anchor raw value: positive dyUpPx zooms in, negative zooms out. */
  zoomByVerticalDrag: (anchorRaw: number, dyUpPx: number, pixelsPerSpan?: number) => number;
  /** Resets zoom back to neutral 1.0x. */
  reset: () => number;
  dispose: () => void;
}

interface ZoomCapabilities {
  zoom?: { min?: number; max?: number; step?: number };
}

interface ZoomSettings {
  zoom?: number;
}

const DIGITAL_MIN = 1;
const DIGITAL_MAX = 4;
const MAX_HARDWARE_MULTIPLIER = 8;

export function probeCameraZoom(track?: MediaStreamTrack): CameraZoomCaps {
  let hwZoom: { min?: number; max?: number; step?: number } | undefined;
  try {
    hwZoom = (track?.getCapabilities?.() as unknown as ZoomCapabilities | undefined)?.zoom;
  } catch {
    hwZoom = undefined;
  }

  if (
    hwZoom &&
    typeof hwZoom.min === 'number' &&
    typeof hwZoom.max === 'number' &&
    Number.isFinite(hwZoom.min) &&
    Number.isFinite(hwZoom.max) &&
    hwZoom.max > hwZoom.min
  ) {
    let initial: number | undefined;
    try {
      initial = (track?.getSettings?.() as unknown as ZoomSettings | undefined)?.zoom;
    } catch {
      initial = undefined;
    }
    const neutral =
      typeof initial === 'number' && Number.isFinite(initial) && initial >= hwZoom.min && initial <= hwZoom.max
        ? initial
        : Math.max(hwZoom.min, Math.min(hwZoom.max, 1));
    const max = Math.min(hwZoom.max, Math.max(hwZoom.min + 0.5, neutral * MAX_HARDWARE_MULTIPLIER));
    const step = typeof hwZoom.step === 'number' && Number.isFinite(hwZoom.step) && hwZoom.step > 0 ? hwZoom.step : 0.01;
    return { mode: 'hardware', min: hwZoom.min, max, step, neutral };
  }

  return { mode: 'digital', min: DIGITAL_MIN, max: DIGITAL_MAX, step: 0.01, neutral: 1 };
}

/** Crops a centered 1/digitalZoom sub-rectangle for fallback digital zoom on photo/video capture. */
export function zoomedCrop(
  crop: { x: number; y: number; width: number; height: number },
  digitalZoom: number
): { x: number; y: number; width: number; height: number } {
  if (!Number.isFinite(digitalZoom) || digitalZoom <= 1.001) return crop;
  const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
  const width = Math.min(crop.width, even(crop.width / digitalZoom));
  const height = Math.min(crop.height, even(crop.height / digitalZoom));
  const x = Math.round(crop.x + (crop.width - width) / 2);
  const y = Math.round(crop.y + (crop.height - height) / 2);
  return { x, y, width, height };
}

/** Formats display zoom cleanly like Apple's Camera app: "0.5x", "1x", "1.8x", "3x". */
export function formatZoomLabel(scale: number): string {
  const rounded = Math.round(scale * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}x` : `${rounded.toFixed(1)}x`;
}

export function createCameraZoomController(
  track: MediaStreamTrack | undefined,
  onFallbackDigital?: () => void
): CameraZoomController {
  const caps = probeCameraZoom(track);
  let mode: 'hardware' | 'digital' = caps.mode;
  let current = caps.neutral;
  let inFlight = false;
  let pending: number | null = null;
  let disposed = false;
  let useDirectConstraint = false;

  const clampRaw = (v: number): number => {
    const clamped = Math.min(caps.max, Math.max(caps.min, v));
    if (caps.step > 0 && caps.step < caps.max - caps.min) {
      const snapped = caps.min + Math.round((clamped - caps.min) / caps.step) * caps.step;
      return Math.min(caps.max, Math.max(caps.min, Number(snapped.toFixed(4))));
    }
    return clamped;
  };

  const applyOne = async (target: number) => {
    if (!track || typeof track.applyConstraints !== 'function' || disposed || mode !== 'hardware') return;
    try {
      if (useDirectConstraint) {
        await track.applyConstraints({ zoom: target } as unknown as MediaTrackConstraints);
      } else {
        await track.applyConstraints({ advanced: [{ zoom: target }] } as unknown as MediaTrackConstraints);
      }
    } catch {
      if (!useDirectConstraint && !disposed) {
        try {
          await track.applyConstraints({ zoom: target } as unknown as MediaTrackConstraints);
          useDirectConstraint = true;
          return;
        } catch {
          // Track advertised zoom capability but refused both constraint forms: fall back cleanly to digital.
        }
      }
      if (!disposed) {
        mode = 'digital';
        caps.mode = 'digital';
        caps.min = DIGITAL_MIN;
        caps.max = DIGITAL_MAX;
        caps.neutral = 1;
        current = Math.min(DIGITAL_MAX, Math.max(DIGITAL_MIN, current));
        onFallbackDigital?.();
      }
    }
  };

  const flushHardware = () => {
    if (inFlight || pending === null || disposed || mode !== 'hardware') return;
    const target = pending;
    pending = null;
    inFlight = true;
    void applyOne(target).finally(() => {
      inFlight = false;
      if (pending !== null && !disposed && mode === 'hardware') flushHardware();
    });
  };

  const setZoom = (rawValue: number): number => {
    const next = clampRaw(rawValue);
    if (Math.abs(next - current) < 0.0005) return current / caps.neutral;
    current = next;
    if (mode === 'hardware') {
      pending = next;
      flushHardware();
    }
    return current / caps.neutral;
  };

  return {
    get caps() {
      return caps;
    },
    get value() {
      return current;
    },
    get isHardware() {
      return mode === 'hardware';
    },
    displayZoom: () => current / caps.neutral,
    digitalScale: () => (mode === 'hardware' ? 1 : Math.max(1, current / caps.neutral)),
    setZoom,
    zoomByFactor: (anchorRaw, factor) => setZoom(anchorRaw * Math.max(0.05, factor)),
    zoomByVerticalDrag: (anchorRaw, dyUpPx, pixelsPerSpan = 260) => {
      const span = Math.max(2, caps.max / Math.max(0.1, caps.min));
      const factor = Math.pow(span, dyUpPx / pixelsPerSpan);
      return setZoom(anchorRaw * factor);
    },
    reset: () => setZoom(caps.neutral),
    dispose: () => {
      disposed = true;
      pending = null;
    },
  };
}
