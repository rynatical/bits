import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { CheckCircle2, Loader2, Mail, Nfc, Smartphone, Sparkles } from 'lucide-react';
import { bitsApi } from '../api/client';
import { AvatarPicture } from './Avatar';
import { BitsWordmark } from './BitsLogos';
import { playNfcSuccessChime, playSoftTap } from '../utils/sound';

export const WAITLIST_CLAIM_STORAGE_KEY = 'bits_waitlist_claim_v1';

interface NfcInviteViewProps {
  code: string;
  accentColor: string;
  isSignedIn: boolean;
  onProceedToSignup: (inviter: { code: string; inviterName: string; inviterHandle: string }) => void;
  onConnected: (friendName: string) => void;
  onCancel: () => void;
}

/**
 * Handles `/connect/:code` immediately after an NFC tap:
 * - Already signed in -> 1-tap mutual add to circle
 * - Not signed in -> Dedicated TestFlight Waitlist Sign-Up page that requires their Apple ID email
 *   (so you can send updates & invite them to TestFlight) AND remembers who tapped them in so they
 *   retroactively connect mutually when they later create their account!
 */
export const NfcInviteView: React.FC<NfcInviteViewProps> = ({
  code,
  accentColor,
  isSignedIn,
  onProceedToSignup,
  onConnected,
  onCancel,
}) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [inviter, setInviter] = useState<{
    id: string;
    handle: string;
    displayName: string;
    initials: string;
    avatarGradient: string;
    avatarUrl?: string;
  } | null>(null);
  const [accepting, setAccepting] = useState(false);
  const [done, setDone] = useState(false);

  // Waitlist sign-up form state (shown to people without an account after NFC tap)
  const [appleIdEmail, setAppleIdEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [deviceType, setDeviceType] = useState<'ios' | 'android'>(() =>
    typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent) ? 'android' : 'ios'
  );
  const [waitlistBusy, setWaitlistBusy] = useState(false);
  const [waitlistError, setWaitlistError] = useState<string | null>(null);
  const [waitlistConfirmed, setWaitlistConfirmed] = useState<{
    email: string;
    inviterName: string;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    bitsApi
      .previewNfcInvite(code)
      .then((res) => {
        if (!cancelled) {
          setInviter(res.inviter);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Invite link expired');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [code]);

  const handleAccept = async () => {
    if (!inviter) return;
    setAccepting(true);
    try {
      await bitsApi.acceptNfcInvite(code);
      playNfcSuccessChime();
      setDone(true);
      window.setTimeout(() => onConnected(inviter.displayName), 900);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not connect');
      setAccepting(false);
    }
  };

  const handleWaitlistSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviter || waitlistBusy) return;
    const trimmedEmail = appleIdEmail.trim().toLowerCase();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setWaitlistError('Please enter your Apple ID email address.');
      return;
    }

    setWaitlistError(null);
    setWaitlistBusy(true);
    try {
      const res = await bitsApi.joinWaitlist({
        appleIdEmail: trimmedEmail,
        displayName: displayName.trim() || undefined,
        deviceType,
        inviteCode: code,
      });

      // Persist claim token + email locally so creating an account later on this phone auto-connects!
      try {
        window.localStorage.setItem(
          WAITLIST_CLAIM_STORAGE_KEY,
          JSON.stringify({
            claimToken: res.claimToken,
            appleIdEmail: res.appleIdEmail,
            inviterName: res.tappedInBy?.displayName ?? inviter.displayName,
            inviterHandle: res.tappedInBy?.handle ?? inviter.handle,
          })
        );
      } catch {
        // ignore storage quota / private mode
      }

      playNfcSuccessChime();
      setWaitlistConfirmed({
        email: res.appleIdEmail,
        inviterName: res.tappedInBy?.displayName ?? inviter.displayName,
      });
    } catch (err: unknown) {
      setWaitlistError(err instanceof Error ? err.message : 'Could not join waitlist');
    } finally {
      setWaitlistBusy(false);
    }
  };

  return (
    <div className="h-full w-full overflow-y-auto no-scrollbar bg-[var(--bg-grouped)] text-[var(--label-primary)] px-5 py-8 safe-top safe-bottom flex flex-col items-center justify-between gap-6 text-center">
      <BitsWordmark logoId="inline-i" fontSize={28} accentColor={accentColor} />

      <div className="w-full max-w-[360px] ios-card rounded-[30px] p-6 space-y-5">
        {loading ? (
          <div className="py-8 flex flex-col items-center gap-3 text-[var(--label-secondary)]">
            <Loader2 className="w-6 h-6 animate-spin text-[var(--warm-accent)]" />
            <span className="text-[13.5px]">Reading NFC circle invite…</span>
          </div>
        ) : error || !inviter ? (
          <div className="py-4 space-y-3">
            <p className="text-[16px] font-bold">Invite unavailable</p>
            <p className="text-[13px] text-[var(--label-secondary)]">{error}</p>
            <button
              type="button"
              onClick={onCancel}
              className="w-full h-11 rounded-full bg-[var(--bg-secondary)] text-[14px] font-semibold cursor-pointer"
            >
              Go to bits
            </button>
          </div>
        ) : done ? (
          <div className="py-6 space-y-3">
            <div className="w-14 h-14 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-8 h-8" />
            </div>
            <h2 className="font-display text-[20px] font-bold">
              Connected with {inviter.displayName}!
            </h2>
            <p className="text-[13px] text-[var(--label-secondary)]">
              Opening your mutual circle…
            </p>
          </div>
        ) : waitlistConfirmed ? (
          <div className="py-3 space-y-4">
            <div className="w-14 h-14 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-8 h-8" />
            </div>
            <div className="space-y-1.5">
              <h2 className="font-display text-[21px] font-bold">
                You&apos;re on the list!
              </h2>
              <p className="text-[13px] leading-relaxed text-[var(--label-secondary)]">
                We saved <strong className="text-[var(--label-primary)]">{waitlistConfirmed.email}</strong>{' '}
                for updates &amp; TestFlight invites.
              </p>
            </div>

            <div className="rounded-[18px] bg-[var(--warm-tint)] border border-[var(--warm-accent)]/35 p-3.5 text-left flex items-start gap-2.5">
              <Nfc className="w-4 h-4 text-[var(--warm-accent)] shrink-0 mt-0.5" />
              <p className="text-[12.5px] leading-snug text-[var(--label-primary)]">
                We remembered that <strong>{waitlistConfirmed.inviterName}</strong> tapped you in.
                As soon as you create your bits account with this Apple ID email, you&apos;ll
                automatically connect mutually!
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                playSoftTap();
                onProceedToSignup({
                  code,
                  inviterName: inviter.displayName,
                  inviterHandle: inviter.handle,
                });
              }}
              className="w-full h-11 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[13.5px] font-semibold cursor-pointer"
            >
              Already invited? Create Account Now
            </button>
          </div>
        ) : isSignedIn ? (
          <>
            <div className="relative mx-auto w-20 h-20 flex items-center justify-center">
              <span
                className="relative w-20 h-20 rounded-full flex items-center justify-center text-[24px] font-bold text-white shadow-lg"
                style={{ background: inviter.avatarGradient }}
              >
                {inviter.initials}
                <AvatarPicture url={inviter.avatarUrl} />
              </span>
              <span className="absolute -bottom-1 -right-1 w-8 h-8 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] flex items-center justify-center border-2 border-[var(--bg-card)]">
                <Nfc className="w-4 h-4" />
              </span>
            </div>

            <div className="space-y-1">
              <h2 className="font-display text-[22px] font-bold">{inviter.displayName}</h2>
              <p className="text-[13px] text-[var(--label-secondary)]">
                @{inviter.handle} wants to connect on bits
              </p>
            </div>

            <p className="text-[12.5px] leading-relaxed text-[var(--label-secondary)]">
              Mutual close friends only — once connected, you can see each other&apos;s daily bits.
            </p>

            <motion.button
              type="button"
              disabled={accepting}
              whileTap={{ scale: 0.96 }}
              onClick={handleAccept}
              className="w-full h-12 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[15px] font-bold flex items-center justify-center gap-2 cursor-pointer"
            >
              {accepting && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>Add {inviter.displayName} to Circle</span>
            </motion.button>
          </>
        ) : (
          /* NFC TAP WAITLIST SIGN-UP PAGE (forces Apple ID email + remembers inviter for retroactive follow!) */
          <>
            <div className="relative mx-auto w-18 h-18 flex items-center justify-center">
              <span
                className="relative w-18 h-18 rounded-full flex items-center justify-center text-[22px] font-bold text-white shadow-lg"
                style={{ background: inviter.avatarGradient }}
              >
                {inviter.initials}
                <AvatarPicture url={inviter.avatarUrl} />
              </span>
              <span className="absolute -bottom-1 -right-1 w-7 h-7 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] flex items-center justify-center border-2 border-[var(--bg-card)]">
                <Nfc className="w-3.5 h-3.5" />
              </span>
            </div>

            <div className="space-y-1">
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] text-[11px] font-bold">
                <Sparkles className="w-3 h-3" />
                {inviter.displayName} tapped you in
              </span>
              <h2 className="font-display text-[21px] font-bold pt-1">
                Join the bits Waitlist
              </h2>
              <p className="text-[12.5px] leading-relaxed text-[var(--label-secondary)]">
                Drop your <strong>Apple ID email</strong> for updates &amp; TestFlight invites.
                We&apos;ll remember <strong>@{inviter.handle}</strong> tapped you in so you connect
                automatically when you join.
              </p>
            </div>

            <form onSubmit={handleWaitlistSubmit} className="space-y-3 text-left">
              <div>
                <label
                  htmlFor="waitlist-apple-id"
                  className="text-[11.5px] font-semibold text-[var(--label-secondary)] flex items-center gap-1 mb-1"
                >
                  <Mail className="w-3 h-3 text-[var(--warm-accent)]" />
                  <span>Apple ID Email (Required)</span>
                </label>
                <input
                  id="waitlist-apple-id"
                  type="email"
                  required
                  autoComplete="email"
                  autoCapitalize="none"
                  value={appleIdEmail}
                  onChange={(e) => setAppleIdEmail(e.target.value)}
                  placeholder="you@icloud.com"
                  className="w-full h-11 px-3.5 rounded-[14px] bg-[var(--bg-secondary)] text-[16px] text-[var(--label-primary)] placeholder:text-[var(--label-tertiary)] outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="waitlist-name"
                  className="text-[11.5px] font-semibold text-[var(--label-secondary)] block mb-1"
                >
                  Your Name (optional)
                </label>
                <input
                  id="waitlist-name"
                  type="text"
                  autoComplete="name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Alex"
                  className="w-full h-11 px-3.5 rounded-[14px] bg-[var(--bg-secondary)] text-[16px] text-[var(--label-primary)] placeholder:text-[var(--label-tertiary)] outline-none"
                />
              </div>

              <div className="grid grid-cols-2 p-1 rounded-[14px] bg-[var(--bg-secondary)]">
                {(
                  [
                    { id: 'ios', label: 'iPhone (TestFlight)' },
                    { id: 'android', label: 'Android' },
                  ] as const
                ).map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => {
                      playSoftTap();
                      setDeviceType(d.id);
                    }}
                    className={`py-1.5 rounded-[10px] text-[12px] font-semibold flex items-center justify-center gap-1 cursor-pointer transition-colors ${
                      deviceType === d.id
                        ? 'bg-[var(--bg-card)] text-[var(--label-primary)] shadow-2xs'
                        : 'text-[var(--label-secondary)]'
                    }`}
                  >
                    <Smartphone className="w-3 h-3" />
                    <span>{d.label}</span>
                  </button>
                ))}
              </div>

              {waitlistError && (
                <p className="text-[12.5px] font-medium text-[var(--danger)] bg-[#ef4444]/10 rounded-[12px] px-3 py-2">
                  {waitlistError}
                </p>
              )}

              <motion.button
                type="submit"
                disabled={waitlistBusy}
                whileTap={{ scale: 0.96 }}
                className="w-full h-12 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[14.5px] font-bold flex items-center justify-center gap-2 cursor-pointer shadow-sm"
              >
                {waitlistBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Join Waitlist &amp; Save NFC Tap</span>
              </motion.button>
            </form>

            <div className="pt-1 border-t border-[var(--separator)]">
              <button
                type="button"
                onClick={() => {
                  playSoftTap();
                  onProceedToSignup({
                    code,
                    inviterName: inviter.displayName,
                    inviterHandle: inviter.handle,
                  });
                }}
                className="text-[12.5px] font-semibold text-[var(--label-secondary)] hover:text-[var(--label-primary)] cursor-pointer"
              >
                Already in the beta? Create Account or Sign In →
              </button>
            </div>
          </>
        )}
      </div>

      <button
        type="button"
        onClick={onCancel}
        className="text-[13px] font-semibold text-[var(--label-secondary)] cursor-pointer"
      >
        Not now
      </button>
    </div>
  );
};
