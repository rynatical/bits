/** Phones mute the camera or the microphone for a moment now and then; after this long, something else has it. */
const MUTED_MS = 500;

/** Calls `onLost` once a camera or microphone is gone or gives nothing any more. Returns how to stop watching. */
export function watchTrack(track: MediaStreamTrack, onLost: () => void): () => void {
  let timer = 0;
  const onMute = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(onLost, MUTED_MS);
  };
  const onUnmute = () => window.clearTimeout(timer);
  track.addEventListener('ended', onLost);
  track.addEventListener('mute', onMute);
  track.addEventListener('unmute', onUnmute);
  if (track.muted) onMute();
  return () => {
    window.clearTimeout(timer);
    track.removeEventListener('ended', onLost);
    track.removeEventListener('mute', onMute);
    track.removeEventListener('unmute', onUnmute);
  };
}
