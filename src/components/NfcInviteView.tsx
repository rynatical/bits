import React, { useCallback, useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { bitsApi, BitsApiError } from '../api/client';
import { BitsWordmark } from './BitsLogos';
import { playNfcSuccessChime, playSoftTap } from '../utils/sound';
import { readWaitlistClaim, saveWaitlistClaim } from '../utils/waitlistClaim';

interface Inviter {
  id: string;
  handle: string;
  displayName: string;
  initials: string;
  avatarGradient: string;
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
  'w-full h-12 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[15px] font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-70';
const secondButton =
  'w-full h-12 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[14.5px] font-semibold flex items-center justify-center cursor-pointer';
const heading = 'font-display text-[22px] font-bold leading-tight text-balance [overflow-wrap:anywhere]';
const paragraph = 'text-[14px] leading-relaxed text-[var(--label-secondary)]';

const Avatar: React.FC<{ inviter: Inviter }> = ({ inviter }) => (
  <span
    className="w-20 h-20 mx-auto rounded-full flex items-center justify-center text-[24px] font-bold text-white shadow-lg"
    style={{ background: inviter.avatarGradient }}
    aria-hidden
  >
    {inviter.initials}
  </span>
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
      .then((res) => current && setInviter(res.inviter))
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
      window.setTimeout(() => onConnected(inviter.displayName), 900);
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
    <div className="h-full w-full overflow-y-auto no-scrollbar bg-[var(--bg-grouped)] text-[var(--label-primary)] px-5 py-8 safe-top safe-bottom flex flex-col items-center justify-between gap-6 text-center">
      <BitsWordmark fontSize={28} accentColor={accentColor} />

      <div className="w-full max-w-[360px] ios-card rounded-[30px] p-6 space-y-5">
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
          <div className="py-4 space-y-3">
            <CheckCircle2 className="w-12 h-12 mx-auto text-[var(--warm-accent)]" aria-hidden />
            <h2 className={heading}>You and {inviter.displayName} are friends now</h2>
          </div>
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
            <Avatar inviter={inviter} />
            <h2 className={heading}>You and {inviter.displayName} are already friends</h2>
            {goToBits}
          </>
        ) : myId !== null ? (
          <>
            <Avatar inviter={inviter} />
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
            <Avatar inviter={inviter} />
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
      </div>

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
  );
};
