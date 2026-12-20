import React from 'react';
import { RotateCcw, Sliders } from 'lucide-react';
import { playSoftTap } from '../utils/sound';

/** Brightness and contrast, deliberately nothing else. */
export const LightPanel: React.FC<{
  brightness: number;
  contrast: number;
  onChange: (light: { brightness?: number; contrast?: number }) => void;
}> = React.memo(({ brightness, contrast, onChange }) => (
  <div className="rounded-[20px] bg-white/[0.07] border border-white/10 p-4 space-y-4">
    <div className="flex items-center justify-between">
      <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-white">
        <Sliders className="w-3.5 h-3.5 text-[var(--warm-accent-dark)]" />
        Brightness &amp; Contrast
      </span>
      {(brightness !== 0 || contrast !== 0) && (
        <button
          type="button"
          onClick={() => {
            playSoftTap();
            onChange({ brightness: 0, contrast: 0 });
          }}
          className="relative after:absolute after:-inset-3.5 inline-flex items-center gap-1 text-[11.5px] font-semibold text-[var(--warm-accent-dark)] cursor-pointer"
        >
          <RotateCcw className="w-3 h-3" />
          Reset
        </button>
      )}
    </div>

    {(
      [
        { label: 'Brightness', key: 'brightness', value: brightness },
        { label: 'Contrast', key: 'contrast', value: contrast },
      ] as const
    ).map(({ label, key, value }) => (
      <div key={key} className="space-y-1.5">
        <div className="flex justify-between text-[13px]">
          <span>{label}</span>
          <span className="font-mono text-white/65 tabular-nums">{value > 0 ? `+${value}` : value}</span>
        </div>
        <input
          type="range"
          min={-40}
          max={40}
          step={1}
          value={value}
          aria-label={label}
          onChange={(e) => onChange({ [key]: Number(e.target.value) })}
          className="w-full accent-white h-11 -my-2.5 cursor-pointer"
        />
      </div>
    ))}

    <p className="text-[11px] text-white/60 pt-1 border-t border-white/10">
      Nothing leaves your phone until you publish.
    </p>
  </div>
));
