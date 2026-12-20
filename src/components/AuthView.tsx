import React, { useState } from 'react';
import { motion } from 'framer-motion';
import {
  ArrowLeft,
  Check,
  Copy,
  KeyRound,
  Loader2,
  Nfc,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { ApiUser, bitsApi } from '../api/client';
import { BitsWordmark } from './BitsLogos';
import { WAITLIST_CLAIM_STORAGE_KEY } from './NfcInviteView';
import { playSoftTap } from '../utils/sound';

type AuthScreenMode = 'login' | 'register' | 'recover';

interface AuthViewProps {
  initialMode?: AuthScreenMode;
  accentColor: string;
  demoEnabled?: boolean;
  inviteContext?: {
    code: string;
    inviterName: string;
    inviterHandle: string;
  } | null;
  onBackToLanding?: () => void;
  onAuthComplete: (
    user: ApiUser,
    connectedWith?: { id: string; handle: string; displayName: string } | null
  ) => void;
}

/**
 * Production Auth Flow:
 * - Sign Up -> Displays one-time Recovery Code (`BITS-XXXX-XXXX-XXXX-XXXX`) to save in Notes
 * - Sign In -> Handle + Password (+ quick Demo Circle Sign In option for instant local testing)
 * - Forgot Password -> Handle + saved Recovery Code -> resets password & rotates to fresh code
 * - NFC Invite Banner -> auto-connects mutually with inviter right after signup/login!
 */
export const AuthView: React.FC<AuthViewProps> = ({
  initialMode = 'login',
  accentColor,
  demoEnabled = false,
  inviteContext,
  onBackToLanding,
  onAuthComplete,
}) => {
  const [mode, setMode] = useState<AuthScreenMode>(inviteContext ? 'register' : initialMode);
  const [handle, setHandle] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [recoveryCodeInput, setRecoveryCodeInput] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savedWaitlist] = useState<{
    claimToken?: string;
    appleIdEmail?: string;
    inviterName?: string;
    inviterHandle?: string;
  } | null>(() => {
    try {
      const raw = window.localStorage.getItem(WAITLIST_CLAIM_STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });
  const [appleIdEmail, setAppleIdEmail] = useState(savedWaitlist?.appleIdEmail ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // One-time Recovery Code save step (after register or recover)
  const [pendingRecovery, setPendingRecovery] = useState<{
    code: string;
    user: ApiUser;
    connectedWith?: { id: string; handle: string; displayName: string } | null;
    isRotated?: boolean;
  } | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [savedChecked, setSavedChecked] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === 'register') {
        const res = await bitsApi.register({
          handle,
          displayName,
          password,
          inviteCode: inviteContext?.code,
          appleIdEmail: appleIdEmail.trim() || undefined,
          waitlistClaimToken: savedWaitlist?.claimToken,
        });
        try {
          window.localStorage.removeItem(WAITLIST_CLAIM_STORAGE_KEY);
        } catch {
          // ignore
        }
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
        onAuthComplete(res.user, res.connectedWith);
      } else {
        const res = await bitsApi.recover({
          handle,
          recoveryCode: recoveryCodeInput,
          newPassword,
        });
        setPendingRecovery({
          code: res.recoveryCode,
          user: res.user,
          isRotated: true,
        });
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  const handleDemoLogin = async () => {
    setError(null);
    setBusy(true);
    try {
      const res = await bitsApi.login({
        handle: 'ryan',
        password: 'bits-demo-123',
        inviteCode: inviteContext?.code,
      });
      onAuthComplete(res.user, res.connectedWith);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Demo account unavailable');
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
      setCopiedCode(true);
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
              bits does not ask for your email or phone number. If you ever forget your password,
              this code is the <strong>only</strong> way to recover your account. It will only be
              shown once.
            </p>
          </div>

          {pendingRecovery.connectedWith && (
            <div className="rounded-[18px] bg-[var(--warm-tint)] border border-[var(--warm-accent)]/35 p-3.5 flex items-center gap-2.5 text-[13px] font-semibold">
              <Nfc className="w-4 h-4 text-[var(--warm-accent)] shrink-0" />
              <span>
                Connected with <strong>{pendingRecovery.connectedWith.displayName}</strong> via NFC!
              </span>
            </div>
          )}

          <div className="ios-card rounded-[24px] p-5 space-y-3.5 text-center">
            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--label-tertiary)]">
              Account Recovery Code (@{pendingRecovery.user.handle})
            </p>
            <div
              data-testid="recovery-code-display"
              className="font-mono text-[17px] font-bold tracking-[0.06em] py-3 px-2 rounded-[14px] bg-[var(--bg-secondary)] text-[var(--warm-accent)] select-all break-all"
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
                  <span>Copied — paste into your Notes app</span>
                </>
              ) : (
                <>
                  <Copy className="w-4 h-4" />
                  <span>Copy Code for Notes</span>
                </>
              )}
            </motion.button>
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

        <motion.button
          type="button"
          disabled={!savedChecked}
          whileTap={savedChecked ? { scale: 0.97 } : undefined}
          onClick={() => onAuthComplete(pendingRecovery.user, pendingRecovery.connectedWith)}
          className={`w-full h-12 rounded-full text-[15px] font-bold transition-colors ${
            savedChecked
              ? 'bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] cursor-pointer shadow-md'
              : 'bg-[var(--bg-secondary)] text-[var(--label-tertiary)] cursor-not-allowed'
          }`}
        >
          Continue to bits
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
              className="h-9 px-3 rounded-full bg-[var(--bg-secondary)] text-[13px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Install Guide</span>
            </button>
          ) : (
            <div />
          )}
          <BitsWordmark logoId="inline-i" fontSize={26} accentColor={accentColor} />
          <div className="w-16" />
        </div>

        {/* NFC Invite OR Saved Waitlist Tap Banner */}
        {(inviteContext || (mode === 'register' && savedWaitlist?.inviterName)) && (
          <div className="ios-card rounded-[22px] p-4 border-[var(--warm-accent)]/40 bg-[var(--warm-tint)] flex items-start gap-3">
            <span className="w-10 h-10 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] flex items-center justify-center shrink-0">
              <Nfc className="w-5 h-5" />
            </span>
            <div className="min-w-0">
              <p className="text-[14px] font-bold">
                {inviteContext
                  ? `${inviteContext.inviterName} invited you via NFC`
                  : `${savedWaitlist?.inviterName} tapped you in earlier`}
              </p>
              <p className="text-[12.5px] text-[var(--label-secondary)] leading-snug mt-0.5">
                Create your account and you&apos;ll automatically connect mutually with @
                {inviteContext?.inviterHandle ?? savedWaitlist?.inviterHandle}.
              </p>
            </div>
          </div>
        )}

        {/* Mode Switcher */}
        <div className="grid grid-cols-3 p-1 rounded-[14px] bg-[var(--bg-secondary)]">
          {(
            [
              { id: 'login', label: 'Sign In' },
              { id: 'register', label: 'Create' },
              { id: 'recover', label: 'Forgot PW' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                playSoftTap();
                setMode(tab.id);
                setError(null);
              }}
              className={`py-1.5 rounded-[10px] text-[12.5px] font-semibold cursor-pointer transition-colors ${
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
          <div>
            <label className="text-[11.5px] font-semibold text-[var(--label-secondary)] block mb-1">
              Handle
            </label>
            <input
              type="text"
              required
              autoCapitalize="none"
              autoCorrect="off"
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
              placeholder="yourname"
              className="w-full h-11 px-3.5 rounded-[14px] bg-[var(--bg-secondary)] text-[16px] text-[var(--label-primary)] outline-none"
            />
          </div>

          {mode === 'register' && (
            <>
              <div>
                <label className="text-[11.5px] font-semibold text-[var(--label-secondary)] block mb-1">
                  Display Name
                </label>
                <input
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Ryan"
                  className="w-full h-11 px-3.5 rounded-[14px] bg-[var(--bg-secondary)] text-[16px] text-[var(--label-primary)] outline-none"
                />
              </div>

              <div>
                <label className="text-[11.5px] font-semibold text-[var(--label-secondary)] block mb-1">
                  Apple ID Email (optional · links earlier NFC waitlist taps)
                </label>
                <input
                  type="email"
                  autoCapitalize="none"
                  value={appleIdEmail}
                  onChange={(e) => setAppleIdEmail(e.target.value)}
                  placeholder="you@icloud.com"
                  className="w-full h-11 px-3.5 rounded-[14px] bg-[var(--bg-secondary)] text-[16px] text-[var(--label-primary)] outline-none"
                />
              </div>
            </>
          )}

          {mode !== 'recover' && (
            <div>
              <label className="text-[11.5px] font-semibold text-[var(--label-secondary)] block mb-1">
                Password
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 8 characters"
                className="w-full h-11 px-3.5 rounded-[14px] bg-[var(--bg-secondary)] text-[16px] text-[var(--label-primary)] outline-none"
              />
            </div>
          )}

          {mode === 'recover' && (
            <>
              <div>
                <label className="text-[11.5px] font-semibold text-[var(--label-secondary)] block mb-1">
                  Saved Recovery Code (from Notes)
                </label>
                <input
                  type="text"
                  required
                  value={recoveryCodeInput}
                  onChange={(e) => setRecoveryCodeInput(e.target.value)}
                  placeholder="BITS-XXXX-XXXX-XXXX-XXXX"
                  className="w-full h-11 px-3.5 rounded-[14px] bg-[var(--bg-secondary)] font-mono text-[16px] text-[var(--label-primary)] outline-none"
                />
              </div>
              <div>
                <label className="text-[11.5px] font-semibold text-[var(--label-secondary)] block mb-1">
                  New Password
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="New password (8+ chars)"
                  className="w-full h-11 px-3.5 rounded-[14px] bg-[var(--bg-secondary)] text-[16px] text-[var(--label-primary)] outline-none"
                />
              </div>
            </>
          )}

          {error && (
            <p className="text-[12.5px] font-medium text-[var(--danger)] bg-[#ef4444]/10 rounded-[12px] px-3 py-2">
              {error}
            </p>
          )}

          <motion.button
            type="submit"
            disabled={busy}
            whileTap={{ scale: 0.97 }}
            className="w-full h-11 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[14.5px] font-bold flex items-center justify-center gap-2 cursor-pointer shadow-sm"
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>
              {mode === 'register'
                ? 'Create Account & Get Recovery Code'
                : mode === 'login'
                  ? 'Sign In'
                  : 'Reset Password & Rotate Code'}
            </span>
          </motion.button>
        </form>

        {/* Quick 1-Tap Local Demo Circle Sign In — ONLY shown when server has BITS_SEED_DEMO=1 (Fixes M-P2-6!) */}
        {demoEnabled && (
          <button
            type="button"
            disabled={busy}
            onClick={handleDemoLogin}
            className="w-full ios-card rounded-[18px] p-3.5 flex items-center justify-between gap-2 text-left cursor-pointer"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Sparkles className="w-4 h-4 text-[var(--warm-accent)] shrink-0" />
              <div className="min-w-0">
                <p className="text-[13px] font-semibold">Quick Test Login (@ryan)</p>
                <p className="text-[11px] text-[var(--label-secondary)] truncate">
                  Pre-seeded circle · 720p media · all Talk &amp; GIF examples
                </p>
              </div>
            </div>
            <span className="text-[12px] font-bold text-[var(--warm-accent)] shrink-0">Enter →</span>
          </button>
        )}
      </div>

      <p className="text-[11.5px] text-[var(--label-tertiary)] text-center flex items-center justify-center gap-1.5">
        <ShieldCheck className="w-3.5 h-3.5 text-[var(--warm-accent)]" />
        <span>Hybrid Post-Quantum ML-KEM-768 + X25519 encrypted session</span>
      </p>
    </div>
  );
};
