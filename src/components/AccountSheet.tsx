import React, { useRef, useState } from 'react';
import { Check, ChevronRight, Copy, KeyRound, Lock, MonitorSmartphone, Trash2, UserRound } from 'lucide-react';
import { ApiUser, bitsApi } from '../api/client';
import { SignedInDevice } from '../types';
import { plainError } from '../utils/plainError';
import { playSoftTap } from '../utils/sound';
import { isTooLong, TEXT_LIMITS } from '../utils/textLimits';
import { timeAgo } from '../utils/timeLabels';
import { useList } from '../utils/useList';
import { ConfirmDialog, ErrorNote } from './ConfirmDialog';
import { CharactersLeft, LoadFailed, Loading, PrimaryButton, TextField } from './FormParts';
import { HoldButton } from './HoldButton';
import { alreadyGoneIsFine } from './ItemMenu';
import { PullToRefresh } from './PullToRefresh';
import { Sheet } from './Sheet';

interface AccountSheetProps {
  user: { handle: string; name: string };
  onClose: () => void;
  onRenamed: (user: ApiUser) => void;
  /** The account is gone and this device is signed out: show the start screen. */
  onAccountDeleted: () => void;
  onShowToast: (message: string) => void;
}

type Page = 'home' | 'name' | 'password' | 'devices' | 'code' | 'delete';

const MIN_PASSWORD = 8;

/** Everything about your account in one place: name, password, devices, recovery code, deleting it. */
export const AccountSheet: React.FC<AccountSheetProps> = (props) => {
  const { user, onClose } = props;
  const [page, setPage] = useState<Page>('home');
  const back = () => setPage('home');

  if (page === 'name') return <NamePage {...props} onBack={back} />;
  if (page === 'password') return <PasswordPage {...props} onBack={back} />;
  if (page === 'devices') return <DevicesPage onClose={onClose} onBack={back} />;
  if (page === 'code') return <RecoveryCodePage {...props} onBack={back} />;
  if (page === 'delete') return <DeletePage {...props} onBack={back} />;

  const rows = [
    { page: 'name', label: 'Name', detail: user.name, icon: UserRound },
    { page: 'password', label: 'Password', icon: Lock },
    { page: 'devices', label: 'Signed-in devices', icon: MonitorSmartphone },
    { page: 'code', label: 'New recovery code', icon: KeyRound },
    { page: 'delete', label: 'Delete account', icon: Trash2, danger: true },
  ] as const;
  return (
    <Sheet tall title="Account" onClose={onClose}>
      <div className="pb-4 space-y-3">
        <p className="px-1 text-[13px] text-[var(--label-secondary)]">@{user.handle}</p>
        <div className="ios-card rounded-[22px] overflow-hidden divide-y divide-[var(--separator)]">
          {rows.map((row) => (
            <button
              key={row.page}
              type="button"
              onClick={() => {
                playSoftTap();
                setPage(row.page);
              }}
              className={`w-full h-14 px-4 flex items-center gap-3 text-left text-[15px] font-semibold active:bg-[var(--bg-secondary)] cursor-pointer ${
                'danger' in row ? 'text-[var(--danger)]' : 'text-[var(--label-primary)]'
              }`}
            >
              <row.icon className={`w-5 h-5 ${'danger' in row ? '' : 'text-[var(--warm-accent)]'}`} aria-hidden />
              <span className="flex-1">{row.label}</span>
              {'detail' in row && (
                <span className="max-w-[45%] truncate text-[14px] font-normal text-[var(--label-secondary)]">
                  {row.detail}
                </span>
              )}
              <ChevronRight className="w-4 h-4 text-[var(--label-tertiary)]" aria-hidden />
            </button>
          ))}
        </div>
      </div>
    </Sheet>
  );
};

type PageProps = AccountSheetProps & { onBack: () => void };

/** Runs one request at a time and says in plain words why it failed. */
function useRequest() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const run = async (request: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await request();
    } catch (err) {
      setError(plainError(err));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { busy, error, run };
}

const FormPage: React.FC<{
  title: string;
  busy: boolean;
  onClose: () => void;
  onBack: () => void;
  onSubmit: () => void;
  children: React.ReactNode;
}> = ({ title, busy, onClose, onBack, onSubmit, children }) => (
  <Sheet tall title={title} onClose={busy ? undefined : onClose} onBack={busy ? undefined : onBack}>
    <form
      className="pb-4 space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      {children}
    </form>
  </Sheet>
);

const Note: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="px-1 text-[14px] leading-relaxed text-[var(--label-secondary)]">{children}</p>
);

