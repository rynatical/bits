import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Bell,
  ChevronRight,
  Download,
  LogOut,
  Mail,
  Smartphone,
  SunMoon,
  Trash2,
  UserRound,
  Wrench,
  X,
} from 'lucide-react';
import { bitsApi } from '../api/client';
import { Friend, NotificationPrefs, PushDeviceInfo } from '../types';
import { useBackLayer } from '../utils/backStack';
import {
  checkPushGate,
  clearRegistrationNeedsPush,
  enablePushWithGesture,
  getCurrentEndpointKey,
} from '../utils/pushClient';
import { playSoftTap } from '../utils/sound';
import { Appearance } from '../utils/useAppearance';
import { DebugTools } from './DebugTools';
import { DiscardDialog, Question } from './DiscardDialog';
import { SwitchRow } from './FormParts';
import { NewPostsSetting } from './NewPostSwitches';
import { Overlay, useOverlayFocus } from './Sheet';

interface SettingsSheetProps {
  appearance: Appearance;
  /** From the role the server sends. Only these accounts see the Debug switch and what it opens. */
  isAdmin?: boolean;
  notifPrefs: NotificationPrefs;
  friendsMap: Record<string, Friend>;
  onUpdateNotifPrefs: (patch: Partial<NotificationPrefs>) => void;
  onOpenAccount: () => void;
  onPushDevicesChanged?: () => void;
  onClose: () => void;
  onChooseAppearance: (next: Appearance) => void;
  onExportAllData: () => void;
  onLogout: () => void;
  onShowToast: (msg: string) => void;
}

