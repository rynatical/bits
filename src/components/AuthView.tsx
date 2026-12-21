import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  ArrowLeft,
  Bell,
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
import { inTime, sendAgainIfUnclear, useAttemptId, useFindOut, useRequest } from '../utils/attempt';
import { useBackLayer } from '../utils/backStack';
import { plainError } from '../utils/plainError';
import {
  checkPushGate,
  clearNotificationPromptDismissed,
  clearRegistrationNeedsPush,
  enablePushWithGesture,
  markRegistrationNeedsPush,
  RegistrationPushResult,
} from '../utils/pushClient';
import { cleanRecoveryCode } from '../utils/recoveryCode';
import { playSoftTap } from '../utils/sound';
import { isTooLong, TEXT_LIMITS } from '../utils/textLimits';
import { codeIsSaved, noteCodeTrouble } from '../utils/unsavedCode';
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
  /** Why somebody who was signed in has to do that again */
  note?: string | null;
  onBackToLanding?: () => void;
  onModeChange?: (mode: AuthScreenMode) => void;
  /** Loads what they have and goes into the app. Rejects when that did not work. */
  onAuthComplete: (
    user: ApiUser,
    connectedWith?: ConnectedWith,
    pushResult?: RegistrationPushResult
  ) => void | Promise<void>;
}

type ConnectedWith = { id: string; handle: string; displayName: string } | null;