const PasswordField: React.FC<{
  label: string;
  value: string;
  onChange: (value: string) => void;
  isNew?: boolean;
  hint?: string;
}> = ({ label, value, onChange, isNew, hint }) => (
  <TextField
    label={label}
    hint={hint}
    type="password"
    autoComplete={isNew ? 'new-password' : 'current-password'}
    maxLength={128}
    value={value}
    onChange={(e) => onChange(e.target.value)}
  />
);

const NamePage: React.FC<PageProps> = ({ user, onClose, onBack, onRenamed, onShowToast }) => {
  const [name, setName] = useState(user.name);
  const { busy, error, run } = useRequest();
  const canSave = Boolean(name.trim()) && name.trim() !== user.name && !isTooLong(name, TEXT_LIMITS.name);
  const save = () =>
    void run(async () => {
      const res = await bitsApi.updateProfile({ displayName: name.trim() });
      onRenamed(res.user);
      onShowToast('Name changed');
      onBack();
    });
  return (
    <FormPage title="Change name" {...{ busy, onClose, onBack }} onSubmit={save}>
      <TextField
        label="Name"
        autoComplete="name"
        readOnly={busy}
        value={name}
        onChange={(e) => setName(e.target.value)}
        hint={`Your friends see this name. You still sign in as @${user.handle}.`}
      />
      <CharactersLeft text={name} max={TEXT_LIMITS.name} />
      {error && <ErrorNote>{error}</ErrorNote>}
      <PrimaryButton type="submit" busy={busy} disabled={!canSave}>
        Save
      </PrimaryButton>
    </FormPage>
  );
};

const PasswordPage: React.FC<PageProps> = ({ user, onClose, onBack, onShowToast }) => {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const { busy, error, run } = useRequest();
  const save = () =>
    void run(async () => {
      const { signedOut } = await bitsApi.changePassword(current, next);
      onShowToast(
        signedOut === 0
          ? 'Password changed'
          : `Password changed. ${signedOut} other ${signedOut === 1 ? 'device was' : 'devices were'} signed out.`
      );
      onBack();
    });
  return (
    <FormPage title="Password" {...{ busy, onClose, onBack }} onSubmit={save}>
      <Note>
        Your other devices are signed out, and invite links you have shared stop working. This device stays
        signed in.
      </Note>
      {/* Tells password managers which account this is */}
      <input type="text" autoComplete="username" value={user.handle} readOnly hidden />
      <PasswordField label="Current password" value={current} onChange={setCurrent} />
      <PasswordField
        label="New password"
        value={next}
        onChange={setNext}
        isNew
        hint={`At least ${MIN_PASSWORD} characters`}
      />
      {error && <ErrorNote>{error}</ErrorNote>}
      <PrimaryButton type="submit" busy={busy} disabled={!current || next.length < MIN_PASSWORD}>
        Change password
      </PrimaryButton>
    </FormPage>
  );
};

const loadDevices = async () => (await bitsApi.getDevices()).sessions;

const DevicesPage: React.FC<{ onClose: () => void; onBack: () => void }> = ({ onClose, onBack }) => {
  const { items, setItems, error, retry, refresh } = useList<SignedInDevice>(loadDevices);
  const [leaving, setLeaving] = useState<SignedInDevice | 'others' | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const others = items?.filter((d) => !d.current) ?? [];
  return (
    <>
      <Sheet
        tall
        title="Signed-in devices"
        onClose={onClose}
        onBack={onBack}
        scrollRef={scrollRef}
        overlay={<PullToRefresh refresh={refresh} scrollRef={scrollRef} top="0px" />}
      >
        {error && !items ? (
          <LoadFailed message={error} onRetry={retry} />
        ) : !items ? (
          <Loading />
        ) : (
          <div className="pb-4 space-y-3">
            <div className="ios-card rounded-[22px] overflow-hidden divide-y divide-[var(--separator)]">
              {items.map((device) => (
                <div key={device.id} className="min-h-16 pl-4 pr-2.5 py-2 flex items-center gap-3">
                  <div className="flex-1 min-w-0">
                    <p className="text-[14.5px] font-semibold truncate">{device.name}</p>
                    <p className="text-[12.5px] text-[var(--label-secondary)]">
                      {device.current ? 'This device' : `Last used ${lowerFirst(timeAgo(device.lastSeenAt))}`}
                    </p>
                  </div>
                  {!device.current && (
                    <button
                      type="button"
                      aria-label={`Sign out ${device.name}`}
                      onClick={() => setLeaving(device)}
                      className="shrink-0 h-11 px-3 text-[13.5px] font-semibold text-[var(--danger)] cursor-pointer"
                    >
                      Sign out
                    </button>
                  )}
                </div>
              ))}
            </div>
            {others.length > 0 && (
              <button
                type="button"
                onClick={() => setLeaving('others')}
                className="w-full h-11 text-[14px] font-semibold text-[var(--danger)] cursor-pointer"
              >
                Sign out all other devices
              </button>
            )}
            <Note>Don&apos;t know one of these? Sign it out and change your password.</Note>
          </div>
        )}
      </Sheet>
      {leaving && (
        <ConfirmDialog
          title={leaving === 'others' ? 'Sign out all other devices?' : `Sign out ${leaving.name}?`}
          text="It takes your password to sign in there again. Notifications stop there too."
          confirmLabel="Sign out"
          onConfirm={async () => {
            if (leaving === 'others') await bitsApi.signOutOtherDevices();
            else await alreadyGoneIsFine(bitsApi.signOutDevice(leaving.id));
            setItems((list) => list?.filter((d) => d.current || (leaving !== 'others' && d.id !== leaving.id)) ?? null);
          }}
          onClose={() => setLeaving(null)}
        />
      )}
    </>
  );
};

