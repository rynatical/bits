import React, { useCallback, useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Check, Loader2, Sparkles } from 'lucide-react';
import { bitsApi, BitsApiError } from '../api/client';
import { Avatar } from './Avatar';
import { BitsWordmark } from './BitsLogos';
import { playNfcApproachPulse, playNfcSuccessChime, playSoftTap } from '../utils/sound';
import { readWaitlistClaim, saveWaitlistClaim } from '../utils/waitlistClaim';

interface Inviter {
  id: string;
  handle: string;
  displayName: string;
  initials: string;
  avatarGradient: string;
  avatarUrl?: string;
}

interface NfcInviteViewProps {
  code: string;
  accentColor: string;
  /** Null without an account on this phone */
  myId: string | null;
  isFriend: (personId: string) => boolean;
  onProceedToSignup: (
    inviter: { code: string; inviterName: string; inviterHandle: string },
    mode: 'register' | 'login'
  ) => void;
  onConnected: (friendName: string) => void;
  onCancel: () => void;
}

interface Problem {
  text: string;
  /** The invite itself is no good. Anything else may work in a moment. */
  final: boolean;
}

const problemOf = (err: unknown): Problem => ({
  text: err instanceof Error ? err.message : 'Something went wrong. Please try again.',
  final: err instanceof BitsApiError && err.status === 404,
});

const mainButton =
  'w-full h-12 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[15px] font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-70 shadow-md';
const secondButton =
  'w-full h-12 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[14.5px] font-semibold flex items-center justify-center cursor-pointer';
const heading = 'font-display text-[22px] font-bold leading-tight text-balance [overflow-wrap:anywhere]';
const paragraph = 'text-[14px] leading-relaxed text-[var(--label-secondary)]';

const SPARK_RAYS = Array.from({ length: 12 }, (_, i) => {
  const angle = (i / 12) * Math.PI * 2;
  const dist = i % 2 === 0 ? 78 : 62;
  return {
    x: Math.cos(angle) * dist,
    y: Math.sin(angle) * dist,
    size: i % 3 === 0 ? 7 : 5,
    delay: 0.04 + (i % 4) * 0.025,
    bright: i % 2 === 0,
  };
});

