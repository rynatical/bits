import React, { useCallback, useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Bell,
  Check,
  Download,
  Laptop,
  Loader2,
  MoreVertical,
  PlusSquare,
  RefreshCw,
  Share,
  ShieldAlert,
  Smartphone,
  X,
} from 'lucide-react';
import { bitsApi } from '../api/client';
import { ErrorNote } from './ConfirmDialog';
import { Overlay, useOverlayFocus } from './Sheet';
import { useBackLayer } from '../utils/backStack';
import {
  checkPushGate,
  clearRegistrationNeedsPush,
  detectDeviceOs,
  enablePushWithGesture,
  isStandalonePwa,
  PushGateState,
  subscribeAfterPermission,
} from '../utils/pushClient';
import { playSoftTap } from '../utils/sound';

interface NotificationGateProps {
  /** Called once notifications are enabled and subscribed on this device. */
  onEnabled: () => void;
  /** Called when the user dismisses the popup ("Not now" / "Got it" / close). */
  onClose: () => void;
  /** True when notifications are already enabled and this popup is guiding Home Screen install. */
  notificationsEnabled?: boolean;
}

/**
 * Dismissible Notification & OS-Aware Install Popup.
 * Shown right after sign-up and once to existing users after the update when notifications
 * are not yet enabled (or when they have not yet installed bits to their phone's Home Screen).
 */