/** Here "not allowed" means a wrong password or code, and the server says which */
const signInError = (err: unknown) => (err instanceof BitsApiError ? err.message : plainError(err));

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
  note,
  onBackToLanding,
  onModeChange,
  onAuthComplete,
}) => {
  const [savedWaitlist] = useState(readWaitlistClaim);
  const canCreateAccount = Boolean(inviteContext || savedWaitlist || firstAccount);
  const [mode, setModeState] = useState<AuthScreenMode>(() => {
    return initialMode === 'register' && !canCreateAccount ? 'login' : initialMode;
  });
  const setMode = (next: AuthScreenMode) => {
    setModeState(next);
    onModeChange?.(next);
  };
  const prevInitialModeRef = useRef(initialMode);
  useEffect(() => {
    const target = initialMode === 'register' && !canCreateAccount ? 'login' : initialMode;
    if (prevInitialModeRef.current !== initialMode) {
      prevInitialModeRef.current = initialMode;
      setModeState(target);
      return;
    }
    setModeState((curr) => {
      if (curr === 'register' && !canCreateAccount) return 'login';
      if (initialMode === 'register' && canCreateAccount && curr === 'login') return 'register';
      return curr;
    });
  }, [initialMode, canCreateAccount]);
  const [handle, setHandle] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [recoveryCodeInput, setRecoveryCodeInput] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const { busy, error, unsure: noAnswer, run, reset } = useRequest(signInError);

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
  const pushAttemptedRef = useRef(false);
  // It is shown once, so nothing but "Continue" leads away from it
  useBackLayer(() => {}, { open: pendingRecovery !== null });

  const attemptId = useAttemptId();
  /** It was sent and nobody knows whether it was done. Only the very same again can find out. */
  const unsure = noAnswer && mode !== 'login';
  useEffect(() => {
    // In case they give up here and sign in some day
    if (unsure) noteCodeTrouble(handle, mode === 'register' ? 'missing' : 'unsure');
  }, [unsure, handle, mode]);

  /** Signed in already, with only the circle still to load */
  const [entering, setEntering] = useState<{ as: string; user: ApiUser; connectedWith?: ConnectedWith } | null>(null);
  const filledIn = JSON.stringify([handle, password, newPassword]);
  const isSignedIn = entering?.as === filledIn;
  const enter = async (user: ApiUser, connectedWith?: ConnectedWith, pushResult?: RegistrationPushResult) => {
    setEntering({ as: filledIn, user, connectedWith });
    try {
      await onAuthComplete(user, connectedWith, pushResult);
    } catch (err) {
      return `You're signed in, but your circle could not be loaded. ${plainError(err)}`;
    }
  };

  const submit = (quietly = false) =>
    run(
      async () => {
        if (entering && isSignedIn) return enter(entering.user, entering.connectedWith);
        if (mode === 'login') {
          const res = await bitsApi.login({ handle, password, inviteCode: inviteContext?.code });
          return enter(res.user, res.connectedWith);
        }
        const send = quietly ? inTime : sendAgainIfUnclear;
        if (mode === 'register') {
          const form = {
            handle,
            displayName,
            password,
            inviteCode: inviteContext?.code,
            waitlistClaimToken: savedWaitlist?.claimToken,
          };
          const res = await send((signal) => bitsApi.register({ ...form, attemptId: attemptId(form) }, signal));
          clearWaitlistClaim();
          noteCodeTrouble(res.user.handle, 'missing');
          setPendingRecovery({ code: res.recoveryCode, user: res.user, connectedWith: res.connectedWith });
        } else {
          const form = { handle, recoveryCode: cleanRecoveryCode(recoveryCodeInput), newPassword };
          const res = await send((signal) => bitsApi.recover({ ...form, attemptId: attemptId(form) }, signal));
          noteCodeTrouble(res.user.handle, 'missing');
          setPendingRecovery({ code: res.recoveryCode, user: res.user, isRotated: true });
        }
      },
      { quietly }
    );
  useFindOut(unsure, () => void submit(true));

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
    const pushGate = !pendingRecovery.isRotated ? checkPushGate() : null;
    const handleContinue = () => {
      codeIsSaved();
      // For newly registered accounts, clear any previous popup dismissal and request notification
      // permission synchronously inside the tap gesture (required on iOS Safari PWA).
      let pushPromise: Promise<RegistrationPushResult> | null = null;
      if (!pendingRecovery.isRotated) {
        clearNotificationPromptDismissed(pendingRecovery.user.id);
        if (!pushAttemptedRef.current) {
          if (pushGate?.status === 'ready') {
            pushAttemptedRef.current = true;
            pushPromise = enablePushWithGesture(
              () => bitsApi.getPushKey().then((r) => r.publicKey),
              (sub) => bitsApi.subscribePush(sub),
              false
            ).catch(() => 'unavailable' as const);
          } else if (pushGate?.status === 'ios-needs-homescreen' || pushGate?.status === 'denied') {
            markRegistrationNeedsPush(pendingRecovery.user.id);
          }
        }
      }
      void run(async () => {
        let pushResult: RegistrationPushResult | undefined;
        if (pushPromise) {
          pushResult = await pushPromise;
          if (pushResult === 'enabled') clearRegistrationNeedsPush();
          else markRegistrationNeedsPush(pendingRecovery.user.id);
        }
        return enter(pendingRecovery.user, pendingRecovery.connectedWith, pushResult);
      });
    };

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
              className="w-full h-11 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[13px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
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

          <label className="flex items-start py-1 -my-1 gap-2.5 text-[13px] text-[var(--label-secondary)] cursor-pointer select-none px-1">
            <input
              type="checkbox"
              checked={savedChecked}
              onChange={(e) => setSavedChecked(e.target.checked)}
              className="mt-1 accent-[var(--warm-accent)] w-4 h-4"
            />
            <span>I saved this recovery code somewhere safe (like Apple Notes or Google Keep).</span>
          </label>

          {pushGate && (pushGate.status === 'ready' || pushGate.status === 'ios-needs-homescreen' || pushGate.status === 'denied') && (
            <div className="rounded-[18px] bg-[var(--bg-card)] border border-[var(--separator)] p-3.5 flex items-start gap-2.5 text-[12.5px] leading-snug text-[var(--label-secondary)]">
              <Bell className="w-4 h-4 text-[var(--warm-accent)] shrink-0 mt-0.5" />
              <span>
                {pushGate.status === 'ready'
                  ? "Allow notifications next so you don't miss the 10-minute Daily Prompt or replies."
                  : pushGate.status === 'denied'
                    ? 'Notifications are currently blocked in your settings. We will show you how to turn them back on next.'
                    : 'On iPhone, add bits to your Home Screen from Share to get Daily Prompt notifications.'}
              </span>
            </div>
          )}
        </div>

        {error && <ErrorNote>{error}</ErrorNote>}
        <motion.button
          type="button"
          disabled={!savedChecked || busy}
          whileTap={savedChecked ? { scale: 0.97 } : undefined}
          onClick={handleContinue}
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
              <span>{inviteContext ? 'Back' : 'About bits'}</span>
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

        {note && (
          <p role="status" className="ios-card rounded-[22px] p-4 text-[14px] leading-relaxed">
            {note}
          </p>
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
                reset();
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

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          className="ios-card rounded-[24px] p-5 space-y-3.5"
        >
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
                  onChange={(e) => setRecoveryCodeInput(cleanRecoveryCode(e.target.value))}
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
                  ? ' Your account may already be there. bits keeps trying and tells you here.'
                  : ' Your password may already be the new one. bits keeps trying and tells you here.')}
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
              {unsure || (isSignedIn && error)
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