const RecoveryCodePage: React.FC<PageProps> = ({ user, onClose, onBack }) => {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  const { busy, error, run } = useRequest();

  if (code) {
    const copy = () =>
      navigator.clipboard.writeText(code).then(
        () => setCopied(true),
        () => setCopied(false)
      );
    // No way out but "Done": closing by accident would lose the only copy
    return (
      <Sheet tall title="Save your new code">
        <div className="pb-4 space-y-4">
          <Note>
            If you forget your password, this code is the only way back into your account. You won&apos;t see it
            again.
          </Note>
          <div className="ios-card rounded-[22px] p-5 space-y-3.5 text-center">
            <p className="font-mono text-[17px] font-bold tracking-[0.06em] py-3 px-2 rounded-[14px] bg-[var(--bg-secondary)] text-[var(--warm-accent)] select-all break-all">
              {code}
            </p>
            <button
              type="button"
              onClick={() => void copy()}
              className="w-full h-11 rounded-full bg-[var(--bg-secondary)] text-[14px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {copied ? (
                <Check className="w-4 h-4 text-[var(--warm-accent)]" aria-hidden />
              ) : (
                <Copy className="w-4 h-4" aria-hidden />
              )}
              {copied ? 'Copied' : 'Copy'}
            </button>
            {copied === false && <Note>Copying does not work here. Press and hold the code, or write it down.</Note>}
          </div>
          <label className="min-h-11 px-1 flex items-center gap-3 text-[14px] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={saved}
              onChange={(e) => setSaved(e.target.checked)}
              className="w-5 h-5 accent-[var(--warm-accent)]"
            />
            I saved this code
          </label>
          <PrimaryButton disabled={!saved} onClick={onBack}>
            Done
          </PrimaryButton>
        </div>
      </Sheet>
    );
  }

  const make = () => void run(async () => setCode((await bitsApi.newRecoveryCode(password)).recoveryCode));
  return (
    <FormPage title="New recovery code" {...{ busy, onClose, onBack }} onSubmit={make}>
      <Note>
        The recovery code gets you back in when you forget your password. Your old code stops working as soon as you
        make a new one.
      </Note>
      <input type="text" autoComplete="username" value={user.handle} readOnly hidden />
      <PasswordField label="Password" value={password} onChange={setPassword} />
      {error && <ErrorNote>{error}</ErrorNote>}
      <PrimaryButton type="submit" busy={busy} disabled={!password}>
        Make a new code
      </PrimaryButton>
    </FormPage>
  );
};

const DeletePage: React.FC<PageProps> = ({ user, onClose, onBack, onAccountDeleted }) => {
  const [password, setPassword] = useState('');
  return (
    <Sheet tall title="Delete account" onClose={onClose} onBack={onBack}>
      <div className="pb-4 space-y-4">
        <Note>
          This deletes your account and everything you shared: all your photos, videos, Talks, comments and answers,
          and what others wrote under them. Your friends stop seeing you. Nobody can bring it back, and your
          handle cannot be used again.
        </Note>
        <Note>
          The nightly backup keeps deleted things for up to 14 days. After that they are gone there too.
        </Note>
        <form onSubmit={(e) => e.preventDefault()}>
          <input type="text" autoComplete="username" value={user.handle} readOnly hidden />
          <PasswordField label="Password" value={password} onChange={setPassword} />
        </form>
        <HoldButton
          label="Hold to delete my account"
          hint="Keep holding to delete"
          word={user.handle}
          shortLabel="Delete"
          disabled={!password}
          onConfirm={async () => {
            await bitsApi.deleteAccount(password);
            onAccountDeleted();
          }}
        />
      </div>
    </Sheet>
  );
};

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
