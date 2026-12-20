import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Check, Copy, Loader2, Nfc, QrCode, Smartphone, X } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { bitsApi } from '../api/client';
import { playNfcSuccessChime, playSoftTap } from '../utils/sound';

interface NfcConnectSheetProps {
  onClose: () => void;
  onShowToast: (msg: string) => void;
}

/**
 * Cross-platform iPhone & Android NFC Connect Sheet:
 * - Generates a real signed `/connect/<code>` invite link on the server
 * - On Android Chrome: writes the universal NFC URL directly to a physical NFC tag or peer via Web NFC (NDEFReader)
 * - On iPhone & Android: displays a scannable QR + copyable NFC link so anyone (even without an account!)
 *   can tap/scan -> create an account -> automatically join your mutual circle!
 */
export const NfcConnectSheet: React.FC<NfcConnectSheetProps> = ({ onClose, onShowToast }) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [inviteUrl, setInviteUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [nfcStatus, setNfcStatus] = useState<'idle' | 'writing' | 'written' | 'unsupported'>('idle');
  const [showQr, setShowQr] = useState(true);

  const webNfcSupported = typeof window !== 'undefined' && 'NDEFReader' in window;

  const loadInvite = React.useCallback(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    bitsApi
      .createNfcInvite('Connected in person via NFC')
      .then((res) => {
        if (!cancelled) {
          setInviteUrl(res.invite.url);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setInviteUrl('');
          setError(err instanceof Error ? err.message : 'Could not create NFC invite link');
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
      // ignore
    }
    setCopied(true);
    onShowToast('NFC invite link copied');
    window.setTimeout(() => setCopied(false), 2000);
  };

  const handleWriteNfc = async () => {
    if (!inviteUrl) return;
    if (!webNfcSupported) {
      setNfcStatus('unsupported');
      onShowToast('iPhone uses NFC background tag reading or QR — share/write link to your NFC tag');
      return;
    }
    try {
      setNfcStatus('writing');
      const NdefCtor = (window as unknown as { NDEFReader: new () => { write: (msg: unknown) => Promise<void> } }).NDEFReader;
      const writer = new NdefCtor();
      await writer.write({
        records: [{ recordType: 'url', data: inviteUrl }],
      });
      playNfcSuccessChime();
      setNfcStatus('written');
      onShowToast('NFC tag programmed with your circle invite!');
    } catch {
      setNfcStatus('idle');
      onShowToast('Hold an NFC tag near the back of your Android phone to write');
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

        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-display text-[19px] font-bold text-[var(--label-primary)]">
              Connect in Person (NFC)
            </h3>
            <p className="text-[12px] text-[var(--label-secondary)]">
              Works on both iPhone &amp; Android — even if they don&apos;t have an account yet
            </p>
          </div>
          <motion.button
            type="button"
            whileTap={{ scale: 0.9 }}
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] flex items-center justify-center cursor-pointer"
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
              {showQr ? (
                <div className="p-3.5 rounded-[20px] bg-white">
                  <QRCodeSVG value={inviteUrl} size={168} level="M" />
                </div>
              ) : (
                <div className="w-24 h-24 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center">
                  <Nfc className="w-11 h-11" />
                </div>
              )}

              <p className="font-mono text-[11px] text-[var(--label-secondary)] break-all px-2">
                {inviteUrl}
              </p>

              <p className="text-[12px] text-[var(--label-secondary)] leading-snug max-w-[280px]">
                When a friend taps your NFC tag or scans this code, they&apos;ll connect mutually
                with you — or create an account and auto-connect right after signup.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={handleCopyLink}
                className="h-11 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[13px] font-bold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                <span>{copied ? 'Copied Link' : 'Copy NFC Link'}</span>
              </motion.button>

              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={webNfcSupported ? handleWriteNfc : () => setShowQr((s) => !s)}
                className="h-11 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[13px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {webNfcSupported ? (
                  <>
                    <Nfc className="w-4 h-4 text-[var(--warm-accent)]" />
                    <span>{nfcStatus === 'writing' ? 'Hold Tag…' : 'Write NFC Tag'}</span>
                  </>
                ) : (
                  <>
                    {showQr ? <Smartphone className="w-4 h-4" /> : <QrCode className="w-4 h-4" />}
                    <span>{showQr ? 'iPhone NFC Tip' : 'Show QR'}</span>
                  </>
                )}
              </motion.button>
            </div>

            {!webNfcSupported && (
              <p className="text-[11px] text-[var(--label-tertiary)] text-center px-2">
                On iPhone: write this URL onto any NTAG215 sticker (e.g. NFC Tools app) for instant
                background tap-to-connect, or let friends scan the QR directly.
              </p>
            )}
          </div>
        )}
      </motion.div>
    </motion.div>
  );
};
