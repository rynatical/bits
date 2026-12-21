import React, { useEffect, useState } from 'react';
import type { SubtitleCue } from '../types';
import { activeSubtitleAt } from '../utils/subtitles';

interface VideoSubtitlesProps {
  cues?: readonly SubtitleCue[];
  currentTime: number;
  /** Hide while an expanded written caption or error notice occupies the card. */
  hidden?: boolean;
}

/**
 * Always-on faint Frosted Mist subtitles (Option C) anchored centered above the caption and controls.
 * Stays quietly visible even when unmuted, fades softly through silent gaps, and never intercepts
 * tap-to-mute or hold-to-pause gestures.
 */
export const VideoSubtitles: React.FC<VideoSubtitlesProps> = ({ cues, currentTime, hidden = false }) => {
  const active = hidden ? null : activeSubtitleAt(cues, currentTime);
  const activeText = active?.text ?? '';
  const [renderedText, setRenderedText] = useState(activeText);

  useEffect(() => {
    setRenderedText(activeText);
  }, [cues]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (activeText) setRenderedText(activeText);
  }, [activeText]);

  if (!cues || cues.length === 0 || hidden) return null;

  const visible = Boolean(activeText);

  return (
    <div
      data-testid="video-subtitles"
      className="pointer-events-none select-none min-h-[30px] pb-0.5 flex items-end justify-center"
    >
      {renderedText && (
        <p
          data-testid="video-subtitle-cue"
          aria-live="off"
          aria-hidden={!visible}
          className={`max-w-[92%] px-2.5 py-1 rounded-[10px] bg-[#161512]/36 backdrop-blur-md text-center text-[13.5px] leading-[1.35] font-[450] tracking-[-0.005em] text-[#f5f1e9]/70 [text-shadow:0_1px_2px_rgba(0,0,0,0.45)] line-clamp-2 transition-[opacity,transform] duration-180 ease-out ${
            visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-0.5'
          }`}
        >
          {renderedText}
        </p>
      )}
    </div>
  );
};
