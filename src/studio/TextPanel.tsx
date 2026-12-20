import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { CharactersLeft } from '../components/FormParts';
import { playSoftTap } from '../utils/sound';
import { MAX_TEXT, StudioTrack, TEXT_STARTS_AT } from './timeline';

/** Writes, places and times the texts of the video. `timing` is the bar of the text being changed. */
export const TextPanel: React.FC<{
  texts: { track: StudioTrack; name: string }[];
  active?: StudioTrack;
  timing: React.ReactNode;
  onSelect: (track: StudioTrack) => void;
  onChange: (track: StudioTrack, patch: Pick<StudioTrack, 'text' | 'textY'>) => void;
  onAdd: () => void;
  onRemove: (track: StudioTrack) => void;
}> = React.memo(({ texts, active, timing, onSelect, onChange, onAdd, onRemove }) => {
  const textY = active?.textY ?? TEXT_STARTS_AT;
  return (
    <div className="rounded-[20px] bg-white/[0.07] border border-white/10 p-4 space-y-3 overflow-y-auto no-scrollbar">
      {texts.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {texts.map(({ track, name }) => (
            <button
              key={track.id}
              type="button"
              onClick={() => {
                playSoftTap();
                onSelect(track);
              }}
              className={`tap-area h-9 min-w-11 px-3 rounded-full text-[11.5px] font-semibold cursor-pointer ${
                track.id === active?.id ? 'bg-white text-[#141413]' : 'bg-white/12 text-white/80'
              }`}
            >
              {name}
            </button>
          ))}
        </div>
      )}
      {active && (
        <>
          <div className="flex gap-2">
            <input
              type="text"
              value={active.text ?? ''}
              aria-label="Text over your video"
              onChange={(e) => onChange(active, { text: e.target.value })}
              placeholder="Write something..."
              className="flex-1 min-w-0 h-11 rounded-[14px] bg-white/10 px-3.5 text-[16px] text-white placeholder:text-white/65 outline-none"
            />
            <button
              type="button"
              aria-label="Remove text"
              onClick={() => onRemove(active)}
              className="w-11 h-11 rounded-[14px] bg-red-500/25 text-red-300 flex items-center justify-center shrink-0 cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
          <CharactersLeft text={active.text ?? ''} max={MAX_TEXT} overPicture />
          <div className="space-y-1.5">
            <div className="flex justify-between text-[12.5px]">
              <span>Vertical position</span>
              <span className="text-white/60">{textY < 30 ? 'Top' : textY > 70 ? 'Bottom' : 'Center'}</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={textY}
              aria-label="Vertical position"
              onChange={(e) => onChange(active, { textY: Number(e.target.value) })}
              className="w-full accent-white h-11 -my-2.5 cursor-pointer"
            />
            <p className="text-[11px] text-white/55">You can also drag the text up or down on the preview.</p>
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
        className="w-full h-11 rounded-full bg-white/15 text-white text-[13px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
      >
        <Plus className="w-4 h-4" />
        {active ? 'Add more text' : 'Add text'}
      </button>
    </div>
  );
});