const APPEARANCES: { id: Appearance; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

const DEBUG_STORAGE_KEY = 'bits_debug';

function readDebugSwitch(): boolean {
  try {
    return window.localStorage.getItem(DEBUG_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

const IosToggle: React.FC<{ checked: boolean; onChange: () => void; label: string }> = ({
  checked,
  onChange,
  label,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    onClick={() => {
      playSoftTap();
      onChange();
    }}
    className={`tap-area relative w-[48px] h-[28px] rounded-full p-[2px] transition-colors duration-200 cursor-pointer shrink-0 ${
      checked ? 'bg-[var(--warm-accent)]' : 'bg-[var(--bg-tertiary)]'
    }`}
  >
    <motion.span
      layout
      transition={{ type: 'spring', stiffness: 520, damping: 32 }}
      className={`block w-[24px] h-[24px] rounded-full shadow-md ${
        checked ? 'bg-[var(--warm-accent-fg)]' : 'bg-white'
      }`}
      style={{ marginLeft: checked ? 'auto' : 0 }}
    />
  </button>
);

export const SettingsSheet: React.FC<SettingsSheetProps> = ({
  appearance,
  isAdmin = false,
  notifPrefs,
  friendsMap,
  onUpdateNotifPrefs,
  onOpenAccount,
  onPushDevicesChanged,
  onClose,
  onChooseAppearance,
  onExportAllData,
  onLogout,
  onShowToast,
}) => {
  useBackLayer(onClose);
  const box = useOverlayFocus(onClose);
  const [devices, setDevices] = useState<PushDeviceInfo[]>([]);
  const [hereDeviceId, setHereDeviceId] = useState<string | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [debugOn, setDebugOn] = useState(readDebugSwitch);
  const debug = isAdmin && debugOn;
  const [question, setQuestion] = useState<Question | null>(null);
  const [waitlistData, setWaitlistData] = useState<{
    pendingCount: number;
    entries: Array<{
      id: string;
      appleIdEmail: string;
      displayName: string;
      deviceType: 'ios' | 'android';
      status: 'pending' | 'invited' | 'joined';
      tappedInBy: Array<{ displayName: string; handle: string }>;
    }>;
    testFlightCsv: string;
  } | null>(null);

  const pushGate = checkPushGate();

  const toggleDebug = () => {
    const next = !debugOn;
    setDebugOn(next);
    try {
      window.localStorage.setItem(DEBUG_STORAGE_KEY, next ? '1' : '0');
    } catch {
      // private mode: the switch still works until the app is closed
    }
  };

  const refreshPushDevices = async () => {
    try {
      const hereKey = await getCurrentEndpointKey();
      const res = await bitsApi.getPushDevices(hereKey);
      setDevices(res.devices);
      setHereDeviceId(res.here?.mine ? res.here.id : null);
    } catch {
      // ignore if offline
    }
  };

  useEffect(() => {
    void refreshPushDevices();
    if (isAdmin) {
      bitsApi
        .getAdminWaitlist()
        .then(setWaitlistData)
        .catch(() => {});
    }
  }, [isAdmin]);

  const handleEnablePush = async () => {
    setPushBusy(true);
    try {
      const res = await enablePushWithGesture(
        () => bitsApi.getPushKey().then((r) => r.publicKey),
        (sub) => bitsApi.subscribePush(sub),
        Boolean(hereDeviceId)
      );
      if (res === 'enabled') {
        clearRegistrationNeedsPush();
        await refreshPushDevices();
        onPushDevicesChanged?.();
        onShowToast('Push notifications enabled on this device');
      } else if (res === 'denied') {
        onShowToast('Notification permission was not granted');
      } else {
        onShowToast('Could not enable push');
      }
    } catch (err: unknown) {
      onShowToast(err instanceof Error ? err.message : 'Could not enable push');
    } finally {
      setPushBusy(false);
    }
  };

  const handleRemoveDevice = async (id: string) => {
    playSoftTap();
    try {
      await bitsApi.unsubscribePush({ id });
      await refreshPushDevices();
      onPushDevicesChanged?.();
      onShowToast('Device removed');
    } catch {
      onShowToast('Could not remove device');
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
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Preferences"
        className="w-full rounded-t-[32px] bg-[var(--bg-grouped)] border-t border-[var(--glass-border)] shadow-2xl overflow-hidden outline-none"
      >
        <div className="pt-2.5 pb-1 flex justify-center">
          <div className="w-9 h-1 rounded-full bg-[var(--label-tertiary)]/45" />
        </div>

        <div className="px-5 py-2 flex items-center justify-between">
          <h3 className="font-display text-[18px] font-bold text-[var(--label-primary)]">
            Preferences
          </h3>
          <motion.button
            type="button"
            whileTap={{ scale: 0.9 }}
            onClick={onClose}
            aria-label="Close"
            className="tap-area w-8 h-8 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </motion.button>
        </div>

        <div className="px-5 pb-7 pt-2 space-y-3.5 safe-bottom max-h-[82dvh] overflow-y-auto no-scrollbar">
          <button
            type="button"
            onClick={() => {
              playSoftTap();
              onOpenAccount();
            }}
            className="ios-card w-full min-h-14 px-4 py-2.5 rounded-[22px] flex items-center gap-2.5 text-left active:bg-[var(--bg-secondary)] cursor-pointer"
          >
            <span className="w-8 h-8 rounded-[10px] bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center shrink-0">
              <UserRound className="w-4 h-4" aria-hidden />
            </span>
            <span className="flex-1 min-w-0">
              <span className="block text-[14px] font-semibold text-[var(--label-primary)]">Account</span>{' '}
              <span className="block text-[11.5px] text-[var(--label-secondary)]">
                Name, password, signed-in devices
              </span>
            </span>
            <ChevronRight className="w-4 h-4 text-[var(--label-tertiary)]" aria-hidden />
          </button>

          {/* Notification Management */}
          <div className="ios-card rounded-[22px] divide-y divide-[var(--separator)] overflow-hidden">
            <div className="px-4 py-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="w-8 h-8 rounded-[10px] bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center shrink-0">
                    <Bell className="w-4 h-4" />
                  </span>
                  <div>
                    <p className="text-[14px] font-semibold text-[var(--label-primary)]">
                      Push Notifications
                    </p>
                    <p className="text-[11px] text-[var(--label-secondary)]">
                      Comments, replies, new posts and the Daily Prompt. You choose which.
                    </p>
                  </div>
                </div>
                {pushGate.status === 'ready' && !hereDeviceId && (
                  <button
                    type="button"
                    disabled={pushBusy}
                    onClick={handleEnablePush}
                    className="tap-area px-3 py-1.5 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[11.5px] font-bold cursor-pointer shrink-0"
                  >
                    {pushBusy ? 'Enabling…' : 'Enable'}
                  </button>
                )}
              </div>

              {pushGate.status !== 'ready' && (
                <p className="text-[11.5px] leading-snug text-[var(--label-secondary)] bg-[var(--bg-secondary)] rounded-[12px] px-3 py-2">
                  {pushGate.message}
                </p>
              )}

              {devices.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  {devices.map((d) => (
                    <div
                      key={d.id}
                      className="flex items-center justify-between gap-2 rounded-[12px] bg-[var(--bg-secondary)] px-3 py-2 text-[12px]"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Smartphone className="w-3.5 h-3.5 text-[var(--warm-accent)] shrink-0" />
                        <div className="min-w-0">
                          <p className="font-semibold text-[var(--label-primary)] truncate">
                            {d.label} {d.id === hereDeviceId ? '(This phone)' : ''}
                          </p>
                          {debug && (
                            <p className="text-[10.5px] text-[var(--label-tertiary)] truncate">
                              {d.service} · #{d.endpointKey.slice(0, 8)}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleRemoveDevice(d.id)}
                          aria-label="Remove device"
                          className="tap-area w-7 h-7 rounded-full bg-[var(--bg-card)] text-[var(--label-tertiary)] flex items-center justify-center cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {(
              [
                { key: 'replies', label: 'Replies to your posts', desc: 'Comments & voice replies' },
                { key: 'mentions', label: '@Mentions in comments', desc: 'When a friend tags your handle' },
                { key: 'videoReplies', label: 'Video Replies', desc: 'Direct video responses to your bits' },
                { key: 'nfcConnects', label: 'New Friends', desc: 'When someone joins your circle' },
                { key: 'dailyPrompt', label: 'Daily 10-Min Prompt', desc: 'Random awake-hours nudge' },
              ] as const
            ).map((item) => (
              <SwitchRow
                key={item.key}
                label={item.label}
                detail={item.desc}
                checked={notifPrefs[item.key]}
                onChange={() => {
                  playSoftTap();
                  onUpdateNotifPrefs({ [item.key]: !notifPrefs[item.key] });
                }}
              />
            ))}
            <NewPostsSetting
              enabled={notifPrefs.newPosts}
              onChange={(newPosts) => onUpdateNotifPrefs({ newPosts })}
              friendsMap={friendsMap}
            />
          </div>

          {/* Appearance & admin tools */}
          <div className="ios-card rounded-[22px] divide-y divide-[var(--separator)] overflow-hidden">
            <div className="px-4 py-3 space-y-2.5">
              <div className="flex items-center gap-3">
                <span className="w-8 h-8 rounded-[10px] bg-[var(--bg-secondary)] text-[var(--label-primary)] flex items-center justify-center shrink-0">
                  <SunMoon className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <p className="text-[14px] font-semibold text-[var(--label-primary)]">Appearance</p>
                  <p className="text-[11.5px] text-[var(--label-secondary)]">
                    Auto follows this phone&apos;s light or dark mode
                  </p>
                </div>
              </div>
              <div
                role="radiogroup"
                aria-label="Appearance"
                className="grid grid-cols-3 p-1 rounded-[14px] bg-[var(--bg-secondary)]"
              >
                {APPEARANCES.map(({ id, label }) => (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={appearance === id}
                    onClick={() => {
                      playSoftTap();
                      onChooseAppearance(id);
                    }}
                    className={`tap-area py-1.5 rounded-[10px] text-[12.5px] font-semibold cursor-pointer transition-colors ${
                      appearance === id
                        ? 'bg-[var(--bg-card)] text-[var(--label-primary)] shadow-2xs'
                        : 'text-[var(--label-secondary)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {isAdmin && (
              <>
                {waitlistData && waitlistData.entries.length > 0 && (
                  <div className="px-4 py-3 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="w-8 h-8 rounded-[10px] bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center shrink-0">
                          <Mail className="w-4 h-4" />
                        </span>
                        <div className="min-w-0">
                          <p className="text-[14px] font-semibold text-[var(--label-primary)]">
                            Waiting for an iPhone app
                          </p>
                          <p className="text-[11.5px] text-[var(--label-secondary)]">
                            {`${waitlistData.entries.length} ${
                              waitlistData.entries.length === 1 ? 'person' : 'people'
                            }, ${waitlistData.entries.filter((w) => w.status === 'joined').length} with an account`}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          playSoftTap();
                          const blob = new Blob([waitlistData.testFlightCsv], { type: 'text/csv' });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = `bits-iphone-app-${new Date().toISOString().slice(0, 10)}.csv`;
                          a.click();
                          URL.revokeObjectURL(url);
                          onShowToast('List downloaded');
                        }}
                        className="tap-area px-3 py-1 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[11.5px] font-bold cursor-pointer shrink-0"
                      >
                        Download list
                      </button>
                    </div>
                    <div className="space-y-1.5 max-h-36 overflow-y-auto no-scrollbar">
                      {waitlistData.entries.map((w) => (
                        <div
                          key={w.id}
                          className="rounded-[12px] bg-[var(--bg-secondary)] px-3 py-2 flex items-center justify-between gap-2 text-[12px]"
                        >
                          <div className="min-w-0">
                            <p className="font-semibold text-[var(--label-primary)] truncate">{w.appleIdEmail}</p>
                            {w.tappedInBy.length > 0 && (
                              <p className="text-[11.5px] text-[var(--label-secondary)] truncate">
                                {`Invited by ${w.tappedInBy.map((t) => `@${t.handle}`).join(', ')}`}
                              </p>
                            )}
                          </div>
                          <span className="text-[11.5px] font-semibold text-[var(--label-secondary)] shrink-0">
                            {{ pending: 'No account yet', invited: 'Invited', joined: 'Has an account' }[w.status]}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="px-4 py-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="w-8 h-8 rounded-[10px] bg-[var(--bg-secondary)] text-[var(--label-primary)] flex items-center justify-center shrink-0">
                      <Wrench className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-[14px] font-semibold text-[var(--label-primary)]">Debug</p>
                      <p className="text-[11.5px] text-[var(--label-secondary)]">
                        Testing and server tools, on this phone only
                      </p>
                    </div>
                  </div>
                  <IosToggle checked={debugOn} onChange={toggleDebug} label="Debug" />
                </div>

                {debug && <DebugTools hereDeviceId={hereDeviceId} onAsk={setQuestion} onShowToast={onShowToast} />}
              </>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <motion.button
              type="button"
              whileTap={{ scale: 0.97 }}
              onClick={() => {
                playSoftTap();
                onExportAllData();
              }}
              className="h-11 rounded-full bg-[var(--bg-secondary)] text-[var(--label-primary)] text-[13px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>Download my data</span>
            </motion.button>

            <motion.button
              type="button"
              whileTap={{ scale: 0.97 }}
              onClick={() => {
                playSoftTap();
                onLogout();
              }}
              className="h-11 rounded-full bg-[var(--bg-secondary)] text-[var(--danger)] text-[13px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              <span>Sign Out</span>
            </motion.button>
          </div>
        </div>
      </motion.div>

      <AnimatePresence>
        {question && (
          <DiscardDialog
            danger={false}
            {...question}
            onCancel={() => setQuestion(null)}
            onConfirm={() => {
              setQuestion(null);
              question.onConfirm();
            }}
          />
        )}
      </AnimatePresence>
    </Overlay>
  );
};
