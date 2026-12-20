import {
  chosenVideoProblem,
  downscaleImageTo720p,
  readCapturedVideo,
  stillNeeds,
  verifyMediaAuthenticity,
  videoLimitReason,
} from './mediaAuth';
import { generateLowResProxyDataUrl } from './mediaCache';
import { rememberLocalBlob } from './postDrafts';

export interface CapturedPhoto {
  url: string;
  proxyUrl?: string;
}

export interface CapturedVideo {
  videoUrl: string;
  posterUrl?: string;
  durationSec?: number;
  /** Recorded without a microphone */
  silent?: boolean;
  /** Why the recording is over although nobody stopped it */
  endedBecause?: string;
  /** The file behind videoUrl, when it was chosen rather than recorded in bits. It can be very large. */
  file?: Blob;
  /** What it still needs before it can be posted; nothing when it can go out as it is. */
  fit?: 'choose' | 'smaller';
}

type Kind = 'photo' | 'video';
export type PreparedFile = { photo: CapturedPhoto } | { video: CapturedVideo } | { title: string; reason: string };

export const cannotOpen = (kind: Kind) => ({
  title: `This ${kind} can't be opened`,
  reason: 'This phone cannot read the file. Try another one, or take it here in bits.',
});

/**
 * Makes a file from the phone's camera or library ready to show and post, or says in plain words why not.
 * With `canEdit`, a video may be longer or larger than what can be posted; `fit` says what it still needs.
 */
export async function prepareFile(file: File, wanted: Kind, { canEdit = false } = {}): Promise<PreparedFile> {
  const isVideo = file.type.startsWith('video/') || (wanted === 'video' && !file.type.startsWith('image/'));
  try {
    if (!isVideo) {
      const [url, proxyUrl] = await Promise.all([downscaleImageTo720p(file), generateLowResProxyDataUrl(file)]);
      // Still the raw file: this browser could not draw it, so neither could a friend's
      return url.startsWith('blob:') ? cannotOpen('photo') : { photo: { url, proxyUrl } };
    }
    const { posterUrl, durationSec, unreadable } = await readCapturedVideo(file);
    if (unreadable) return cannotOpen('video');
    const reason = (canEdit ? chosenVideoProblem : videoLimitReason)(file, durationSec);
    if (reason) return { title: "This video can't be shared", reason };
    const videoUrl = URL.createObjectURL(file);
    rememberLocalBlob(videoUrl, file);
    return {
      video: {
        videoUrl,
        posterUrl,
        durationSec: durationSec === undefined ? undefined : Math.max(1, Math.round(durationSec)),
        file,
        fit: stillNeeds(file, durationSec),
      },
    };
  } catch {
    return cannotOpen(isVideo ? 'video' : 'photo');
  }
}

/**
 * Whether a file button with `capture` opens the phone's own camera. Browsers only know the attribute on
 * phones and tablets. On a computer the same button lets people pick any file, however the page names itself.
 */
const opensCameraApp = () => 'capture' in HTMLInputElement.prototype;

/**
 * What came from the "phone camera" button. A phone's camera is believed, as its pictures can arrive without
 * camera data. Where the button only picked a file, the file has to pass the same check as an upload.
 */
export async function prepareFromPhoneCamera(
  file: File,
  wanted: Kind,
  opts: { canEdit?: boolean } = {}
): Promise<PreparedFile> {
  if (!opensCameraApp()) {
    const check = await verifyMediaAuthenticity(file);
    if (!check.ok) return { title: `This ${wanted} can't be shared`, reason: check.reason! };
  }
  return prepareFile(file, wanted, opts);
}
