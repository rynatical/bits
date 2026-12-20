import React from 'react';
import { motion } from 'framer-motion';
import { ArrowRight, Download, Lock, Nfc, Share, Shield, Smartphone } from 'lucide-react';
import { BitsWordmark } from './BitsLogos';
import { isIosDevice } from '../utils/pushClient';

interface LandingPageProps {
  accentColor: string;
  /** Signup is invite-only: true on a phone that was invited earlier, or on a new server. */
  canCreateAccount?: boolean;
  onGetStarted: () => void;
  onSignIn: () => void;
}

/**
 * Mobile-first Install & Onboarding Landing Page (/welcome).
 * Explains how to install Bits on iPhone (Share -> Add to Home Screen) & Android (Install App)
 * so Web Push notifications and full-screen standalone mode work seamlessly.
 */
export const LandingPage: React.FC<LandingPageProps> = ({
  accentColor,
  canCreateAccount = false,
  onGetStarted,
  onSignIn,
}) => {
  const ios = isIosDevice();

  return (
    <div className="h-full w-full overflow-y-auto no-scrollbar bg-[var(--bg-grouped)] text-[var(--label-primary)] px-6 pt-12 pb-10 safe-top safe-bottom flex flex-col justify-between gap-8">
      <div className="space-y-6">
        {/* Hero Brand Lockup */}
        <div className="space-y-3">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] text-[11.5px] font-semibold">
            <span className="w-1.5 h-1.5 rounded-full bg-current" />
            Close friends only · Mobile web app
          </div>

          <div className="pt-1">
            <BitsWordmark logoId="inline-i" fontSize={44} accentColor={accentColor} />
          </div>

          <h1 className="font-display text-[26px] font-bold leading-[1.2] tracking-[-0.03em]">
            A calm supplement to daily life — not an app trying to steal hours of it.
          </h1>
          <p className="text-[14.5px] leading-relaxed text-[var(--label-secondary)]">
            No likes, no public followers, no infinite algorithm. Connect with real friends
            in person, catch up in two minutes, and put your phone back down.
          </p>
        </div>

        {/* How to Get the App (iPhone + Android Home Screen PWA) */}
        <div className="ios-card rounded-[24px] p-4 space-y-3.5">
          <div className="flex items-center gap-2 text-[13px] font-bold text-[var(--label-primary)]">
            <Smartphone className="w-4 h-4 text-[var(--warm-accent)]" />
            <span>How to get bits on your phone</span>
          </div>

          <div className="space-y-2.5 text-[13px] text-[var(--label-secondary)]">
            <div
              className={`rounded-[16px] p-3 border ${
                ios
                  ? 'bg-[var(--warm-tint)] border-[var(--warm-accent)]/35 text-[var(--label-primary)]'
                  : 'bg-[var(--bg-secondary)] border-[var(--separator)]'
              }`}
            >
              <div className="flex items-center gap-2 font-semibold text-[13px] text-[var(--label-primary)]">
                <Share className="w-3.5 h-3.5 text-[var(--warm-accent)]" />
                <span>iPhone (Safari)</span>
              </div>
              <p className="mt-1 leading-snug text-[12.5px] text-[var(--label-secondary)]">
                Tap the Safari <strong>Share</strong> button at the bottom, choose{' '}
                <strong>Add to Home Screen</strong>, then open <strong>bits</strong> from your
                Home Screen for full screen and notifications.
              </p>
            </div>

            <div
              className={`rounded-[16px] p-3 border ${
                !ios
                  ? 'bg-[var(--warm-tint)] border-[var(--warm-accent)]/35 text-[var(--label-primary)]'
                  : 'bg-[var(--bg-secondary)] border-[var(--separator)]'
              }`}
            >
              <div className="flex items-center gap-2 font-semibold text-[13px] text-[var(--label-primary)]">
                <Download className="w-3.5 h-3.5 text-[var(--warm-accent)]" />
                <span>Android (Chrome)</span>
              </div>
              <p className="mt-1 leading-snug text-[12.5px] text-[var(--label-secondary)]">
                Tap Chrome&apos;s menu (<strong>⋮</strong>) → <strong>Install app</strong> (or{' '}
                <strong>Add to Home screen</strong>) for full screen and notifications.
              </p>
            </div>
          </div>
        </div>

        {/* Core Pillars */}
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="ios-card rounded-[18px] p-3 space-y-1">
            <Nfc className="w-4 h-4 text-[var(--warm-accent)] mx-auto" />
            <p className="text-[11.5px] font-semibold">In-person NFC</p>
          </div>
          <div className="ios-card rounded-[18px] p-3 space-y-1">
            <Lock className="w-4 h-4 text-[var(--warm-accent)] mx-auto" />
            <p className="text-[11.5px] font-semibold">Invite only</p>
          </div>
          <div className="ios-card rounded-[18px] p-3 space-y-1">
            <Shield className="w-4 h-4 text-[var(--warm-accent)] mx-auto" />
            <p className="text-[11.5px] font-semibold">Real Captures</p>
          </div>
        </div>
      </div>

      {/* Primary CTAs */}
      <div className="space-y-2.5 pt-2">
        {canCreateAccount ? (
          <>
            <motion.button
              type="button"
              whileTap={{ scale: 0.97 }}
              onClick={onGetStarted}
              className="w-full h-12 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[15px] font-bold flex items-center justify-center gap-2 cursor-pointer shadow-md"
            >
              <span>Create Account</span>
              <ArrowRight className="w-4 h-4" />
            </motion.button>

            <motion.button
              type="button"
              whileTap={{ scale: 0.97 }}
              onClick={onSignIn}
              className="w-full h-11 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[14px] font-semibold cursor-pointer"
            >
              I already have an account · Sign In
            </motion.button>
          </>
        ) : (
          <>
            <motion.button
              type="button"
              whileTap={{ scale: 0.97 }}
              onClick={onSignIn}
              className="w-full h-12 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[15px] font-bold flex items-center justify-center gap-2 cursor-pointer shadow-md"
            >
              <span>Sign In</span>
              <ArrowRight className="w-4 h-4" />
            </motion.button>
            <p className="text-[12.5px] text-[var(--label-secondary)] text-center">
              New here? bits is invite-only: ask a friend for their invite.
            </p>
          </>
        )}
      </div>
    </div>
  );
};
