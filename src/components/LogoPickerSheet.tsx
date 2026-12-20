import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { Check, Moon, Sun, X } from 'lucide-react';
import { BitsLogoMark, BitsWordmark, LOGO_CONCEPTS } from './BitsLogos';
import { playSoftTap } from '../utils/sound';

interface LogoPickerSheetProps {
  selectedLogoId: string;
  onSelectLogo: (id: string) => void;
  onClose: () => void;
}

export const LogoPickerSheet: React.FC<LogoPickerSheetProps> = ({
  selectedLogoId,
  onSelectLogo,
  onClose,
}) => {
  const [previewDarkIcon, setPreviewDarkIcon] = useState(false);

  const selectedConcept = LOGO_CONCEPTS.find((c) => c.batch === 'selected');
  const v2Concepts = LOGO_CONCEPTS.filter((c) => c.batch === 'v2');
  const v1Concepts = LOGO_CONCEPTS.filter((c) => c.batch === 'v1');

  const renderGrid = (items: typeof LOGO_CONCEPTS) => (
    <div className="grid grid-cols-2 gap-3">
      {items.map((concept) => {
        const active = selectedLogoId === concept.id;
        return (
          <motion.button
            key={concept.id}
            type="button"
            whileTap={{ scale: 0.96 }}
            onClick={() => {
              playSoftTap();
              onSelectLogo(concept.id);
            }}
            className={`relative ios-card rounded-[24px] p-3.5 text-left flex flex-col items-center cursor-pointer transition-all ${
              active ? 'ring-2 ring-[var(--warm-accent)]' : ''
            }`}
          >
            <div className="w-full flex items-center justify-between mb-2">
              <span className="font-mono text-[10.5px] font-bold text-[var(--label-tertiary)]">
                {concept.number}
              </span>
              {active && (
                <span className="w-5 h-5 rounded-full bg-[var(--warm-accent)] text-white flex items-center justify-center">
                  <Check className="w-3 h-3 stroke-[3]" />
                </span>
              )}
            </div>

            <div
              className={`w-[68px] h-[68px] rounded-[18px] flex items-center justify-center shadow-md border transition-colors ${
                previewDarkIcon
                  ? 'bg-[#141413] text-[#F5F4F0] border-white/10'
                  : 'bg-[#FAF9F5] text-[#141413] border-black/8'
              }`}
            >
              <BitsLogoMark
                logoId={concept.id}
                size={44}
                accentColor={previewDarkIcon ? '#EB724D' : '#D45D3A'}
              />
            </div>

            <p className="font-display text-[14px] font-bold text-[var(--label-primary)] mt-3 text-center">
              {concept.name}
            </p>
            <p className="text-[11px] leading-snug text-[var(--label-secondary)] text-center mt-1">
              {concept.tagline}
            </p>
          </motion.button>
        );
      })}
    </div>
  );

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={onClose}
      className="absolute inset-0 z-[62] flex items-end justify-center bg-black/55 backdrop-blur-xs"
    >
      <motion.div
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%' }}
        transition={{ type: 'spring', stiffness: 360, damping: 34 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full h-[88dvh] rounded-t-[32px] bg-[var(--bg-grouped)] border-t border-[var(--glass-border)] shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="pt-2.5 pb-1 flex justify-center shrink-0">
          <div className="w-10 h-1 rounded-full bg-[var(--label-tertiary)]/45" />
        </div>

        <div className="px-4 py-2 border-b border-[var(--separator)] flex items-center justify-between gap-2 shrink-0">
          <div>
            <h3 className="font-display text-[17px] font-bold text-[var(--label-primary)]">
              Logo Lab
            </h3>
            <p className="text-[11.5px] text-[var(--label-secondary)]">
              Current lockup: inline &ldquo;i&rdquo; in bits · Tap any mark to swap live
            </p>
          </div>

          <div className="flex items-center gap-1.5">
            <motion.button
              type="button"
              whileTap={{ scale: 0.92 }}
              onClick={() => {
                playSoftTap();
                setPreviewDarkIcon((d) => !d);
              }}
              aria-label="Toggle icon light/dark preview"
              className="h-8 px-2.5 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[11.5px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              {previewDarkIcon ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{previewDarkIcon ? 'Light' : 'Dark'}</span>
            </motion.button>

            <motion.button
              type="button"
              whileTap={{ scale: 0.9 }}
              onClick={onClose}
              aria-label="Close logo lab"
              className="w-8 h-8 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </motion.button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar p-4 pb-8 safe-bottom space-y-5">
          {selectedConcept && (
            <div className="space-y-2.5">
              <p className="text-[11px] font-bold uppercase tracking-[0.07em] text-[var(--warm-accent)] px-1">
                Primary Mark &amp; Lockup
              </p>
              <motion.button
                type="button"
                whileTap={{ scale: 0.98 }}
                onClick={() => {
                  playSoftTap();
                  onSelectLogo(selectedConcept.id);
                }}
                className={`w-full ios-card rounded-[26px] p-4 text-left cursor-pointer transition-all space-y-4 ${
                  selectedLogoId === selectedConcept.id ? 'ring-2 ring-[var(--warm-accent)]' : ''
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-bold text-[var(--warm-accent)]">
                    ★ {selectedConcept.name}
                  </span>
                  {selectedLogoId === selectedConcept.id && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[var(--warm-accent)] text-white text-[10.5px] font-semibold">
                      <Check className="w-3 h-3 stroke-[3]" />
                      Active
                    </span>
                  )}
                </div>

                {/* Live Wordmark Lockup: inline "i" in bits */}
                <div
                  className={`rounded-[20px] py-5 px-4 flex items-center justify-center border transition-colors ${
                    previewDarkIcon
                      ? 'bg-[#141413] text-[#F5F4F0] border-white/10'
                      : 'bg-[#FAF9F5] text-[#141413] border-black/8'
                  }`}
                >
                  <BitsWordmark
                    logoId="inline-i"
                    fontSize={38}
                    accentColor={previewDarkIcon ? '#EB724D' : '#D45D3A'}
                  />
                </div>

                {/* Light & Dark iOS App Icon tiles */}
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-12 h-12 rounded-[13px] bg-[#FAF9F5] text-[#141413] border border-black/8 shadow-xs flex items-center justify-center">
                      <BitsLogoMark logoId="inline-i" size={32} accentColor="#D45D3A" />
                    </div>
                    <div className="w-12 h-12 rounded-[13px] bg-[#141413] text-[#F5F4F0] border border-white/10 shadow-xs flex items-center justify-center">
                      <BitsLogoMark logoId="inline-i" size={32} accentColor="#EB724D" />
                    </div>
                  </div>
                  <p className="text-[11.5px] leading-snug text-[var(--label-secondary)] flex-1">
                    {selectedConcept.tagline}
                  </p>
                </div>
              </motion.button>
            </div>
          )}

          <div className="space-y-2.5">
            <p className="text-[11px] font-bold uppercase tracking-[0.07em] text-[var(--label-tertiary)] px-1">
              Earlier Derivative Directions (12–21)
            </p>
            {renderGrid(v2Concepts)}
          </div>

          <div className="space-y-2.5">
            <p className="text-[11px] font-bold uppercase tracking-[0.07em] text-[var(--label-tertiary)] px-1">
              First Batch (01–10)
            </p>
            {renderGrid(v1Concepts)}
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
};
