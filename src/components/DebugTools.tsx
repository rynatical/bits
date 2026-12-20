import React, { useEffect, useState } from 'react';
import { Bell, KeyRound, Loader2, RefreshCw, Send, Server } from 'lucide-react';
import { bitsApi } from '../api/client';
import { establishPqcSession } from '../crypto/pqcClient';
import { UpdateStatusInfo } from '../types';
import { playSoftTap } from '../utils/sound';
import type { Question } from './DiscardDialog';

const messageOf = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);
const mb = (bytes: number) => `${(bytes / 1_048_576).toFixed(1)} MB`;

function formatUptime(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h > 0 ? `${h} h ${m} min` : `${m} min`;
}

const ToolRow: React.FC<{
  icon: React.ReactNode;
  title: string;
  detail: React.ReactNode;
  action: string;
  busy?: boolean;
  disabled?: boolean;
  onAction: () => void;
}> = ({ icon, title, detail, action, busy = false, disabled = false, onAction }) => (
  <div className="px-4 py-3 flex items-center justify-between gap-3">
    <div className="flex items-center gap-3 min-w-0">
      <span className="w-8 h-8 rounded-[10px] bg-[var(--warm-tint)] text-[var(--warm-accent)] flex items-center justify-center shrink-0">
        {icon}
      </span>
      <div className="min-w-0">
        <p className="text-[14px] font-semibold text-[var(--label-primary)]">{title}</p>
        <p className="text-[11px] leading-snug text-[var(--label-secondary)]">{detail}</p>
      </div>
    </div>
    <button
      type="button"
      disabled={busy || disabled}
      aria-label={title.startsWith(action) ? title : `${action}: ${title}`}
      onClick={() => {
        playSoftTap();
        onAction();
      }}
      className="tap-area px-3 py-1 rounded-full bg-[var(--bg-secondary)] text-[11.5px] font-semibold text-[var(--label-primary)] cursor-pointer disabled:cursor-default disabled:opacity-50 shrink-0 flex items-center gap-1"
    >
      {busy && <Loader2 className="w-3 h-3 animate-spin" />}
      {action}
    </button>
  </div>
);