/** Inviter avatar surrounded by soft breathing NameDrop-style proximity wave rings. */
const Picture: React.FC<{ inviter: Inviter }> = ({ inviter }) => (
  <div className="relative mx-auto w-24 h-24 flex items-center justify-center">
    {[0, 0.55, 1.1].map((delay) => (
      <motion.span
        key={delay}
        aria-hidden="true"
        initial={{ scale: 0.85, opacity: 0 }}
        animate={{ scale: [0.88, 1.55], opacity: [0.42, 0] }}
        transition={{ duration: 1.8, delay, repeat: Infinity, ease: [0.16, 1, 0.3, 1] }}
        className="pointer-events-none absolute inset-1 rounded-full border border-[var(--warm-accent)]/55"
      />
    ))}
    <motion.div
      initial={{ scale: 0.86, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      transition={{ type: 'spring', stiffness: 420, damping: 26 }}
      className="relative z-10"
    >
      <Avatar friend={{ ...inviter, name: inviter.displayName }} size="xl" ring />
    </motion.div>
  </div>
);

/** Satisfying Apple NameDrop-inspired shockwave, spark burst, animated ring draw & check seal. */
const NfcConnectedCeremony: React.FC<{ inviter: Inviter }> = ({ inviter }) => (
  <div data-testid="nfc-success-animation" className="py-5 space-y-4">
    <div className="relative mx-auto w-28 h-28 flex items-center justify-center">
      {/* Three staggered liquid shockwave rings */}
      {[0, 0.11, 0.22].map((delay, idx) => (
        <motion.span
          key={delay}
          aria-hidden="true"
          initial={{ scale: 0.45, opacity: 0.85 }}
          animate={{ scale: 2.4 + idx * 0.35, opacity: 0 }}
          transition={{ duration: 0.95 + idx * 0.12, delay, ease: [0.16, 1, 0.3, 1] }}
          className="pointer-events-none absolute inset-2 rounded-full border-2 border-[var(--warm-accent)]"
        />
      ))}

      {/* Warm inner radial flash */}
      <motion.span
        aria-hidden="true"
        initial={{ scale: 0.5, opacity: 0.9 }}
        animate={{ scale: 2.1, opacity: 0 }}
        transition={{ duration: 0.65, ease: 'easeOut' }}
        className="pointer-events-none absolute inset-0 rounded-full"
        style={{ background: 'radial-gradient(circle, var(--warm-accent) 0%, transparent 68%)' }}
      />

      {/* Twelve radial spark droplets */}
      {SPARK_RAYS.map((ray, i) => (
        <motion.span
          key={i}
          aria-hidden="true"
          initial={{ x: 0, y: 0, scale: 0.2, opacity: 0 }}
          animate={{ x: ray.x, y: ray.y, scale: [0.2, 1.15, 0], opacity: [0, 1, 0] }}
          transition={{ duration: 0.78, delay: ray.delay, ease: [0.16, 1, 0.3, 1] }}
          style={{ width: ray.size, height: ray.size }}
          className={`pointer-events-none absolute rounded-full ${
            ray.bright ? 'bg-[var(--warm-accent)]' : 'bg-[var(--label-primary)]/70'
          }`}
        />
      ))}

      {/* Animated SVG Matcha halo drawing tightly around the friend's avatar */}
      <svg
        aria-hidden="true"
        viewBox="0 0 112 112"
        className="pointer-events-none absolute inset-0 w-full h-full -rotate-90"
      >
        <motion.circle
          cx="56"
          cy="56"
          r="46"
          fill="none"
          stroke="var(--warm-accent)"
          strokeWidth="3.5"
          strokeLinecap="round"
          initial={{ pathLength: 0, opacity: 0.2 }}
          animate={{ pathLength: 1, opacity: 1 }}
          transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
        />
      </svg>

      {/* Avatar magnetic lock-in spring */}
      <motion.div
        initial={{ scale: 0.8 }}
        animate={{ scale: [0.8, 1.12, 1] }}
        transition={{ duration: 0.52, ease: [0.22, 1, 0.36, 1] }}
        className="relative z-10"
      >
        <Avatar friend={{ ...inviter, name: inviter.displayName }} size="xl" />
      </motion.div>

      {/* Bouncing Matcha check seal */}
      <motion.span
        initial={{ scale: 0, rotate: -35 }}
        animate={{ scale: [0, 1.22, 1], rotate: 0 }}
        transition={{ type: 'spring', stiffness: 520, damping: 22, delay: 0.14 }}
        className="absolute bottom-1 right-1 z-20 w-8 h-8 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] border-2 border-[var(--bg-card)] shadow-lg flex items-center justify-center"
      >
        <Check className="w-4.5 h-4.5 stroke-[3]" />
      </motion.span>
    </div>

    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: 'spring', stiffness: 420, damping: 30, delay: 0.16 }}
      className="space-y-1.5"
    >
      <h2 className={heading}>You and {inviter.displayName} are friends now</h2>
      <p className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] text-[12px] font-bold">
        <Sparkles className="w-3.5 h-3.5" />
        <span>Added to your circle</span>
      </p>
    </motion.div>
  </div>
);

