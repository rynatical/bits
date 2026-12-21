import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, Copy, Loader2, Nfc, Share, X } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { bitsApi } from '../api/client';
import { useBackLayer } from '../utils/backStack';
import { playNfcApproachPulse, playNfcSuccessChime, playSoftTap } from '../utils/sound';
import { Overlay } from './Sheet';

interface NfcConnectSheetProps {
  onClose: () => void;
  onShowToast: (msg: string) => void;
}

const TAG_SPARKS = Array.from({ length: 10 }, (_, i) => {
  const angle = (i / 10) * Math.PI * 2;
  const dist = i % 2 === 0 ? 64 : 48;
  return { x: Math.cos(angle) * dist, y: Math.sin(angle) * dist, delay: 0.03 + (i % 3) * 0.025 };
});

/**
 * Invite sheet for iPhone & Android:
 * - Creates a real `/connect/<code>` invite link on the server
 * - Shows it as a QR code with a live proximity pulse, plus Copy & Share
 * - On Android Chrome: writes the link to a physical NFC tag via Web NFC (NDEFReader)
 *   with a NameDrop-style live radar wave and shockwave success animation
 */
export const NfcConnectSheet: React.FC<NfcConnectSheetProps> = ({ onClose, onShowToast }) => {
  useBackLayer(onClose);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [inviteUrl, setInviteUrl] = useState<string>('');
  const [endsAt, setEndsAt] = useState(0);
  const [copied, setCopied] = useState(false);
  const [writingTag, setWritingTag] = useState(false);
  const [tagWritten, setTagWritten] = useState(false);

  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const webNfcSupported = typeof window !== 'undefined' && 'NDEFReader' in window;

  const loadInvite = React.useCallback(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    bitsApi
      .createNfcInvite('Invite link', true)
      .then((res) => {
        if (!cancelled) {
          setInviteUrl(res.invite.url);
          setEndsAt(res.invite.expiresAt);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setInviteUrl('');
          setError(err instanceof Error ? err.message : 'Could not create an invite link');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => loadInvite(), [loadInvite]);

  const handleCopyLink = async () => {
    if (!inviteUrl) return;
    playSoftTap();
    try {
      await navigator.clipboard.writeText(inviteUrl);
    } catch {
      onShowToast("Copying isn't possible here. Let them scan the code.");
      return;
    }
    setCopied(true);
    onShowToast('Invite link copied');
    window.setTimeout(() => setCopied(false), 2000);
  };

  const handleShareLink = () => {
    playSoftTap();
    // Rejects when the person closes the share menu: nothing to report
    navigator.share({ title: 'Join me on bits', url: inviteUrl }).catch(() => {});
  };

  const handleWriteNfc = async () => {
    if (!inviteUrl) return;
    try {
      setWritingTag(true);
      setTagWritten(false);
      playNfcApproachPulse();
      const NdefCtor = (window as unknown as { NDEFReader: new () => { write: (msg: unknown) => Promise<void> } }).NDEFReader;
      const writer = new NdefCtor();
      await writer.write({
        records: [{ recordType: 'url', data: inviteUrl }],
      });
      playNfcSuccessChime();
      setTagWritten(true);
      onShowToast('Your invite is on the tag');
      window.setTimeout(() => setTagWritten(false), 1800);
    } catch {
      onShowToast("Couldn't write the tag. Turn on NFC, allow it, and hold the tag to the back of your phone.");
    } finally {
      setWritingTag(false);
    }
  };

  return (
    <Overlay onTapOutside={onClose} className="items-end">
      <motion.div
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%' }}
        transition={{ type: 'spring', stiffness: 360, damping: 34 }}
        onClick={(e) => e.stopPropagation()}
        className="relative overflow-hidden w-full rounded-t-[32px] bg-[var(--bg-grouped)] border-t border-[var(--glass-border)] shadow-2xl px-5 pt-3 pb-7 safe-bottom space-y-4"
      >
        {/* Top-edge NameDrop glow when actively tapping/writing an NFC tag */}
        <AnimatePresence>
          {(writingTag || tagWritten) && (
            <motion.div
              key="nfc-sheet-bloom"
              aria-hidden="true"
              initial={{ opacity: 0, scaleY: 0.3 }}
              animate={{
                opacity: tagWritten ? [0.7, 0.25] : [0.3, 0.6, 0.3],
                scaleY: tagWritten ? 1.4 : [0.85, 1.15, 0.85],
              }}
              exit={{ opacity: 0 }}
              transition={
                tagWritten
                  ? { duration: 0.8, ease: [0.16, 1, 0.3, 1] }
                  : { duration: 1.5, repeat: Infinity, ease: 'easeInOut' }
              }
              className="pointer-events-none absolute inset-x-0 top-0 h-32 origin-top blur-2xl"
              style={{
                background:
                  'radial-gradient(ellipse 85% 100% at 50% 0%, var(--warm-accent) 0%, transparent 72%)',
              }}
            />
          )}
        </AnimatePresence>

        <div className="relative z-10 flex justify-center">
          <div className="w-10 h-1 rounded-full bg-[var(--label-tertiary)]/45" />
        </div>

        <div className="relative z-10 flex items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-[19px] font-bold text-[var(--label-primary)]">
              Add a Friend
            </h3>
            <p className="text-[12px] text-[var(--label-secondary)]">
              Works on iPhone and Android, even if they don&apos;t have an account yet
            </p>
          </div>
          <motion.button
            type="button"
            whileTap={{ scale: 0.9 }}
            onClick={onClose}
            aria-label="Close"
            className="tap-area shrink-0 w-8 h-8 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </motion.button>
        </div>

        {loading ? (
          <div className="relative z-10 py-12 flex items-center justify-center gap-2 text-[var(--label-secondary)]">
            <Loader2 className="w-5 h-5 animate-spin text-[var(--warm-accent)]" />
            <span className="text-[13px]">Creating invite link…</span>
          </div>
        ) : error || !inviteUrl ? (
          <div className="relative z-10 ios-card rounded-[24px] p-6 text-center space-y-3">
            <p className="text-[14px] font-semibold text-[var(--danger)]">
              {error ?? 'Could not generate invite link'}
            </p>
            <button
              type="button"
              onClick={() => {
                playSoftTap();
                loadInvite();
              }}
              className="px-5 h-10 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[13px] font-bold cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : (
          <div className="relative z-10 space-y-3.5">
            {/* QR / NFC Interactive Visual Stage */}
            <div className="relative overflow-hidden ios-card rounded-[24px] p-5 flex flex-col items-center gap-3 text-center">
              <AnimatePresence mode="wait">
                {writingTag ? (
                  <motion.div
                    key="nfc-radar"
                    data-testid="nfc-writing-radar"
                    initial={{ opacity: 0, scale: 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.9 }}
                    transition={{ type: 'spring', stiffness: 400, damping: 30 }}
                    className="py-5 flex flex-col items-center gap-4"
                  >
                    <div className="relative w-28 h-28 flex items-center justify-center">
                      {[0, 0.45, 0.9].map((delay) => (
                        <motion.span
                          key={delay}
                          aria-hidden="true"
                          initial={{ scale: 0.55, opacity: 0.7 }}
                          animate={{ scale: 2.05, opacity: 0 }}
                          transition={{ duration: 1.5, delay, repeat: Infinity, ease: [0.16, 1, 0.3, 1] }}
                          className="pointer-events-none absolute inset-3 rounded-full border-2 border-[var(--warm-accent)]"
                        />
                      ))}
                      <motion.div
                        animate={{ scale: [1, 1.07, 1] }}
                        transition={{ duration: 1.2, repeat: Infinity, ease: 'easeInOut' }}
                        className="relative z-10 w-16 h-16 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] shadow-lg flex items-center justify-center"
                      >
                        <Nfc className="w-8 h-8" />
                      </motion.div>
                    </div>
                    <div className="space-y-0.5">
                      <p className="font-display text-[16px] font-bold text-[var(--label-primary)]">
                        Ready to tap
                      </p>
                      <p className="text-[12.5px] text-[var(--label-secondary)]">
                        Hold your NFC tag against the back of your phone
                      </p>
                    </div>
                  </motion.div>
                ) : tagWritten ? (
                  <motion.div
                    key="nfc-written"
                    data-testid="nfc-written-burst"
                    initial={{ opacity: 0, scale: 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.9 }}
                    className="py-5 flex flex-col items-center gap-3.5"
                  >
                    <div className="relative w-28 h-28 flex items-center justify-center">
                      {[0, 0.1, 0.2].map((delay, idx) => (
                        <motion.span
                          key={delay}
                          aria-hidden="true"
                          initial={{ scale: 0.45, opacity: 0.85 }}
                          animate={{ scale: 2.2 + idx * 0.3, opacity: 0 }}
                          transition={{ duration: 0.85 + idx * 0.1, delay, ease: [0.16, 1, 0.3, 1] }}
                          className="pointer-events-none absolute inset-3 rounded-full border-2 border-[var(--warm-accent)]"
                        />
                      ))}
                      {TAG_SPARKS.map((spark, i) => (
                        <motion.span
                          key={i}
                          aria-hidden="true"
                          initial={{ x: 0, y: 0, scale: 0.2, opacity: 0 }}
                          animate={{ x: spark.x, y: spark.y, scale: [0.2, 1.1, 0], opacity: [0, 1, 0] }}
                          transition={{ duration: 0.7, delay: spark.delay, ease: [0.16, 1, 0.3, 1] }}
                          className="pointer-events-none absolute w-1.5 h-1.5 rounded-full bg-[var(--warm-accent)]"
                        />
                      ))}
                      <motion.div
                        initial={{ scale: 0.5, rotate: -20 }}
                        animate={{ scale: [0.5, 1.15, 1], rotate: 0 }}
                        transition={{ type: 'spring', stiffness: 480, damping: 22 }}
                        className="relative z-10 w-16 h-16 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] shadow-lg flex items-center justify-center"
                      >
                        <Check className="w-8 h-8 stroke-[3]" />
                      </motion.div>
                    </div>
                    <p className="font-display text-[17px] font-bold text-[var(--label-primary)]">
                      Invite written to tag
                    </p>
                  </motion.div>
                ) : (
                  <motion.div
                    key="nfc-qr"
                    initial={{ opacity: 0, scale: 0.94 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.94 }}
                    transition={{ type: 'spring', stiffness: 420, damping: 30 }}
                    className="flex flex-col items-center gap-3"
                  >
                    {/* Live breathing Matcha proximity aura behind QR frame */}
                    <div data-testid="nfc-beacon-pulse" className="relative flex items-center justify-center p-2">
                      {[0, 0.95].map((delay) => (
                        <motion.span
                          key={delay}
                          aria-hidden="true"
                          initial={{ scale: 0.94, opacity: 0 }}
                          animate={{ scale: [0.96, 1.14], opacity: [0.35, 0] }}
                          transition={{ duration: 2.2, delay, repeat: Infinity, ease: [0.16, 1, 0.3, 1] }}
                          className="pointer-events-none absolute inset-0 rounded-[26px] border-2 border-[var(--warm-accent)]/60"
                        />
                      ))}
                      <motion.div
                        initial={{ scale: 0.9, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        transition={{ type: 'spring', stiffness: 460, damping: 28 }}
                        className="relative z-10 p-3.5 rounded-[20px] bg-white shadow-md"
                      >
                        <QRCodeSVG value={inviteUrl} size={168} level="M" />
                      </motion.div>
                    </div>

                    <p className="font-mono text-[11px] text-[var(--label-secondary)] break-all px-2">
                      {inviteUrl}
                    </p>

                    <p className="text-[12px] text-[var(--label-secondary)] leading-snug max-w-[280px]">
                      A friend who scans this code can connect with you, or create an account and be
                      connected right away. It works until{' '}
                      {new Date(endsAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}.
                    </p>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <div className="flex gap-2">
              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={handleCopyLink}
                className="flex-1 h-11 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[13px] font-bold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                <span>{copied ? 'Copied' : 'Copy Link'}</span>
              </motion.button>

              {canShare && (
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  onClick={handleShareLink}
                  className="flex-1 h-11 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[13px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Share className="w-4 h-4" />
                  <span>Share Link</span>
                </motion.button>
              )}

              {webNfcSupported && (
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.96 }}
                  disabled={writingTag}
                  onClick={handleWriteNfc}
                  className="flex-1 h-11 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[13px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Nfc className="w-4 h-4 text-[var(--warm-accent)]" />
                  <span>{writingTag ? 'Hold Tag…' : 'Write NFC Tag'}</span>
                </motion.button>
              )}
            </div>

            {!webNfcSupported && (
              <p className="text-[11px] text-[var(--label-tertiary)] text-center px-2">
                To use an NFC sticker, write this link onto it with an app such as NFC Tools. Friends
                can then tap it with their phone.
              </p>
            )}
          </div>
        )}
      </motion.div>
    </Overlay>
  );
};
