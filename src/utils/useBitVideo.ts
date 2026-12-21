import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { MediaTrouble, NETWORK_ERROR, useMediaFile } from './mediaFile';
import { usePageVisible } from './pageVisibility';
import type { PictureSize } from './pictureShape';
import {
  acquireVideo,
  allowSoundOnEveryVideo,
  getSoundChoice,
  releaseVideo,
  setSoundChoice,
  subscribeSoundChoice,
  takeStage,
} from './videoStage';

interface BitVideoOptions {
  src?: string;
  posterUrl?: string;
  /** This is the card, answer or lightbox the person is on. */
  active: boolean;
  /** A sheet or another screen is on top of it. */
  covered?: boolean;
  /** Start with sound when the person has not chosen yet (only where a tap opened the video). */
  soundByDefault?: boolean;
  /** Used for the progress bar while the file itself does not say how long it is. */
  durationSec?: number;
  /** Known to have no sound, such as a recording without a microphone. Otherwise the file is asked. */
  silent?: boolean;
}

export interface BitVideo {
  /** Ref for the element the <video> is placed in. */
  hostRef: (host: HTMLElement | null) => void;
  hasVideo: boolean;
  size: PictureSize | null;
  /** On screen and moving. */
  playing: boolean;
  /** On screen but standing still: the person paused it, or the browser refused to start it. */
  stopped: boolean;
  /** Temporarily held still while a finger presses the video. */
  holding: boolean;
  /** Actively dragging the scrub bar. */
  scrubbing: boolean;
  /** On screen and meant to play, but there is nothing to play yet. */
  loading: boolean;
  /** Why it can't be shown; null while it can. */
  trouble: MediaTrouble | null;
  failed: boolean;
  /** 0..1, where the video really is. */
  progress: number;
  /** Current playback position in seconds (used for synced subtitles). */
  currentTime: number;
  /** Known duration in seconds (from video metadata or post durationSec); 0 if unknown. */
  duration: number;
  /** There is nothing to hear, so there is nothing to turn on. Only true when that is certain. */
  silent: boolean;
  soundOn: boolean;
  togglePlay: () => void;
  toggleSound: () => void;
  /** Seek to a 0..1 fraction of the video duration. */
  seekTo: (fraction: number) => void;
  /** Temporarily pause during scrub drag (without showing the stopped Play button) and resume on release. */
  setScrubbing: (active: boolean) => void;
  /** Temporarily pause while finger is held on the video (without showing Play button) and resume on lift. */
  setHolding: (active: boolean) => void;
  tryAgain: () => Promise<unknown>;
}

/** Whether the browser knows for certain that a video has no sound. It does once the video moves; Chrome never says. */
function hasNoSound(video: HTMLVideoElement): boolean {
  const { audioTracks, mozHasAudio } = video as { audioTracks?: { length: number }; mozHasAudio?: boolean };
  return video.currentTime > 0.3 && (audioTracks?.length === 0 || mozHasAudio === false);
}