/** For people on an iPhone who would rather have an app from the App Store. Nobody needs this to get in. */
const IphoneAppNews: React.FC<{ code: string; inviter: Inviter }> = ({ code, inviter }) => {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedFor, setSavedFor] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await bitsApi.joinWaitlist({
        appleIdEmail: email.trim().toLowerCase(),
        deviceType: 'ios',
        inviteCode: code,
        waitlistClaimToken: readWaitlistClaim()?.claimToken,
      });
      // Creating an account later on this phone connects them with whoever invited them
      saveWaitlistClaim({
        claimToken: res.claimToken,
        appleIdEmail: res.appleIdEmail,
        inviterName: res.tappedInBy?.displayName ?? inviter.displayName,
        inviterHandle: res.tappedInBy?.handle ?? inviter.handle,
      });
      setSavedFor(res.appleIdEmail);
    } catch (err: unknown) {
      setError(problemOf(err).text);
    } finally {
      setBusy(false);
    }
  };

  if (savedFor) {
    return (
      <p role="status" className="text-[13px] leading-relaxed text-[var(--label-secondary)] [overflow-wrap:anywhere]">
        We&apos;ll write to {savedFor} when there is an iPhone app.
      </p>
    );
  }
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => {
          playSoftTap();
          setOpen(true);
        }}
        className="tap-area text-[13px] font-semibold text-[var(--label-secondary)] cursor-pointer"
      >
        Tell me when there is an iPhone app
      </button>
    );
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-2.5 text-left">
      <label className="block space-y-1.5">
        <span className="block px-1 text-[12.5px] font-semibold text-[var(--label-secondary)]">Your email</span>
        <input
          type="email"
          required
          autoFocus
          autoComplete="email"
          autoCapitalize="none"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="w-full h-11 px-3.5 rounded-[14px] bg-[var(--bg-secondary)] text-[16px] text-[var(--label-primary)] outline-none"
        />
      </label>
      <p className="px-1 text-[12.5px] leading-snug text-[var(--label-secondary)]">
        Only for news about the iPhone app. You don&apos;t need it to use bits.
      </p>
      {error && <p className="px-1 text-[13px] font-medium text-[var(--danger)]">{error}</p>}
      <button type="submit" disabled={busy} className={secondButton}>
        {busy ? 'One moment…' : 'Tell me'}
      </button>
    </form>
  );
};