/** What the Debug switch opens. Only rendered for admins; the server refuses everyone else on every route here. */
export const DebugTools: React.FC<{
  /** This phone's entry in the person's notification devices, when they are on here. */
  hereDeviceId: string | null;
  onAsk: (question: Question) => void;
  onShowToast: (msg: string) => void;
}> = ({ hereDeviceId, onAsk, onShowToast }) => {
  const [busy, setBusy] = useState<'prompt' | 'push' | 'update' | 'handshake' | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatusInfo | null>(null);
  const [status, setStatus] = useState<Awaited<ReturnType<typeof bitsApi.getAdminStatus>> | null>(null);
  const [handshake, setHandshake] = useState('Not tested yet');

  const loadStatus = () => {
    bitsApi
      .getAdminStatus()
      .then(setStatus)
      .catch((err: unknown) => onShowToast(messageOf(err, 'Could not read the server status')));
  };
  useEffect(() => {
    loadStatus();
    bitsApi.getUpdateStatus().then(setUpdateStatus).catch(() => {});
  }, []);

  const run = async (what: NonNullable<typeof busy>, work: () => Promise<void>, failed: string) => {
    setBusy(what);
    try {
      await work();
    } catch (err: unknown) {
      onShowToast(messageOf(err, failed));
    } finally {
      setBusy(null);
    }
  };

  const sendPrompt = () =>
    run(
      'prompt',
      async () => {
        await bitsApi.triggerPrompt();
        onShowToast('Daily Prompt sent to everyone');
        loadStatus();
      },
      'Could not send the Daily Prompt'
    );

  const sendTestPush = () =>
    run(
      'push',
      async () => {
        if (!hereDeviceId) return;
        const res = await bitsApi.testPush(hereDeviceId);
        onShowToast(res.ok ? 'Test notification sent to this phone' : res.error ?? 'The test notification failed');
      },
      'Could not send the test notification'
    );

  const checkUpdates = () =>
    run(
      'update',
      async () => {
        const snap = await bitsApi.checkUpdates();
        setUpdateStatus(snap);
        onShowToast(
          snap.updateAvailable
            ? `Update available (${snap.commitsBehind} new commit${snap.commitsBehind === 1 ? '' : 's'})`
            : snap.lastError ?? 'bits is up to date'
        );
      },
      'Update check failed'
    );

  const applyUpdate = () =>
    run(
      'update',
      async () => {
        const res = await bitsApi.applyUpdate();
        setUpdateStatus(res.snapshot);
        onShowToast(res.message);
      },
      'Update blocked'
    );

  const testHandshake = () =>
    run(
      'handshake',
      async () => {
        setHandshake('Failed');
        const session = await establishPqcSession();
        setHandshake(`${session.verified ? 'Verified' : 'Not verified'} · key #${session.keyId.slice(0, 8)}`);
      },
      'Handshake failed'
    );

  return (
    <>
      <ToolRow
        icon={<Send className="w-4 h-4" />}
        title="Send a Daily Prompt to everyone now"
        detail="All members get a notification and 10 minutes to answer"
        action="Send"
        busy={busy === 'prompt'}
        onAction={() =>
          onAsk({
            title: 'Send to everyone?',
            text: "All members get a notification right now, whatever time it is for them, and 10 minutes to answer. Everybody's answers to the current prompt, and the replies to them, are deleted for good.",
            confirmLabel: 'Send to everyone',
            cancelLabel: 'Cancel',
            onConfirm: () => void sendPrompt(),
          })
        }
      />

      <ToolRow
        icon={<Bell className="w-4 h-4" />}
        title="Send a test notification to this phone"
        detail={hereDeviceId ? 'Only this phone gets it' : 'Turn on notifications on this phone first'}
        action="Send"
        busy={busy === 'push'}
        disabled={!hereDeviceId}
        onAction={() => void sendTestPush()}
      />

      <div>
        <ToolRow
          icon={<RefreshCw className={`w-4 h-4 ${busy === 'update' ? 'animate-spin' : ''}`} />}
          title="Server Updates"
          detail={
            updateStatus
              ? `v${updateStatus.currentVersion}${updateStatus.currentSha ? ` · ${updateStatus.currentSha}` : ''}${
                  updateStatus.dirty ? ' · local changes' : ''
                }`
              : 'Loading…'
          }
          action="Check"
          busy={busy === 'update'}
          onAction={() => void checkUpdates()}
        />
        {updateStatus?.updateAvailable && (
          <div className="px-4 pb-3">
            <button
              type="button"
              disabled={busy === 'update'}
              onClick={() => {
                playSoftTap();
                onAsk({
                  title: 'Install the update?',
                  text: 'bits restarts for everybody and is away for about a minute.',
                  confirmLabel: 'Install and restart',
                  cancelLabel: 'Not now',
                  onConfirm: () => void applyUpdate(),
                });
              }}
              className="tap-area w-full h-9 rounded-full bg-[var(--warm-accent)] text-[var(--warm-accent-fg)] text-[12.5px] font-bold cursor-pointer"
            >
              Install Update &amp; Restart ({updateStatus.commitsBehind} behind)
            </button>
          </div>
        )}
      </div>

      <ToolRow
        icon={<Server className="w-4 h-4" />}
        title="Server Status"
        detail={
          status
            ? `Up ${formatUptime(status.uptimeSec)} · Daily Prompt ${status.prompt.todayState}, ${status.prompt.awakeHoursLabel} · ${mb(status.cache.diskUsageBytes)} of media · ${
                status.cache.cachedItems
              } files (${mb(status.cache.cachedBytes)}) in memory`
            : 'Loading…'
        }
        action="Refresh"
        onAction={loadStatus}
      />

      <ToolRow
        icon={<KeyRound className="w-4 h-4" />}
        title="Post-Quantum Handshake"
        detail={`ML-KEM-768 + X25519 · ${handshake} · Not used for posts or media yet`}
        action="Test"
        busy={busy === 'handshake'}
        onAction={() => void testHandshake()}
      />
    </>
  );
};
