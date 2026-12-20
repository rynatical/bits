import React, { useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  ArrowLeft,
  Check,
  Copy,
  KeyRound,
  Loader2,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import { ApiUser, bitsApi, BitsApiError } from '../api/client';
import { BitsWordmark } from './BitsLogos';
import { ErrorNote } from './ConfirmDialog';
import { CharactersLeft } from './FormParts';
import { isUnclear, pause, sendAgainIfUnclear, useAttemptId } from '../utils/attempt';
import { useBackLayer } from '../utils/backStack';
import { plainError } from '../utils/plainError';
import { playSoftTap } from '../utils/sound';
import { isTooLong, TEXT_LIMITS } from '../utils/textLimits';
import { codeIsSaved, CodeTrouble, noteCodeTrouble } from '../utils/unsavedCode';
import { clearWaitlistClaim, readWaitlistClaim } from '../utils/waitlistClaim';

type AuthScreenMode = 'login' | 'register' | 'recover';

interface AuthViewProps {
  initialMode?: AuthScreenMode;
  accentColor: string;
  /** A new server has no accounts: its first one needs no invite. */
  firstAccount?: boolean;
  inviteContext?: {
    code: string;
    inviterName: string;
    inviterHandle: string;
  } | null;
  onBackToLanding?: () => void;
  /** Loads what they have and goes into the app. Rejects when that did not work. */
  onAuthComplete: (user: ApiUser, connectedWith?: ConnectedWith) => void | Promise<void>;
}

type ConnectedWith = { id: string; handle: string; displayName: string } | null;

/**
 * Production Auth Flow:
 * - Sign Up (invited people only) -> Displays one-time Recovery Code to save in Notes
 * - Sign In -> Handle + Password
 * - Forgot Password -> Handle + saved Recovery Code -> resets password & rotates to fresh code
 * - Invite Banner -> connected with the person who sent the invite right after signing up or in
 */
export const AuthView: React.FC<AuthViewProps> = ({
  initialMode = 'login',
  accentColor,
  firstAccount = false,
  inviteContext,
  onBackToLanding,
  onAuthComplete,
}) => {
  const [savedWaitlist] = useState(readWaitlistClaim);
  const canCreateAccount = Boolean(inviteContext || savedWaitlist || firstAccount);
  const [mode, setMode] = useState<AuthScreenMode>(() => {
    return initialMode === 'register' && !canCreateAccount ? 'login' : initialMode;
  });
  const [handle, setHandle] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [recoveryCodeInput, setRecoveryCodeInput] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // One-time Recovery Code save step (after register or recover)
  const [pendingRecovery, setPendingRecovery] = useState<{
    code: string;
    user: ApiUser;
    connectedWith?: ConnectedWith;
    isRotated?: boolean;
  } | null>(null);
  const invitedBy = inviteContext?.inviterName ?? (mode === 'register' ? savedWaitlist?.inviterName : undefined);
  const nameTooLong = mode === 'register' && isTooLong(displayName, TEXT_LIMITS.name);

  const [copiedCode, setCopiedCode] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [savedChecked, setSavedChecked] = useState(false);
  // It is shown once, so nothing but "Continue" leads away from it
  useBackLayer(() => {}, { open: pendingRecovery !== null });

  const attemptId = useAttemptId();
  /** It was sent and nobody knows whether it was done. Only the very same again can find out. */
  const [unsure, setUnsure] = useState(false);
  /** Signed in already, with only the circle still to load */
  const signedIn = useRef<{ as: string; user: ApiUser; connectedWith?: ConnectedWith } | null>(null);
  const [halfway, setHalfway] = useState(false);
  const beUnsure = (trouble: CodeTrouble) => {
    setUnsure(true);
    noteCodeTrouble(handle, trouble); // in case they give up here and sign in some day
  };

  const showError = (err: unknown) => setError(err instanceof BitsApiError ? err.message : plainError(err));
  const enter = async (user: ApiUser, connectedWith?: ConnectedWith) => {
    signedIn.current = { as: JSON.stringify([handle, password, newPassword]), user, connectedWith };
    try {
      await onAuthComplete(user, connectedWith);
    } catch (err) {
      setHalfway(true);
      setError(`You're signed in, but your circle could not be loaded. ${plainError(err)}`);
    }
  };

  const resetPassword = async () => {
    /** The code works only once, so whether it was used shows in whether the new password does. */
    const signInWithIt = () =>
      bitsApi.login({ handle, password: newPassword }).catch((err: unknown) => {
        if (err instanceof BitsApiError && err.status === 401) return null;
        throw err;
      });
    const enterWithoutCode = (user: ApiUser) => {
      noteCodeTrouble(user.handle, 'missing');
      return enter(user);
    };
    if (unsure) {
      const done = await signInWithIt();
      setUnsure(false);
      if (done) return enterWithoutCode(done.user);
    }
    try {
      const res = await bitsApi.recover({ handle, recoveryCode: recoveryCodeInput, newPassword });
      noteCodeTrouble(res.user.handle, 'missing');
      setPendingRecovery({ code: res.recoveryCode, user: res.user, isRotated: true });
    } catch (err) {
      if (!isUnclear(err)) throw err;
      beUnsure('unsure');
      await pause(1000);
      const done = await signInWithIt();
      setUnsure(false);
      if (!done) return showError(err);
      await enterWithoutCode(done.user);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const before = signedIn.current;
      if (before && before.as === JSON.stringify([handle, password, newPassword])) {
        await enter(before.user, before.connectedWith);
      } else if (mode === 'register') {
        const form = {
          handle,
          displayName,
          password,
          inviteCode: inviteContext?.code,
          waitlistClaimToken: savedWaitlist?.claimToken,
        };
        const res = await sendAgainIfUnclear(() => bitsApi.register({ ...form, attemptId: attemptId(form) }));
        clearWaitlistClaim();
        noteCodeTrouble(res.user.handle, 'missing');
        setPendingRecovery({
          code: res.recoveryCode,
          user: res.user,
          connectedWith: res.connectedWith,
        });
      } else if (mode === 'login') {
        const res = await bitsApi.login({
          handle,
          password,
          inviteCode: inviteContext?.code,
        });
        await enter(res.user, res.connectedWith);
      } else {
        await resetPassword();
      }
    } catch (err: unknown) {
      if (mode === 'register') {
        if (isUnclear(err)) beUnsure('missing');
        else setUnsure(false);
      }
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleCopyRecovery = async () => {
    if (!pendingRecovery) return;
    playSoftTap();
    try {
      await navigator.clipboard.writeText(
        `bits recovery code (@${pendingRecovery.user.handle}): ${pendingRecovery.code}`
      );
      setCopiedCode(true);
    } catch {
      setCopyFailed(true);
    }
  };

  // STEP 2: One-Time Recovery Code Save Screen (save in Notes!)
  if (pendingRecovery) {
    return (
      <div className="h-full w-full overflow-y-auto no-scrollbar bg-[var(--bg-grouped)] text-[var(--label-primary)] px-6 py-10 safe-top safe-bottom flex flex-col justify-between gap-6">
        <div className="space-y-5">
          <div className="w-13 h-13 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center">
            <KeyRound className="w-6 h-6" />
          </div>

          <div className="space-y-1.5">
            <h1 className="font-display text-[24px] font-bold tracking-[-0.03em]">
              {pendingRecovery.isRotated
                ? 'Save your new recovery code'
                : 'Save your recovery code in Notes'}
            </h1>
            <p className="text-[14px] leading-relaxed text-[var(--label-secondary)]">
              Your account has no email address and no phone number. If you ever forget your password, this code is
              the <strong>only</strong> way back in. It is shown only once.
            </p>
          </div>

          {pendingRecovery.connectedWith && (
            <div className="rounded-[18px] bg-[var(--warm-tint)] border border-[var(--warm-accent)]/35 p-3.5 flex items-center gap-2.5 text-[13px] font-semibold">
              <UserCheck className="w-4 h-4 text-[var(--warm-accent)] shrink-0" />
              <span>{`You and ${pendingRecovery.connectedWith.displayName} are friends now.`}</span>
            </div>
          )}

          <div className="ios-card rounded-[24px] p-5 space-y-3.5 text-center">
            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--label-tertiary)]">
              Account Recovery Code (@{pendingRecovery.user.handle})
            </p>
            <div
              data-testid="recovery-code-display"
              className="font-mono text-[17px] font-bold tracking-[0.06em] py-3 px-2 rounded-[14px] bg-[var(--bg-secondary)] text-[var(--warm-accent)] select-all [overflow-wrap:anywhere]"
            >
              {pendingRecovery.code}
            </div>
            <motion.button
              type="button"
              whileTap={{ scale: 0.96 }}
              onClick={handleCopyRecovery}
              className="w-full h-10 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[13px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {copiedCode ? (
                <>
                  <Check className="w-4 h-4 text-[var(--warm-accent)]" />
                  <span>Copied. Paste it into your Notes app</span>
                </>
              ) : (
                <>
                  <Copy className="w-4 h-4" />
                  <span>Copy Code for Notes</span>
                </>
              )}
            </motion.button>
            {copyFailed && (
              <p className="text-[12px] text-[var(--label-secondary)]">
                Copying isn&apos;t possible here. Press and hold the code, or write it down.
              </p>
            )}
          </div>

          <label className="flex items-start gap-2.5 text-[13px] text-[var(--label-secondary)] cursor-pointer select-none px-1">
            <input
              type="checkbox"
              checked={savedChecked}
              onChange={(e) => setSavedChecked(e.target.checked)}
              className="mt-1 accent-[var(--warm-accent)] w-4 h-4"
            />
            <span>I saved this recovery code somewhere safe (like Apple Notes or Google Keep).</span>
          </label>
        </div>

        {error && <ErrorNote>{error}</ErrorNote>}
        <motion.button
          type="button"
          disabled={!savedChecked || busy}
          whileTap={savedChecked ? { scale: 0.97 } : undefined}
          onClick={async () => {
            codeIsSaved();
            setError(null);
            setBusy(true);
            await enter(pendingRecovery.user, pendingRecovery.connectedWith);
            setBusy(false);
          }}
          className={`w-full h-12 rounded-full text-[15px] font-bold transition-colors ${
            savedChecked
              ? 'bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] cursor-pointer shadow-md'
              : 'bg-[var(--bg-secondary)] text-[var(--label-tertiary)] cursor-not-allowed'
          }`}
        >
          {busy ? 'One moment…' : 'Continue to bits'}
        </motion.button>
      </div>
    );
  }

  return (
    <div className="h-full w-full overflow-y-auto no-scrollbar bg-[var(--bg-grouped)] text-[var(--label-primary)] px-6 py-8 safe-top safe-bottom flex flex-col justify-between gap-6">
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          {onBackToLanding ? (
            <button
              type="button"
              onClick={onBackToLanding}
              className="tap-area h-9 px-3 rounded-full bg-[var(--bg-secondary)] text-[13px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>{inviteContext ? 'Back' : 'Install Guide'}</span>
            </button>
          ) : (
            <div />
          )}
          <BitsWordmark fontSize={26} accentColor={accentColor} />
          <div className="w-16" />
        </div>

        {/* Invite or saved waitlist banner */}
        {invitedBy && (
          <div className="ios-card rounded-[22px] p-4 border-[var(--warm-accent)]/40 bg-[var(--warm-tint)] flex items-start gap-3">
            <span className="w-10 h-10 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] flex items-center justify-center shrink-0">
              <UserPlus className="w-5 h-5" />
            </span>
            <div className="min-w-0">
              <p className="text-[14px] font-bold">
                {invitedBy} invited you
              </p>
              <p className="text-[12.5px] text-[var(--label-secondary)] leading-snug mt-0.5">
                {mode === 'register'
                  ? `You and ${invitedBy} are friends as soon as your account is ready.`
                  : mode === 'login'
                    ? `Sign in, and you and ${invitedBy} are friends right away.`
                    : `First the new password. Then you can add ${invitedBy}.`}
              </p>
            </div>
          </div>
        )}

        {/* Mode Switcher */}
        <div
          className={`grid ${canCreateAccount ? 'grid-cols-3' : 'grid-cols-2'} p-1 rounded-[14px] bg-[var(--bg-secondary)]`}
        >
          {(
            [
              { id: 'login', label: 'Sign In' },
              ...(canCreateAccount ? [{ id: 'register', label: 'Create' } as const] : []),
              { id: 'recover', label: 'Forgot password' },
            ] satisfies { id: AuthScreenMode; label: string }[]
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                playSoftTap();
                setMode(tab.id);
                setError(null);
                setUnsure(false);
                setHalfway(false);
              }}
              className={`tap-area py-1.5 rounded-[10px] text-[12.5px] font-semibold cursor-pointer transition-colors ${
                mode === tab.id
                  ? 'bg-[var(--bg-card)] text-[var(--label-primary)] shadow-2xs'
                  : 'text-[var(--label-secondary)]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit} className="ios-card rounded-[24px] p-5 space-y-3.5">
          <label className="block">
            <span className="text-[11.5px] font-semibold text-[var(--label-secondary)] block mb-1">Handle</span>
            <input
              type="text"
              required
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="username"
              readOnly={unsure || busy}
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
              placeholder="yourname"
              className="w-full h-11 px-3.5 rounded-[14px] bg-[var(--bg-secondary)] text-[16px] text-[var(--label-primary)] outline-none"
            />
          </label>

          {mode === 'register' && (
            <div className="space-y-1">
              <label className="block">
                <span className="text-[11.5px] font-semibold text-[var(--label-secondary)] block mb-1">Display Name</span>
                <input
                  type="text"
                  required
                  autoComplete="name"
                  readOnly={unsure || busy}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Your name"
                  className="w-full h-11 px-3.5 rounded-[14px] bg-[var(--bg-secondary)] text-[16px] text-[var(--label-primary)] outline-none"
                />
              </label>
              <CharactersLeft text={displayName} max={TEXT_LIMITS.name} />
            </div>
          )}

          {mode !== 'recover' && (
            <label className="block">
              <span className="text-[11.5px] font-semibold text-[var(--label-secondary)] block mb-1">Password</span>
              <input
                type="password"
                required
                minLength={8}
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                readOnly={unsure || busy}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'register' ? 'At least 8 characters' : 'Your password'}
                className="w-full h-11 px-3.5 rounded-[14px] bg-[var(--bg-secondary)] text-[16px] text-[var(--label-primary)] outline-none"
              />
            </label>
          )}

          {mode === 'recover' && (
            <>
              <p className="text-[13px] leading-relaxed text-[var(--label-secondary)]">
                Your other devices are signed out, and invite links you have shared stop working, also for people
                who are waiting to join with one. You get a new recovery code.
              </p>
              <label className="block">
                <span className="text-[11.5px] font-semibold text-[var(--label-secondary)] block mb-1">Saved Recovery Code (from Notes)</span>
                <input
                  type="text"
                  required
                  readOnly={unsure || busy}
                  value={recoveryCodeInput}
                  onChange={(e) => setRecoveryCodeInput(e.target.value)}
                  placeholder="BITS-XXXX-XXXX-XXXX-XXXX"
                  className="w-full h-11 px-3.5 rounded-[14px] bg-[var(--bg-secondary)] font-mono text-[16px] text-[var(--label-primary)] outline-none"
                />
              </label>
              <label className="block">
                <span className="text-[11.5px] font-semibold text-[var(--label-secondary)] block mb-1">New Password</span>
                <input
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  readOnly={unsure || busy}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="New password (8+ chars)"
                  className="w-full h-11 px-3.5 rounded-[14px] bg-[var(--bg-secondary)] text-[16px] text-[var(--label-primary)] outline-none"
                />
              </label>
            </>
          )}

          {error && (
            <ErrorNote>
              {error}
              {unsure &&
                (mode === 'register'
                  ? ' Your account may already be there: trying again finds out.'
                  : ' Your password may already be the new one: trying again finds out.')}
            </ErrorNote>
          )}

          <motion.button
            type="submit"
            disabled={busy || nameTooLong}
            whileTap={{ scale: 0.97 }}
            className="w-full h-11 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[14.5px] font-bold flex items-center justify-center gap-2 cursor-pointer shadow-sm"
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>
              {unsure || (halfway && error)
                ? 'Try again'
                : mode === 'register'
                  ? 'Create Account & Get Recovery Code'
                  : mode === 'login'
                    ? 'Sign In'
                    : 'Reset Password & Get New Code'}
            </span>
          </motion.button>
        </form>

        {!canCreateAccount && (
          <p className="text-[12.5px] text-[var(--label-secondary)] text-center">
            New here? bits is invite-only: ask a friend for their invite.
          </p>
        )}
      </div>
    </div>
  );
};
