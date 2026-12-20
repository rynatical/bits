/**
 * Hands the finished video to the phone. iPhones only put a video in Photos from their share sheet,
 * which has to be opened by a tap ("tap-again" when it was not); everywhere else it is a plain download.
 */
export async function saveVideo(video: Blob): Promise<'saved' | 'shared' | 'cancelled' | 'tap-again'> {
  const name = `bits-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${video.type === 'video/webm' ? 'webm' : 'mp4'}`;
  if (usesShareSheet()) {
    const file = new File([video], name, { type: video.type });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return 'shared';
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return 'cancelled';
        if (err instanceof DOMException && err.name === 'NotAllowedError') return 'tap-again';
      }
    }
  }
  const url = URL.createObjectURL(video);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return 'saved';
}

/** True on iPhones, and on iPads, which call themselves a Macintosh but have a touch screen. */
export const usesShareSheet = () => {
  const { userAgent, maxTouchPoints } = navigator;
  const isApple = /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
  return isApple && 'share' in navigator;
};
