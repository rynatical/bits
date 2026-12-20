import React from 'react';
import { Plus } from 'lucide-react';
import { playSoftTap } from '../utils/sound';
import { StudioTrack } from './timeline';

/** Writes, places and times the texts of the video. `timing` is the bar of the text being changed. */
export const TextPanel: React.FC<{
  texts: { track: StudioTrack; code: string }[];
  active?: StudioTrack;
  timing: React.ReactNode;
  onSelect: (track: StudioTrack) => void;
  onChange: (track: StudioTrack, patch: Pick<StudioTrack, 'text' | 'textY'>) => void;
  onAdd: () => void;
}> = ({ texts, active, timing, onSelect, onChange, onAdd }) => {
  const textY = active?.textY ?? 50;
  return (
    <div className="rounded-[20px] bg-white/[0.07] border border-white/10 p-4 space-y-3 overflow-y-auto no-scrollbar">
      {texts.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {texts.map(({ track, code }) => (
            <button
              key={track.id}
              type="button"
              onClick={() => {
                playSoftTap();
                onSelect(track);
              }}
              className={`h-7 px-3 rounded-full text-[11.5px] font-semibold cursor-pointer ${
                track.id === active?.id ? 'bg-white text-[#141413]' : 'bg-white/12 text-white/80'
              }`}
            >
              {code}
            </button>
          ))}
        </div>
      )}
      {active && (
        <>
          <input
            type="text"
            value={active.text ?? ''}
            aria-label="Text over your video"
            onChange={(e) => onChange(active, { text: e.target.value })}
            placeholder="Type text to appear over your video..."
            maxLength={60}
            className="w-full rounded-[14px] bg-white/10 px-3.5 py-2.5 text-[16px] text-white placeholder:text-white/40 outline-none"
          />
          <div className="space-y-1.5">
            <div className="flex justify-between text-[12.5px]">
              <span>Vertical position</span>
              <span className="text-white/60">{textY < 36 ? 'Top' : textY > 64 ? 'Bottom' : 'Center'}</span>
            </div>
            <input
              type="range"
              min={18}
              max={82}
              step={1}
              value={textY}
              aria-label="Vertical position"
              onChange={(e) => onChange(active, { textY: Number(e.target.value) })}
              className="w-full accent-white h-2 cursor-pointer"
            />
          </div>
          <div className="space-y-1.5">
            <div className="text-[12.5px]">When it shows</div>
            <div className="flex">{timing}</div>
          </div>
        </>
      )}
      <button
        type="button"
        onClick={() => {
          playSoftTap();
          onAdd();
        }}
        className="w-full h-10 rounded-full bg-white/15 text-white text-[13px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
      >
        <Plus className="w-4 h-4" />
        {active ? 'Add more text' : 'Add text'}
      </button>
    </div>
  );
};
