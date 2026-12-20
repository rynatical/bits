let current: HTMLAudioElement | null = null;

/** Starts a voice recording and pauses whichever one was playing: only one is ever heard. */
export async function playVoice(audio: HTMLAudioElement): Promise<void> {
  if (current && current !== audio) current.pause();
  current = audio;
  await audio.play();
}

/** Pauses the recording that is playing, or only `audio` if one is given. */
export function pauseVoicePlayback(audio?: HTMLAudioElement): void {
  if (audio && audio !== current) return;
  current?.pause();
  current = null;
}
