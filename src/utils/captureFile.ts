import { downscaleImageTo720p, readCapturedVideo, videoLimitReason } from './mediaAuth';
import { generateLowResProxyDataUrl } from './mediaCache';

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
}

type Kind = 'photo' | 'video';
export type PreparedFile = { photo: CapturedPhoto } | { video: CapturedVideo } | { title: string; reason: string };

export const cannotOpen = (kind: Kind) => ({
  title: `This ${kind} can't be opened`,
  reason: 'This phone cannot read the file. Try another one, or take it here in bits.',
});

/** Makes a file from the phone's camera or library ready to show and post, or says in plain words why not. */
export async function prepareFile(file: File, wanted: Kind): Promise<PreparedFile> {
  const isVideo = file.type.startsWith('video/') || (wanted === 'video' && !file.type.startsWith('image/'));
  try {
    if (!isVideo) {
      const [url, proxyUrl] = await Promise.all([downscaleImageTo720p(file), generateLowResProxyDataUrl(file)]);
      // Still the raw file: this browser could not draw it, so neither could a friend's
      return url.startsWith('blob:') ? cannotOpen('photo') : { photo: { url, proxyUrl } };
    }
    const { posterUrl, durationSec } = await readCapturedVideo(file);
    const reason = videoLimitReason(file, durationSec);
    if (reason) return { title: "This video can't be shared", reason };
    return {
      video: {
        videoUrl: URL.createObjectURL(file),
        posterUrl,
        durationSec: durationSec === undefined ? undefined : Math.max(1, Math.round(durationSec)),
      },
    };
  } catch {
    return cannotOpen(isVideo ? 'video' : 'photo');
  }
}
