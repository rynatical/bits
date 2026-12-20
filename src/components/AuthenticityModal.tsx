import React from 'react';
import { motion } from 'framer-motion';
import { Camera, Loader2, ShieldAlert, ShieldCheck } from 'lucide-react';

export interface AuthenticityModalState {
  phase: 'checking' | 'failed';
  reason?: string;
}

interface AuthenticityModalProps {
  state: AuthenticityModalState;
  onDismiss: () => void;
}

/**
 * Silent Background Authenticity Verifier Modal:
 * - Posts NEVER show a cluttered "Verified" badge on the feed.
 * - While checking a capture/import, shows a brief clean explainer of what Bits verifies & why.
 * - If verification fails (screenshot, saved meme, stripped web download), shows a clear popup explaining why.
 */
export const AuthenticityModal: React.FC<AuthenticityModalProps> = ({ state, onDismiss }) => {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={state.phase === 'failed' ? onDismiss : undefined}
      className="absolute inset-0 z-[75] bg-black/72 backdrop-blur-md flex items-center justify-center p-5"
    >
      <motion.div
        initial={{ scale: 0.94, opacity: 0, y: 8 }}
        animate={{ scale: 1, opacity: 1, y: 0 }}
        exit={{ scale: 0.94, opacity: 0, y: 8 }}
        transition={{ type: 'spring', stiffness: 420, damping: 32 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[330px] rounded-[28px] bg-[var(--bg-card)] border border-[var(--separator)] p-6 text-center shadow-2xl space-y-4"
      >
        {state.phase === 'checking' ? (
          <>
            <div className="w-13 h-13 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center mx-auto">
              <Loader2 className="w-6 h-6 animate-spin" />
            </div>
            <div className="space-y-1.5">
              <h3 className="font-display text-[18px] font-bold text-[var(--label-primary)]">
                Checking capture authenticity
              </h3>
              <p className="text-[13px] leading-relaxed text-[var(--label-secondary)]">
                bits quietly verifies camera EXIF / QuickTime metadata or a bits export signature on
                your device so your circle stays 100% real moments — never screenshots or reposted
                memes.
              </p>
            </div>
            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--bg-secondary)] text-[11px] font-medium text-[var(--label-secondary)]">
              <ShieldCheck className="w-3.5 h-3.5 text-[var(--warm-accent)]" />
              <span>Processed locally before upload</span>
            </div>
          </>
        ) : (
          <>
            <div className="w-13 h-13 rounded-full bg-[#ef4444]/15 text-[#f87171] flex items-center justify-center mx-auto">
              <ShieldAlert className="w-6 h-6" />
            </div>
            <div className="space-y-1.5">
              <h3 className="font-display text-[18px] font-bold text-[var(--label-primary)]">
                Capture couldn&apos;t be verified
              </h3>
              <p className="text-[13px] leading-relaxed text-[var(--label-secondary)]">
                {state.reason ??
                  'This file is missing authentic phone camera metadata or a bits export signature. Screenshots and downloaded web images cannot be posted.'}
              </p>
            </div>
            <div className="rounded-[16px] bg-[var(--bg-secondary)] p-3 text-left text-[12px] text-[var(--label-secondary)] flex items-start gap-2">
              <Camera className="w-4 h-4 text-[var(--warm-accent)] shrink-0 mt-0.5" />
              <span>
                Take a photo or video directly with your camera, or import an untouched file from
                your phone camera or bits Video Studio.
              </span>
            </div>
            <motion.button
              type="button"
              whileTap={{ scale: 0.96 }}
              onClick={onDismiss}
              className="w-full h-11 rounded-full bg-[var(--accent)] text-[var(--accent-fg)] text-[14px] font-semibold cursor-pointer"
            >
              Got it
            </motion.button>
          </>
        )}
      </motion.div>
    </motion.div>
  );
};