export const NotificationGate: React.FC<NotificationGateProps> = ({
  onEnabled,
  onClose,
  notificationsEnabled = false,
}) => {
  const [gate, setGate] = useState<PushGateState>(() => checkPushGate());
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const box = useOverlayFocus(onClose);
  useBackLayer(onClose);

  const os = detectDeviceOs();
  const standalone = isStandalonePwa();

  const finishSubscribe = useCallback(async () => {
    const { publicKey } = await bitsApi.getPushKey();
    const sub = await subscribeAfterPermission(publicKey, false);
    await bitsApi.subscribePush(sub);
    clearRegistrationNeedsPush();
    onEnabled();
  }, [onEnabled]);

  // Auto-detect when the user returns from device settings after allowing notifications.
  useEffect(() => {
    if (notificationsEnabled) return;
    const recheck = () => {
      if (document.hidden) return;
      const next = checkPushGate();
      setGate(next);
      if (next.status === 'ready' && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        setBusy(true);
        setNote(null);
        void finishSubscribe()
          .catch(() => setNote('Could not turn on notifications right now. Try again in a moment.'))
          .finally(() => setBusy(false));
      }
    };
    document.addEventListener('visibilitychange', recheck);
    window.addEventListener('focus', recheck);
    return () => {
      document.removeEventListener('visibilitychange', recheck);
      window.removeEventListener('focus', recheck);
    };
  }, [finishSubscribe, notificationsEnabled]);

  const handleEnable = () => {
    playSoftTap();
    setNote(null);
    const current = checkPushGate();
    setGate(current);

    if (current.status === 'denied') {
      setNote('Notifications are still blocked in your settings. Allow them, then tap Check again.');
      return;
    }
    if (current.status !== 'ready') return;

    setBusy(true);
    // Call synchronously inside the click handler to preserve iOS Safari PWA user activation.
    const promise = enablePushWithGesture(
      () => bitsApi.getPushKey().then((r) => r.publicKey),
      (sub) => bitsApi.subscribePush(sub),
      false
    );
    void promise
      .then((res) => {
        if (res === 'enabled') {
          clearRegistrationNeedsPush();
          onEnabled();
          return;
        }
        const refreshed = checkPushGate();
        setGate(refreshed);
        if (res === 'denied' || refreshed.status === 'denied') {
          setNote('Notifications were blocked. You can allow them in your device settings.');
        } else {
          setNote('Could not turn on notifications right now. Try again in a moment.');
        }
      })
      .catch(() => {
        setGate(checkPushGate());
        setNote('Could not turn on notifications right now. Try again in a moment.');
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const canPromptPush = !notificationsEnabled && (gate.status === 'ready' || gate.status === 'denied');
  const showIosNeedsHomeScreen = !notificationsEnabled && gate.status === 'ios-needs-homescreen';

  return (
    <Overlay onTapOutside={onClose} className="items-end">
      <motion.div
        ref={box}
        tabIndex={-1}
        data-testid="notification-prompt-popup"
        role="dialog"
        aria-modal="true"
        aria-label={notificationsEnabled ? 'Add bits to your Home Screen' : 'Turn on notifications'}
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%' }}
        transition={{ type: 'spring', stiffness: 360, damping: 34 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full rounded-t-[32px] bg-[var(--bg-grouped)] border-t border-[var(--glass-border)] shadow-2xl px-5 pt-3 pb-7 safe-bottom max-h-[88dvh] overflow-y-auto no-scrollbar space-y-4 outline-none"
      >
        {/* Drag Handle */}
        <div className="flex justify-center">
          <div className="w-10 h-1 rounded-full bg-[var(--label-tertiary)]/45" />
        </div>

        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="w-11 h-11 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center shrink-0">
              {notificationsEnabled ? (
                <Smartphone className="w-5 h-5" />
              ) : gate.status === 'denied' ? (
                <ShieldAlert className="w-5 h-5" />
              ) : showIosNeedsHomeScreen ? (
                <Smartphone className="w-5 h-5" />
              ) : (
                <Bell className="w-5 h-5" />
              )}
            </span>
            <div className="space-y-0.5">
              <h2 className="font-display text-[20px] font-bold tracking-[-0.025em] leading-snug text-[var(--label-primary)]">
                {notificationsEnabled
                  ? 'Add bits to your Home Screen'
                  : gate.status === 'denied'
                    ? 'Turn notifications back on'
                    : showIosNeedsHomeScreen
                      ? 'Install bits & get notifications'
                      : 'Turn on notifications'}
              </h2>
              <p className="text-[13px] leading-snug text-[var(--label-secondary)]">
                {notificationsEnabled
                  ? 'Notifications are on. Add bits to your Home Screen so it opens full screen like an app.'
                  : showIosNeedsHomeScreen
                    ? 'Daily Prompts only stay open for 10 minutes. Add bits to your iPhone Home Screen so you get them right away.'
                    : 'Daily Prompts only stay open for 10 minutes. Turn on notifications so you catch your friends and replies.'}
              </p>
            </div>
          </div>

          <motion.button
            type="button"
            whileTap={{ scale: 0.9 }}
            onClick={() => {
              playSoftTap();
              onClose();
            }}
            aria-label="Close"
            className="tap-area shrink-0 w-8 h-8 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </motion.button>
        </div>

        {notificationsEnabled && (
          <div className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-[16px] bg-[var(--bg-card)] border border-[var(--separator)] text-[12.5px] text-[var(--label-secondary)]">
            <span className="w-6 h-6 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center shrink-0">
              <Check className="w-3.5 h-3.5" />
            </span>
            <span>Notifications are on for this device</span>
          </div>
        )}

        {/* Denied unblock instructions */}
        {!notificationsEnabled && gate.status === 'denied' && (
          <div className="ios-card rounded-[22px] p-4 space-y-2.5">
            <p className="text-[12px] font-bold uppercase tracking-[0.07em] text-[var(--warm-accent)]">
              {os === 'ios' ? 'Unblock on iPhone' : 'Unblock in browser'}
            </p>
            <ol className="space-y-2 text-[13px] text-[var(--label-secondary)] leading-snug">
              {os === 'ios' ? (
                <>
                  <li>1. Open iPhone <strong>Settings</strong> and tap <strong>Notifications</strong>.</li>
                  <li>2. Choose <strong>bits</strong> and switch on <strong>Allow Notifications</strong>.</li>
                  <li>3. Return here and tap <strong>Check again</strong>.</li>
                </>
              ) : (
                <>
                  <li>1. Tap the lock or settings icon in the address bar.</li>
                  <li>2. Open <strong>Permissions</strong> and set <strong>Notifications</strong> to <strong>Allow</strong>.</li>
                  <li>3. Tap <strong>Check again</strong> below.</li>
                </>
              )}
            </ol>
          </div>
        )}

        {/* OS-Aware Home Screen Install Instructions */}
        {standalone ? (
          <div
            data-testid="popup-install-guide"
            data-os={os}
            className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-[16px] bg-[var(--bg-card)] border border-[var(--separator)] text-[12.5px] text-[var(--label-secondary)]"
          >
            <span className="w-6 h-6 rounded-full bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center shrink-0">
              <Check className="w-3.5 h-3.5" />
            </span>
            <span>Installed on your Home Screen</span>
          </div>
        ) : os === 'ios' ? (
          <div
            data-testid="popup-install-guide"
            data-os="ios"
            className="ios-card rounded-[22px] p-4 space-y-2.5 border border-[var(--warm-accent)]/30"
          >
            <div className="flex items-center gap-2 text-[13.5px] font-bold text-[var(--label-primary)]">
              <Share className="w-4 h-4 text-[var(--warm-accent)] shrink-0" />
              <span>How to install on iPhone (Safari)</span>
            </div>
            <ol className="space-y-2 text-[13px] text-[var(--label-secondary)] leading-snug">
              <li className="flex items-start gap-2">
                <span className="w-5 h-5 rounded-full bg-[var(--bg-secondary)] text-[11px] font-bold text-[var(--label-primary)] flex items-center justify-center shrink-0 mt-0.5">
                  1
                </span>
                <span>
                  Open <strong>bits</strong> in <strong>Safari</strong> and tap the{' '}
                  <Share className="inline w-3.5 h-3.5 text-[var(--warm-accent)] -mt-0.5" />{' '}
                  <strong>Share</strong> button at the bottom.
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="w-5 h-5 rounded-full bg-[var(--bg-secondary)] text-[11px] font-bold text-[var(--label-primary)] flex items-center justify-center shrink-0 mt-0.5">
                  2
                </span>
                <span>
                  Scroll down and tap{' '}
                  <PlusSquare className="inline w-3.5 h-3.5 text-[var(--warm-accent)] -mt-0.5" />{' '}
                  <strong>Add to Home Screen</strong>.
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="w-5 h-5 rounded-full bg-[var(--bg-secondary)] text-[11px] font-bold text-[var(--label-primary)] flex items-center justify-center shrink-0 mt-0.5">
                  3
                </span>
                <span>
                  Launch <strong>bits</strong> from your Home Screen to turn on notifications.
                </span>
              </li>
            </ol>
          </div>
        ) : os === 'android' ? (
          <div
            data-testid="popup-install-guide"
            data-os="android"
            className="ios-card rounded-[22px] p-4 space-y-2.5 border border-[var(--warm-accent)]/30"
          >
            <div className="flex items-center gap-2 text-[13.5px] font-bold text-[var(--label-primary)]">
              <Download className="w-4 h-4 text-[var(--warm-accent)] shrink-0" />
              <span>How to install on Android (Chrome)</span>
            </div>
            <ol className="space-y-2 text-[13px] text-[var(--label-secondary)] leading-snug">
              <li className="flex items-start gap-2">
                <span className="w-5 h-5 rounded-full bg-[var(--bg-secondary)] text-[11px] font-bold text-[var(--label-primary)] flex items-center justify-center shrink-0 mt-0.5">
                  1
                </span>
                <span>
                  Tap Chrome&apos;s menu (
                  <MoreVertical className="inline w-3.5 h-3.5 text-[var(--warm-accent)] -mt-0.5" />
                  ) in the top right corner.
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="w-5 h-5 rounded-full bg-[var(--bg-secondary)] text-[11px] font-bold text-[var(--label-primary)] flex items-center justify-center shrink-0 mt-0.5">
                  2
                </span>
                <span>
                  Tap <strong>Install app</strong> (or <strong>Add to Home screen</strong>).
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="w-5 h-5 rounded-full bg-[var(--bg-secondary)] text-[11px] font-bold text-[var(--label-primary)] flex items-center justify-center shrink-0 mt-0.5">
                  3
                </span>
                <span>
                  Open <strong>bits</strong> right from your Home Screen.
                </span>
              </li>
            </ol>
          </div>
        ) : (
          <div
            data-testid="popup-install-guide"
            data-os="desktop"
            className="ios-card rounded-[20px] p-3.5 flex items-start gap-2.5 text-[12.5px] text-[var(--label-secondary)] leading-snug"
          >
            <Laptop className="w-4 h-4 text-[var(--warm-accent)] shrink-0 mt-0.5" />
            <span>
              Install bits on your phone by opening it in <strong>Safari</strong> on iPhone or{' '}
              <strong>Chrome</strong> on Android and adding it to your Home Screen.
            </span>
          </div>
        )}

        {note && <ErrorNote>{note}</ErrorNote>}

        {/* Actions */}
        <div className="space-y-2 pt-1">
          {canPromptPush && (
            <motion.button
              type="button"
              disabled={busy}
              whileTap={{ scale: 0.97 }}
              onClick={handleEnable}
              className="w-full h-12 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[15px] font-bold flex items-center justify-center gap-2 cursor-pointer shadow-md disabled:opacity-60"
            >
              {busy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : gate.status === 'denied' ? (
                <RefreshCw className="w-4 h-4" />
              ) : (
                <Bell className="w-4 h-4" />
              )}
              <span>
                {busy
                  ? 'Enabling…'
                  : gate.status === 'denied'
                    ? 'Check again'
                    : 'Turn on notifications'}
              </span>
            </motion.button>
          )}

          <button
            type="button"
            onClick={() => {
              playSoftTap();
              onClose();
            }}
            className={`w-full h-11 rounded-full text-[14px] font-semibold cursor-pointer ${
              canPromptPush
                ? 'bg-[var(--bg-secondary)] text-[var(--label-primary)]'
                : 'bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] font-bold shadow-md'
            }`}
          >
            {canPromptPush ? 'Not now' : notificationsEnabled ? 'Done' : 'Got it'}
          </button>
        </div>
      </motion.div>
    </Overlay>
  );
};