/** Plays one video by the shared rules: only on screen, one at a time, one sound choice for all. */
export function useBitVideo({
  src,
  posterUrl,
  active,
  covered = false,
  soundByDefault = false,
  durationSec,
  silent = false,
}: BitVideoOptions): BitVideo {
  const [host, hostRef] = useState<HTMLElement | null>(null);
  const [el, setEl] = useState<HTMLVideoElement | null>(null);
  const [size, setSize] = useState<PictureSize | null>(null);
  const [stopped, setStopped] = useState(false);
  const [holding, setHoldingState] = useState(false);
  const [scrubbing, setScrubbingState] = useState(false);
  /** There is nothing (more) to play: the data is still on its way, or the line has broken. */
  const [starved, setStarved] = useState(true);
  const [progress, setProgress] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [knownDuration, setKnownDuration] = useState<number>(durationSec ?? 0);
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [foundSilent, setFoundSilent] = useState(false);

  const pageVisible = usePageVisible();
  const soundWanted = useSyncExternalStore(subscribeSoundChoice, getSoundChoice) ?? soundByDefault;
  const onScreen = active && !covered && pageVisible;
  const { trouble, round, loaded, failed: reportFailure, alive, tryAgain } = useMediaFile(src, {
    expected: onScreen && starved && !stopped && !holding && !scrubbing,
    showsLife: true,
  });

  const onScreenRef = useRef(onScreen);
  onScreenRef.current = onScreen;
  const durationRef = useRef(durationSec);
  durationRef.current = durationSec;
  const pausedByPersonRef = useRef(false);
  const holdingRef = useRef(false);
  const scrubbingRef = useRef(false);
  const resumeAfterHoldRef = useRef(false);
  const resumeAfterScrubRef = useRef(false);
  /** Fetched anew, a video goes on from here. */
  const goOnAtRef = useRef(0);
  /** Bumped on every start and stop, so a slow play() cannot act on a card that was left. */
  const runRef = useRef(0);
  /** Last position seen, so a `timeupdate` without motion is not taken for new data. */
  const lastTimeRef = useRef(0);

  useLayoutEffect(() => {
    if (!src || !host) return;
    const video = acquireVideo();

    const syncTime = () => {
      lastTimeRef.current = video.currentTime;
    };
    const readSize = () => {
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        setSize({ width: video.videoWidth, height: video.videoHeight });
      }
    };
    const goOn = () => {
      if (goOnAtRef.current > 0) video.currentTime = goOnAtRef.current;
      goOnAtRef.current = 0;
      syncTime();
    };
    const readProgress = () => {
      const time = Number.isFinite(video.currentTime) ? Math.max(0, video.currentTime) : 0;
      if (!scrubbingRef.current) setCurrentTime(time);
      const total = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : durationRef.current;
      if (total) {
        setKnownDuration(total);
        if (!scrubbingRef.current) setProgress(Math.min(1, time / total));
      }
    };
    // The browser can pause or resume on its own: a phone call, headphones, the lock screen.
    const onPause = () => {
      if (video.paused && onScreenRef.current && !holdingRef.current && !scrubbingRef.current) setStopped(true);
    };
    const onPlay = () => {
      if (onScreenRef.current && !holdingRef.current && !scrubbingRef.current) setStopped(false);
      else video.pause();
    };
    const onError = () => {
      syncTime();
      setStarved(true);
      reportFailure(video.error?.code === NETWORK_ERROR);
    };
    const onData = () => {
      syncTime();
      setStarved(false);
    };
    const onWaiting = () => {
      syncTime();
      setStarved(true);
    };
    // Chrome sends a timeupdate ~250 ms after waiting even while frozen; only actual motion means data arrived.
    const onTimeUpdate = () => {
      const time = video.currentTime;
      if (Number.isFinite(time) && time !== lastTimeRef.current) {
        lastTimeRef.current = time;
        if (!video.seeking && !video.paused) setStarved(false);
      }
      readProgress();
      setFoundSilent(hasNoSound(video));
    };

    const events: Array<[string, () => void]> = [
      ['loadedmetadata', readSize],
      ['loadedmetadata', goOn],
      ['loadedmetadata', readProgress],
      ['loadedmetadata', loaded],
      ['durationchange', readProgress],
      ['loadeddata', onData],
      ['playing', onData],
      ['waiting', onWaiting],
      ['seeking', syncTime],
      ['emptied', syncTime],
      ['progress', alive],
      ['resize', readSize],
      ['timeupdate', onTimeUpdate],
      ['pause', onPause],
      ['play', onPlay],
      ['error', onError],
    ];
    events.forEach(([name, fn]) => video.addEventListener(name, fn));

    video.className = 'absolute inset-0 w-full h-full';
    video.preload = 'metadata';
    video.src = src;
    syncTime();
    host.appendChild(video);
    setEl(video);

    return () => {
      runRef.current++;
      goOnAtRef.current = 0;
      lastTimeRef.current = 0;
      holdingRef.current = false;
      scrubbingRef.current = false;
      resumeAfterHoldRef.current = false;
      resumeAfterScrubRef.current = false;
      events.forEach(([name, fn]) => video.removeEventListener(name, fn));
      releaseVideo(video);
      setEl(null);
      setSize(null);
      setStopped(false);
      setHoldingState(false);
      setScrubbingState(false);
      setStarved(true);
      setFoundSilent(false);
      setProgress(0);
      setCurrentTime(0);
      setKnownDuration(durationRef.current ?? 0);
    };
  }, [src, host, loaded, reportFailure, alive]);

  useLayoutEffect(() => {
    if (!el) return;
    if (posterUrl) el.poster = posterUrl;
    else el.removeAttribute('poster');
  }, [el, posterUrl]);

  const start = useCallback(
    async (video: HTMLVideoElement) => {
      const run = ++runRef.current;
      takeStage(video);
      setStopped(false);
      setSoundBlocked(false);
      video.preload = 'auto';
      video.muted = !(getSoundChoice() ?? soundByDefault);
      try {
        await video.play();
        return;
      } catch (err) {
        if (run !== runRef.current) return;
        if (!video.muted && (err as DOMException)?.name === 'NotAllowedError') {
          // The browser will not start with sound here: play silently and say so on the button.
          video.muted = true;
          setSoundBlocked(true);
          try {
            await video.play();
            return;
          } catch {
            if (run !== runRef.current) return;
          }
        }
      }
      // With an error it is not standing still: it waits for its file
      if (video.paused && !video.error) setStopped(true);
    },
    [soundByDefault]
  );

  const lastRound = useRef(round);
  useLayoutEffect(() => {
    if (round === lastRound.current) return;
    lastRound.current = round;
    if (!el || !src) return;
    goOnAtRef.current = el.currentTime || goOnAtRef.current;
    el.src = src;
    lastTimeRef.current = el.currentTime;
    setStarved(true);
    if (onScreenRef.current && !pausedByPersonRef.current) void start(el);
  }, [round, el, src, start]);

  useEffect(() => {
    if (!active) {
      pausedByPersonRef.current = false;
      holdingRef.current = false;
      scrubbingRef.current = false;
      resumeAfterHoldRef.current = false;
      resumeAfterScrubRef.current = false;
      setStopped(false);
      setHoldingState(false);
      setScrubbingState(false);
    }
  }, [active]);

  useEffect(() => {
    if (!el) return;
    if (onScreen) {
      if (!pausedByPersonRef.current && !holdingRef.current && !scrubbingRef.current) void start(el);
    } else {
      runRef.current++;
      holdingRef.current = false;
      scrubbingRef.current = false;
      setHoldingState(false);
      setScrubbingState(false);
      el.pause();
    }
  }, [el, onScreen, start]);

  const togglePlay = useCallback(() => {
    if (!el) return;
    if (el.paused) {
      pausedByPersonRef.current = false;
      if (getSoundChoice() ?? soundByDefault) allowSoundOnEveryVideo();
      void start(el);
    } else {
      pausedByPersonRef.current = true;
      runRef.current++;
      el.pause();
      setStopped(true);
    }
  }, [el, soundByDefault, start]);

  const soundOn = soundWanted && !soundBlocked;

  const toggleSound = useCallback(() => {
    if (!el) return;
    const on = !soundOn;
    if (on) allowSoundOnEveryVideo();
    setSoundChoice(on);
    setSoundBlocked(false);
    el.muted = !on;
    // Refused earlier: this tap is what the browser was waiting for.
    if (on && el.paused && !pausedByPersonRef.current) void start(el);
  }, [el, soundOn, start]);

  const seekTo = useCallback(
    (fraction: number) => {
      const clamped = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
      setProgress(clamped);
      if (!el) return;
      const total =
        Number.isFinite(el.duration) && el.duration > 0 ? el.duration : (durationRef.current ?? 0);
      if (total > 0) {
        const target = clamped * total;
        el.currentTime = target;
        lastTimeRef.current = target;
        goOnAtRef.current = target;
        setCurrentTime(target);
      }
    },
    [el]
  );

  const setScrubbing = useCallback(
    (next: boolean) => {
      if (next === scrubbingRef.current) return;
      scrubbingRef.current = next;
      setScrubbingState(next);
      if (!el) return;
      if (next) {
        resumeAfterScrubRef.current = !el.paused && !pausedByPersonRef.current && !holdingRef.current;
        runRef.current++;
        if (!el.paused) el.pause();
      } else {
        const shouldResume = resumeAfterScrubRef.current;
        resumeAfterScrubRef.current = false;
        if (shouldResume && onScreenRef.current && !pausedByPersonRef.current && !holdingRef.current) {
          void start(el);
        }
      }
    },
    [el, start]
  );

  const setHolding = useCallback(
    (next: boolean) => {
      if (next === holdingRef.current) return;
      holdingRef.current = next;
      setHoldingState(next);
      if (!el) return;
      if (next) {
        resumeAfterHoldRef.current = !el.paused && !pausedByPersonRef.current && !scrubbingRef.current;
        runRef.current++;
        if (!el.paused) el.pause();
      } else {
        const shouldResume = resumeAfterHoldRef.current;
        resumeAfterHoldRef.current = false;
        if (shouldResume && onScreenRef.current && !pausedByPersonRef.current && !scrubbingRef.current) {
          void start(el);
        }
      }
    },
    [el, start]
  );

  const failed = trouble !== null;
  const duration = knownDuration || durationSec || 0;
  return {
    hostRef,
    hasVideo: Boolean(src),
    size,
    playing: onScreen && !stopped && !holding && !scrubbing && !failed,
    stopped: onScreen && stopped && !failed,
    holding: onScreen && holding && !failed,
    scrubbing: onScreen && scrubbing && !failed,
    loading: onScreen && starved && !stopped && !holding && !scrubbing && !failed,
    trouble,
    failed,
    progress,
    currentTime,
    duration,
    silent: silent || foundSilent,
    soundOn,
    togglePlay,
    toggleSound,
    seekTo,
    setScrubbing,
    setHolding,
    tryAgain,
  };
}