/** What an invite link (`/connect/:code`) opens, however it got to the phone: a scanned code, a message or an NFC tag. */
export const NfcInviteView: React.FC<NfcInviteViewProps> = ({
  code,
  accentColor,
  myId,
  isFriend,
  onProceedToSignup,
  onConnected,
  onCancel,
}) => {
  const [inviter, setInviter] = useState<Inviter | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [accepting, setAccepting] = useState(false);
  const [done, setDone] = useState(false);

  const load = useCallback(() => {
    let current = true;
    setProblem(null);
    bitsApi
      .previewNfcInvite(code)
      .then((res) => {
        if (!current) return;
        setInviter(res.inviter);
        playNfcApproachPulse();
      })
      .catch((err: unknown) => current && setProblem(problemOf(err)));
    return () => {
      current = false;
    };
  }, [code]);
  useEffect(load, [load]);

  const handleAccept = async () => {
    if (!inviter) return;
    setProblem(null);
    setAccepting(true);
    try {
      await bitsApi.acceptNfcInvite(code);
      playNfcSuccessChime();
      setDone(true);
      window.setTimeout(() => onConnected(inviter.displayName), 1250);
    } catch (err: unknown) {
      setProblem(problemOf(err));
      setAccepting(false);
    }
  };

  const signUp = (mode: 'register' | 'login') => {
    playSoftTap();
    onProceedToSignup({ code, inviterName: inviter!.displayName, inviterHandle: inviter!.handle }, mode);
  };

  const goToBits = (
    <button type="button" onClick={onCancel} className={secondButton}>
      Go to bits
    </button>
  );
  const isOwn = inviter !== null && inviter.id === myId;
  const isOver = problem?.final || isOwn || (inviter !== null && myId !== null && isFriend(inviter.id) && !done);

  return (
    <div className="relative h-full w-full overflow-y-auto no-scrollbar bg-[var(--bg-grouped)] text-[var(--label-primary)] px-5 py-8 safe-top safe-bottom flex flex-col items-center justify-between gap-6 text-center">
      {/* Top-edge Apple NameDrop-style liquid light bloom */}
      <motion.div
        data-testid="nfc-top-bloom"
        aria-hidden="true"
        initial={{ scaleY: 0.2, opacity: 0 }}
        animate={
          done
            ? { scaleY: [0.9, 1.55, 1.1], opacity: [0.45, 0.85, 0.25] }
            : { scaleY: [0.55, 1, 0.85], opacity: [0, 0.45, 0.28] }
        }
        transition={{ duration: done ? 0.85 : 1.1, ease: [0.16, 1, 0.3, 1] }}
        className="pointer-events-none fixed inset-x-0 top-0 h-[280px] origin-top blur-2xl"
        style={{
          background:
            'radial-gradient(ellipse 85% 90% at 50% -10%, var(--warm-accent) 0%, transparent 72%)',
        }}
      />

      <div className="relative z-10">
        <BitsWordmark fontSize={28} accentColor={accentColor} />
      </div>

      <motion.div
        initial={{ opacity: 0, y: 20, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: 'spring', stiffness: 380, damping: 30 }}
        className="relative z-10 w-full max-w-[360px] ios-card rounded-[30px] p-6 space-y-5 overflow-hidden"
      >
        {problem?.final ? (
          <>
            <div className="space-y-2">
              <h2 className={heading}>This invite doesn&apos;t work</h2>
              <p className={paragraph}>{problem.text}</p>
            </div>
            {goToBits}
          </>
        ) : !inviter ? (
          problem ? (
            <>
              <div className="space-y-2">
                <h2 className={heading}>Couldn&apos;t open the invite</h2>
                <p className={paragraph}>{problem.text}</p>
              </div>
              <button type="button" onClick={load} className={mainButton}>
                Try again
              </button>
            </>
          ) : (
            <div className="py-8 flex flex-col items-center gap-3 text-[var(--label-secondary)]">
              <Loader2 className="w-6 h-6 animate-spin text-[var(--warm-accent)]" />
              <span className="text-[13.5px]">Opening the invite…</span>
            </div>
          )
        ) : done ? (
          <NfcConnectedCeremony inviter={inviter} />
        ) : isOwn ? (
          <>
            <div className="space-y-2">
              <h2 className={heading}>This is your own invite</h2>
              <p className={paragraph}>Let a friend open it on their phone, and the two of you are connected.</p>
            </div>
            {goToBits}
          </>
        ) : isOver ? (
          <>
            <Picture inviter={inviter} />
            <h2 className={heading}>You and {inviter.displayName} are already friends</h2>
            {goToBits}
          </>
        ) : myId !== null ? (
          <>
            <Picture inviter={inviter} />
            <div className="space-y-2">
              <h2 className={heading}>{inviter.displayName} wants to be friends on bits</h2>
              <p className={paragraph}>Friends see each other&apos;s posts. Nobody else does.</p>
            </div>
            {problem && <p className="text-[13.5px] font-medium text-[var(--danger)]">{problem.text}</p>}
            <motion.button
              type="button"
              disabled={accepting}
              whileTap={{ scale: 0.96 }}
              onClick={() => void handleAccept()}
              className={mainButton}
            >
              {accepting && <Loader2 className="w-4 h-4 shrink-0 animate-spin" />}
              <span className="truncate px-4">Add {inviter.displayName}</span>
            </motion.button>
          </>
        ) : (
          <>
            <Picture inviter={inviter} />
            <div className="space-y-2">
              <h2 className={heading}>{inviter.displayName} invited you to bits</h2>
              <p className={paragraph}>
                Photos, videos and thoughts, only between friends. All you need is a name and a password.
              </p>
            </div>
            <div className="space-y-2.5">
              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={() => signUp('register')}
                className={mainButton}
              >
                Create account
              </motion.button>
              <button type="button" onClick={() => signUp('login')} className={secondButton}>
                I already have an account
              </button>
            </div>
            {/iPhone/.test(navigator.userAgent) && <IphoneAppNews code={code} inviter={inviter} />}
          </>
        )}
      </motion.div>

      <div className="relative z-10">
        {isOver || done ? (
          <span />
        ) : (
          <button
            type="button"
            onClick={onCancel}
            className="tap-area text-[13px] font-semibold text-[var(--label-secondary)] cursor-pointer"
          >
            Not now
          </button>
        )}
      </div>
    </div>
  );
};
