import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Check, Copy, Loader2, Nfc, Share, X } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { bitsApi } from '../api/client';
import { useBackLayer } from '../utils/backStack';
import { playNfcSuccessChime, playSoftTap } from '../utils/sound';

interface NfcConnectSheetProps {
  onClose: () => void;
  onShowToast: (msg: string) => void;
}

/**
 * Invite sheet for iPhone & Android:
 * - Creates a real `/connect/<code>` invite link on the server
 * - Shows it as a QR code, and offers to copy it and to share it with the phone's share menu
 * - On Android Chrome: writes the link to a physical NFC tag via Web NFC (NDEFReader)
 * Anyone (even without an account) can open it -> create an account -> join your circle.
 */
export const NfcConnectSheet: React.FC<NfcConnectSheetProps> = ({ onClose, onShowToast }) => {
  useBackLayer(onClose);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [inviteUrl, setInviteUrl] = useState<string>('');
  const [endsAt, setEndsAt] = useState(0);
  const [copied, setCopied] = useState(false);
  const [writingTag, setWritingTag] = useState(false);

  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const webNfcSupported = typeof window !== 'undefined' && 'NDEFReader' in window;

  const loadInvite = React.useCallback(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    bitsApi
      .createNfcInvite('Connected in person via NFC', true)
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
      const NdefCtor = (window as unknown as { NDEFReader: new () => { write: (msg: unknown) => Promise<void> } }).NDEFReader;
      const writer = new NdefCtor();
      await writer.write({
        records: [{ recordType: 'url', data: inviteUrl }],
      });
      playNfcSuccessChime();
      onShowToast('Your invite is on the tag');
    } catch {
      onShowToast("Couldn't write the tag. Turn on NFC, allow it, and hold the tag to the back of your phone.");
    } finally {
      setWritingTag(false);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={onClose}
      className="absolute inset-0 z-50 flex items-end justify-center bg-black/62 backdrop-blur-xs"
    >
      <motion.div
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%' }}
        transition={{ type: 'spring', stiffness: 360, damping: 34 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full rounded-t-[32px] bg-[var(--bg-grouped)] border-t border-[var(--glass-border)] shadow-2xl px-5 pt-3 pb-7 safe-bottom space-y-4"
      >
        <div className="flex justify-center">
          <div className="w-10 h-1 rounded-full bg-[var(--label-tertiary)]/45" />
        </div>

        <div className="flex items-center justify-between gap-3">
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
          <div className="py-12 flex items-center justify-center gap-2 text-[var(--label-secondary)]">
            <Loader2 className="w-5 h-5 animate-spin text-[var(--warm-accent)]" />
            <span className="text-[13px]">Creating invite link…</span>
          </div>
        ) : error || !inviteUrl ? (
          <div className="ios-card rounded-[24px] p-6 text-center space-y-3">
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
          <div className="space-y-3.5">
            {/* QR / NFC Visual Stage */}
            <div className="ios-card rounded-[24px] p-5 flex flex-col items-center gap-3 text-center">
              <div className="p-3.5 rounded-[20px] bg-white">
                <QRCodeSVG value={inviteUrl} size={168} level="M" />
              </div>

              <p className="font-mono text-[11px] text-[var(--label-secondary)] break-all px-2">
                {inviteUrl}
              </p>

              <p className="text-[12px] text-[var(--label-secondary)] leading-snug max-w-[280px]">
                A friend who scans this code can connect with you, or create an account and be
                connected right away. It works until{' '}
                {new Date(endsAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}.
              </p>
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
    </motion.div>
  );
};
