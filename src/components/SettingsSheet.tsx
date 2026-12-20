import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Bell,
  Clock,
  Cpu,
  Download,
  KeyRound,
  Loader2,
  LogOut,
  Mail,
  Moon,
  RefreshCw,
  Shield,
  Smartphone,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { bitsApi } from '../api/client';
import { NotificationPrefs, PushDeviceInfo, UpdateStatusInfo } from '../types';
import {
  checkPushGate,
  enablePushOnThisDevice,
  getCurrentEndpointKey,
} from '../utils/pushClient';
import { playSoftTap } from '../utils/sound';

interface SettingsSheetProps {
  darkMode: boolean;
  promptWindowOpen: boolean;
  pqcKeyId?: string;
  isAdmin?: boolean;
  notifPrefs: NotificationPrefs;
  onUpdateNotifPrefs: (patch: Partial<NotificationPrefs>) => void;
  onClose: () => void;
  onToggleDark: () => void;
  onTriggerPrivacyShieldDemo: () => void;
  onSimulatePromptPush: () => void;
  onTogglePromptWindowState: () => void;
  onExportAllData: () => void;
  onLogout: () => void;
  onShowToast: (msg: string) => void;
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
    className={`relative w-[48px] h-[28px] rounded-full p-[2px] transition-colors duration-200 cursor-pointer shrink-0 ${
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
  darkMode,
  promptWindowOpen,
  pqcKeyId,
  isAdmin = false,
  notifPrefs,
  onUpdateNotifPrefs,
  onClose,
  onToggleDark,
  onTriggerPrivacyShieldDemo,
  onSimulatePromptPush,
  onTogglePromptWindowState,
  onExportAllData,
  onLogout,
  onShowToast,
}) => {
  const [devices, setDevices] = useState<PushDeviceInfo[]>([]);
  const [hereDeviceId, setHereDeviceId] = useState<string | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatusInfo | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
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
        .getUpdateStatus()
        .then(setUpdateStatus)
        .catch(() => {});
      bitsApi
        .getAdminWaitlist()
        .then(setWaitlistData)
        .catch(() => {});
    }
  }, [isAdmin]);

  const handleEnablePush = async () => {
    setPushBusy(true);
    try {
      const { publicKey } = await bitsApi.getPushKey();
      const sub = await enablePushOnThisDevice(publicKey, Boolean(hereDeviceId));
      await bitsApi.subscribePush(sub);
      await refreshPushDevices();
      onShowToast('Push notifications enabled on this device');
    } catch (err: unknown) {
      onShowToast(err instanceof Error ? err.message : 'Could not enable push');
    } finally {
      setPushBusy(false);
    }
  };

  const handleTestPush = async (id: string) => {
    setPushBusy(true);
    try {
      const res = await bitsApi.testPush(id);
      if (res.ok) onShowToast('Test push sent to this device');
      else onShowToast(res.error ?? 'Push failed');
      await refreshPushDevices();
    } catch (err: unknown) {
      onShowToast(err instanceof Error ? err.message : 'Test push failed');
    } finally {
      setPushBusy(false);
    }
  };

  const handleRemoveDevice = async (id: string) => {
    playSoftTap();
    try {
      await bitsApi.unsubscribePush({ id });
      await refreshPushDevices();
      onShowToast('Device removed');
    } catch {
      onShowToast('Could not remove device');
    }
  };

  const handleCheckUpdates = async () => {
    setUpdateBusy(true);
    try {
      const snap = await bitsApi.checkUpdates();
      setUpdateStatus(snap);
      onShowToast(
        snap.updateAvailable
          ? `Update available (${snap.commitsBehind} new commit${snap.commitsBehind === 1 ? '' : 's'})`
          : snap.lastError ?? 'bits is up to date'
      );
    } catch (err: unknown) {
      onShowToast(err instanceof Error ? err.message : 'Update check failed');
    } finally {
      setUpdateBusy(false);
    }
  };

  const handleApplyUpdate = async () => {
    setUpdateBusy(true);
    try {
      const res = await bitsApi.applyUpdate();
      setUpdateStatus(res.snapshot);
      onShowToast(res.message);
    } catch (err: unknown) {
      onShowToast(err instanceof Error ? err.message : 'Update blocked');
    } finally {
      setUpdateBusy(false);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={onClose}
      className="absolute inset-0 z-50 flex items-end justify-center bg-black/55 backdrop-blur-xs"
    >
      <motion.div
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%' }}
        transition={{ type: 'spring', stiffness: 360, damping: 34 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full rounded-t-[32px] bg-[var(--bg-grouped)] border-t border-[var(--glass-border)] shadow-2xl overflow-hidden"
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
            className="w-8 h-8 rounded-full bg-[var(--bg-secondary)] text-[var(--label-secondary)] flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </motion.button>
        </div>

        <div className="px-5 pb-7 pt-2 space-y-3.5 safe-bottom max-h-[82dvh] overflow-y-auto no-scrollbar">
          {/* Notification Management — strictly interaction-driven, ZERO post-share spam */}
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
                      Interactions &amp; prompts only — never post-share spam
                    </p>
                  </div>
                </div>
                {pushGate.status === 'ready' && !hereDeviceId && (
                  <button
                    type="button"
                    disabled={pushBusy}
                    onClick={handleEnablePush}
                    className="px-3 py-1.5 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[11.5px] font-bold cursor-pointer shrink-0"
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
                          <p className="text-[10.5px] text-[var(--label-tertiary)] truncate">
                            {d.service} · #{d.endpointKey.slice(0, 8)}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleTestPush(d.id)}
                          className="px-2 py-1 rounded-full bg-[var(--bg-card)] text-[11px] font-semibold text-[var(--warm-accent)] cursor-pointer"
                        >
                          Test
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveDevice(d.id)}
                          aria-label="Remove device"
                          className="w-7 h-7 rounded-full bg-[var(--bg-card)] text-[var(--label-tertiary)] flex items-center justify-center cursor-pointer"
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
                { key: 'nfcConnects', label: 'NFC Circle Connects', desc: 'When someone joins your circle' },
                { key: 'dailyPrompt', label: 'Daily 10-Min Prompt', desc: 'Random awake-hours nudge' },
              ] as const
            ).map((item) => (
              <div key={item.key} className="px-4 py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[13.5px] font-semibold text-[var(--label-primary)]">
                    {item.label}
                  </p>
                  <p className="text-[11px] text-[var(--label-secondary)]">{item.desc}</p>
                </div>
                <IosToggle
                  checked={notifPrefs[item.key]}
                  onChange={() => onUpdateNotifPrefs({ [item.key]: !notifPrefs[item.key] })}
                  label={item.label}
                />
              </div>
            ))}
          </div>

          {/* Appearance, Prompt Demo, PQC & Updates */}
          <div className="ios-card rounded-[22px] divide-y divide-[var(--separator)] overflow-hidden">
            <div className="px-4 py-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <span className="w-8 h-8 rounded-[10px] bg-[var(--bg-secondary)] text-[var(--label-primary)] flex items-center justify-center shrink-0">
                  {darkMode ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
                </span>
                <div className="min-w-0">
                  <p className="text-[14px] font-semibold text-[var(--label-primary)]">
                    True OLED Dark Mode
                  </p>
                  <p className="text-[11.5px] text-[var(--label-secondary)]">
                    Switch between pure black &amp; crisp light mode
                  </p>
                </div>
              </div>
              <IosToggle checked={darkMode} onChange={onToggleDark} label="True OLED Dark Mode" />
            </div>

            <button
              type="button"
              onClick={() => {
                playSoftTap();
                onClose();
                onSimulatePromptPush();
              }}
              className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left cursor-pointer"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="w-8 h-8 rounded-[10px] bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center shrink-0">
                  <Bell className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <p className="text-[14px] font-semibold text-[var(--label-primary)]">
                    Preview Prompt Notification
                  </p>
                  <p className="text-[11.5px] text-[var(--label-secondary)]">
                    &ldquo;Time to share a bit of yourself — 10 minutes left&rdquo;
                  </p>
                </div>
              </div>
              <span className="text-[12px] font-semibold text-[var(--warm-accent)] shrink-0">
                Send
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                playSoftTap();
                onClose();
                onTogglePromptWindowState();
              }}
              className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left cursor-pointer"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="w-8 h-8 rounded-[10px] bg-[var(--bg-secondary)] text-[var(--label-primary)] flex items-center justify-center shrink-0">
                  <Clock className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <p className="text-[14px] font-semibold text-[var(--label-primary)]">
                    {promptWindowOpen ? 'Simulate Window Expired' : 'Reset 10-Min Window'}
                  </p>
                  <p className="text-[11.5px] text-[var(--label-secondary)]">
                    {promptWindowOpen
                      ? 'Switch top pill to "See answers" (no late post)'
                      : 'Restart 10:00 live countdown'}
                  </p>
                </div>
              </div>
              <span className="text-[12px] font-semibold text-[var(--warm-accent)] shrink-0">
                {promptWindowOpen ? 'Expire' : 'Reset'}
              </span>
            </button>

            <div className="px-4 py-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <span className="w-8 h-8 rounded-[10px] bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center shrink-0">
                  <KeyRound className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <p className="text-[14px] font-semibold text-[var(--label-primary)]">
                    Post-Quantum Session
                  </p>
                  <p className="text-[11px] text-[var(--label-secondary)]">
                    ML-KEM-768 + X25519 · {pqcKeyId ? `Key #${pqcKeyId.slice(0, 8)}` : 'Active'}
                  </p>
                </div>
              </div>
              <span className="text-[11px] font-bold text-[var(--warm-accent)] shrink-0">
                Active
              </span>
            </div>

            <div className="px-4 py-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <span className="w-8 h-8 rounded-[10px] bg-[var(--bg-secondary)] text-[var(--label-primary)] flex items-center justify-center shrink-0">
                  <Cpu className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <p className="text-[14px] font-semibold text-[var(--label-primary)]">
                    720p Medium-Light Media
                  </p>
                  <p className="text-[11.5px] text-[var(--label-secondary)]">
                    On-device compression · Low-res blur proxies · 120Hz cache
                  </p>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                onClose();
                onTriggerPrivacyShieldDemo();
              }}
              className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left cursor-pointer"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="w-8 h-8 rounded-[10px] bg-[var(--bg-secondary)] text-[var(--label-primary)] flex items-center justify-center shrink-0">
                  <Shield className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <p className="text-[14px] font-semibold text-[var(--label-primary)]">
                    Test Screenshot Protection
                  </p>
                  <p className="text-[11.5px] text-[var(--label-secondary)]">
                    Preview privacy blur shield
                  </p>
                </div>
              </div>
              <span className="text-[12px] font-semibold text-[var(--warm-accent)] shrink-0">
                Preview
              </span>
            </button>

            {/* Graceful Git Updates (GC Hub style — admin controls) */}
            {isAdmin && (
              <>
                <div className="px-4 py-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-8 h-8 rounded-[10px] bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center shrink-0">
                        <Mail className="w-4 h-4" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-[14px] font-semibold text-[var(--label-primary)]">
                          TestFlight Waitlist
                        </p>
                        <p className="text-[11px] text-[var(--label-secondary)]">
                          {waitlistData
                            ? `${waitlistData.pendingCount} pending · ${waitlistData.entries.length} total Apple IDs`
                            : 'Loading waitlist…'}
                        </p>
                      </div>
                    </div>
                    {waitlistData && waitlistData.entries.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          playSoftTap();
                          const blob = new Blob([waitlistData.testFlightCsv], { type: 'text/csv' });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = `bits-testflight-waitlist-${new Date().toISOString().slice(0, 10)}.csv`;
                          a.click();
                          URL.revokeObjectURL(url);
                          onShowToast('Downloaded TestFlight CSV (Apple IDs)');
                        }}
                        className="px-3 py-1 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[11.5px] font-bold cursor-pointer shrink-0"
                      >
                        Export CSV
                      </button>
                    )}
                  </div>
                  {waitlistData && waitlistData.entries.length > 0 && (
                    <div className="space-y-1.5 max-h-36 overflow-y-auto no-scrollbar">
                      {waitlistData.entries.slice(0, 8).map((w) => (
                        <div
                          key={w.id}
                          className="rounded-[12px] bg-[var(--bg-secondary)] px-3 py-2 flex items-center justify-between gap-2 text-[11.5px]"
                        >
                          <div className="min-w-0">
                            <p className="font-semibold text-[var(--label-primary)] truncate">
                              {w.appleIdEmail}
                            </p>
                            <p className="text-[10.5px] text-[var(--label-tertiary)] truncate">
                              {w.tappedInBy.length > 0
                                ? `Tapped in by ${w.tappedInBy.map((t) => `@${t.handle}`).join(', ')}`
                                : 'Direct signup'}{' '}
                              · {w.deviceType.toUpperCase()}
                            </p>
                          </div>
                          <span className="text-[10.5px] font-semibold uppercase tracking-wide text-[var(--warm-accent)] shrink-0">
                            {w.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="px-4 py-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="w-8 h-8 rounded-[10px] bg-[var(--bg-secondary)] text-[var(--label-primary)] flex items-center justify-center shrink-0">
                      <RefreshCw className={`w-4 h-4 ${updateBusy ? 'animate-spin' : ''}`} />
                    </span>
                    <div className="min-w-0">
                      <p className="text-[14px] font-semibold text-[var(--label-primary)]">
                        Server Updates (Git)
                      </p>
                      <p className="text-[11px] text-[var(--label-secondary)]">
                        v{updateStatus?.currentVersion ?? '1.0.0'}
                        {updateStatus?.currentSha ? ` · ${updateStatus.currentSha}` : ''}
                        {updateStatus?.dirty ? ' · dirty tree' : ''}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={updateBusy}
                    onClick={handleCheckUpdates}
                    className="px-3 py-1 rounded-full bg-[var(--bg-secondary)] text-[11.5px] font-semibold text-[var(--label-primary)] cursor-pointer shrink-0 flex items-center gap-1"
                  >
                    {updateBusy && <Loader2 className="w-3 h-3 animate-spin" />}
                    <span>Check</span>
                  </button>
                </div>
                {updateStatus?.updateAvailable && (
                  <button
                    type="button"
                    disabled={updateBusy}
                    onClick={handleApplyUpdate}
                    className="w-full h-9 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[12.5px] font-bold cursor-pointer"
                  >
                    Install Update &amp; Graceful Restart ({updateStatus.commitsBehind} behind)
                  </button>
                )}
                </div>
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
              <span>Export JSON</span>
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
    </motion.div>
  );
};
