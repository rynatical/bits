import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronRight, Copy, KeyRound, Lock, MonitorSmartphone, Trash2, UserRound } from 'lucide-react';
import { ApiUser, bitsApi, BitsApiError, holdOtherRequests } from '../api/client';
import { OpenInvite, SignedInDevice } from '../types';
import { inTime, isUnclear, pause, sendAgainIfUnclear, useAttemptId, useFindOut, useRequest } from '../utils/attempt';
import { plainError } from '../utils/plainError';
import { playSoftTap } from '../utils/sound';
import { isTooLong, TEXT_LIMITS } from '../utils/textLimits';
import { timeAgo } from '../utils/timeLabels';
import { codeIsSaved, noteCodeTrouble } from '../utils/unsavedCode';
import { useList } from '../utils/useList';
import { ConfirmDialog, ErrorNote } from './ConfirmDialog';
import { CharactersLeft, LoadFailed, Loading, PrimaryButton, TextField } from './FormParts';
import { HoldButton } from './HoldButton';
import { alreadyGoneIsFine } from './ItemMenu';
import { losePlace } from './OpenInvitesSheet';
import { PullToRefresh } from './PullToRefresh';
import { Sheet } from './Sheet';

interface AccountSheetProps {
  user: { handle: string; name: string };
  firstPage?: AccountPage;
  onClose: () => void;
  onRenamed: (user: ApiUser) => void;
  /** The account is gone and this device is signed out: show the start screen. */
  onAccountDeleted: () => void;
  onShowToast: (message: string) => void;
}

export type AccountPage = 'home' | 'name' | 'password' | 'devices' | 'code' | 'delete';

const MIN_PASSWORD = 8;

/** Everything about your account in one place: name, password, devices, recovery code, deleting it. */
export const AccountSheet: React.FC<AccountSheetProps> = (props) => {
  const { user, onClose, firstPage = 'home' } = props;
  const [page, setPage] = useState<AccountPage>(firstPage);
  const back = () => setPage('home');

  // Known before the password or devices page opens, so that its words do not change under somebody's eyes
  const [invites, setInvites] = useState<OpenInvite[] | null>(null);
  const asksForInvites = page === 'home' || page === 'password' || page === 'devices';
  useEffect(() => {
    if (asksForInvites) bitsApi.getOpenInvites().then((res) => setInvites(res.invites), () => {});
  }, [asksForInvites]);

  if (page === 'name') return <NamePage {...props} onBack={back} />;
  if (page === 'password') return <PasswordPage {...props} invites={invites} onBack={back} onMakeNewCode={() => setPage('code')} />;
  if (page === 'devices') return <DevicesPage invites={invites} onInvitesCleared={() => setInvites([])} onClose={onClose} onBack={back} />;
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

/** Remembered at once, in case the app is closed before it is known. */
function useCodeMayBeDead(unsure: boolean, handle: string) {
  useEffect(() => {
    if (unsure) noteCodeTrouble(handle, 'unsure');
  }, [unsure, handle]);
}

/** What is asked before a page is left, if something would be lost by that. */
interface LeavingQuestion {
  title: string;
  text: string;
  confirmLabel: string;
  cancelLabel: string;
}
const notSaved = (what: string, unsure = false): LeavingQuestion => ({
  title: 'Discard this?',
  text: `Your new ${what} ${unsure ? 'may not be' : "isn't"} saved.`,
  confirmLabel: 'Discard',
  cancelLabel: 'Keep editing',
});

const FormPage: React.FC<{
  title: string;
  busy: boolean;
  question?: LeavingQuestion | false;
  onClose: () => void;
  onBack: () => void;
  onSubmit: () => void;
  children: React.ReactNode;
}> = ({ title, busy, question, onClose, onBack, onSubmit, children }) => {
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const leave = (go: () => void) => (busy ? undefined : () => (question ? setLeaving(() => go) : go()));
  return (
    <>
      <Sheet tall title={title} onClose={leave(onClose)} onBack={leave(onBack)}>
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
      {question && leaving && (
        <ConfirmDialog
          title={question.title}
          text={question.text}
          confirmLabel={question.confirmLabel}
          cancelLabel={question.cancelLabel}
          onConfirm={leaving}
          onClose={() => setLeaving(null)}
        />
      )}
    </>
  );
};

const Note: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="px-1 text-[14px] leading-relaxed text-[var(--label-secondary)]">{children}</p>
);

const PasswordField: React.FC<{
  label: string;
  value: string;
  onChange: (value: string) => void;
  isNew?: boolean;
  hint?: string;
  readOnly?: boolean;
}> = ({ label, value, onChange, isNew, hint, readOnly }) => (
  <TextField
    readOnly={readOnly}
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
  const { busy, error, unsure, run } = useRequest();
  const canSave = Boolean(name.trim()) && name.trim() !== user.name && !isTooLong(name, TEXT_LIMITS.name);
  const save = () =>
    void run(async () => {
      const res = await bitsApi.updateProfile({ displayName: name.trim() });
      onRenamed(res.user);
      onShowToast('Name changed');
      onBack();
    });
  return (
    <FormPage
      title="Change name"
      {...{ busy, onClose, onBack }}
      question={name.trim() !== user.name && notSaved('name', unsure)}
      onSubmit={save}
    >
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

/** `invites` is null while it is not known which are open. */
const PasswordPage: React.FC<PageProps & { invites: OpenInvite[] | null; onMakeNewCode: () => void }> = ({
  user,
  invites,
  onClose,
  onBack,
  onMakeNewCode,
  onShowToast,
}) => {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [made, setMade] = useState<{ code: string; signedOut: string } | null>(null);
  const { busy, error, unsure, run } = useRequest();
  const attemptId = useAttemptId();
  useCodeMayBeDead(unsure, user.handle);

  const change = (signal: AbortSignal) => bitsApi.changePassword(current, next, attemptId(current, next), signal);
  const save = (quietly = false) =>
    run(async () => {
      const { signedOut: count, recoveryCode } = await (quietly ? inTime(change) : sendAgainIfUnclear(change));
      const signedOut = count === 0 ? '' : `${count} other ${count === 1 ? 'device was' : 'devices were'} signed out`;
      if (recoveryCode) {
        noteCodeTrouble(user.handle, 'missing');
        return setMade({ code: recoveryCode, signedOut });
      }
      onShowToast(signedOut ? `Password changed. ${signedOut}.` : 'Password changed');
      onBack();
    }, { quietly });
  useFindOut(unsure, () => void save(true));
  useEffect(() => {
    holdOtherRequests(busy || unsure);
    return () => holdOtherRequests(false);
  }, [busy, unsure]);

  if (made) {
    return (
      <NewCodeSheet code={made.code} handle={user.handle} replacesOldAtOnce onSaved={onBack} onMakeNew={onMakeNewCode}>
        Your password is changed{made.signedOut && `, and ${made.signedOut}`}. The recovery code you had does not work
        any more. If you forget your password, this new one is the only way back into your account. You won&apos;t see
        it again.
      </NewCodeSheet>
    );
  }

  return (
    <FormPage
      title="Password"
      {...{ busy, onClose, onBack }}
      question={
        unsure
          ? {
              title: 'Leave without knowing?',
              text: 'Your password may already be the new one. If bits asks you to sign in, try the new one first.',
              confirmLabel: 'Leave',
              cancelLabel: 'Stay here',
            }
          : Boolean(next) && notSaved('password')
      }
      onSubmit={() => void save()}
    >
      <Note>
        Your other devices are signed out{whatInvitesEnd(invites)}This device stays signed in. If you have a recovery
        code, a new one takes its place.
      </Note>
      {/* Tells password managers which account this is */}
      <input type="text" autoComplete="username" value={user.handle} readOnly hidden />
      {/* Anything else would be another attempt, and could not find out about this one */}
      <PasswordField label="Current password" value={current} onChange={setCurrent} readOnly={unsure || busy} />
      <PasswordField
        readOnly={unsure || busy}
        label="New password"
        value={next}
        onChange={setNext}
        isNew
        hint={`At least ${MIN_PASSWORD} characters`}
      />
      {error && (
        <ErrorNote>
          {error}
          {unsure && ' Your password may already be the new one. bits keeps trying and tells you here.'}
        </ErrorNote>
      )}
      <PrimaryButton type="submit" busy={busy} disabled={!current || next.length < MIN_PASSWORD}>
        {unsure ? 'Try again' : 'Change password'}
      </PrimaryButton>
    </FormPage>
  );
};

function whatInvitesEnd(invites: OpenInvite[] | null): string {
  if (!invites) return ', and invite links you have shared stop working. ';
  if (invites.length === 0) return '. ';
  const which = invites.length === 1 ? 'your open invite stops' : `your ${invites.length} open invites stop`;
  return `, and ${which} working. ${losePlace(invites)}`;
}

function othersSignOutText(invites: OpenInvite[] | null): string {
  const base = 'It takes your password to sign in there again. Notifications stop there too, and all open invites end.';
  const waiting = invites ? losePlace(invites).trim() : '';
  return waiting ? `${base} ${waiting}` : base;
}

const loadDevices = async () => (await bitsApi.getDevices()).sessions;

const DevicesPage: React.FC<{
  invites: OpenInvite[] | null;
  onInvitesCleared: () => void;
  onClose: () => void;
  onBack: () => void;
}> = ({ invites, onInvitesCleared, onClose, onBack }) => {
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
          text={
            leaving === 'others'
              ? othersSignOutText(invites)
              : 'It takes your password to sign in there again. Notifications stop there too.'
          }
          confirmLabel="Sign out"
          onConfirm={async () => {
            if (leaving === 'others') {
              await bitsApi.signOutOtherDevices();
              onInvitesCleared();
            } else {
              await alreadyGoneIsFine(bitsApi.signOutDevice(leaving.id));
            }
            setItems((list) => list?.filter((d) => d.current || (leaving !== 'others' && d.id !== leaving.id)) ?? null);
          }}
          onClose={() => setLeaving(null)}
        />
      )}
    </>
  );
};

/** Shows a recovery code for the only time. No way out but "Done": closing by accident would lose the only copy. */
const NewCodeSheet: React.FC<{
  code: string;
  handle: string;
  /** True when the previous code already ended at once (such as a password change). */
  replacesOldAtOnce?: boolean;
  onSaved: () => void;
  onMakeNew: () => void;
  children: React.ReactNode;
}> = ({ code, handle, replacesOldAtOnce = false, onSaved, onMakeNew, children }) => {
  useLayoutEffect(() => {
    if (replacesOldAtOnce) noteCodeTrouble(handle, 'missing'); // in case the app is closed now
  }, [handle, replacesOldAtOnce]);
  const [saved, setSaved] = useState(false);
  const [codeEnded, setCodeEnded] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  const { busy, error, run } = useRequest();
  const copy = () =>
    navigator.clipboard.writeText(code).then(
      () => setCopied(true),
      () => setCopied(false)
    );
  const confirmSaved = () =>
    void run(async () => {
      try {
        await bitsApi.recoveryCodeSaved(code);
      } catch (err) {
        if (err instanceof BitsApiError && err.status === 409 && err.code === 'CODE_ENDED') {
          setCodeEnded(true);
        }
        throw err;
      }
      codeIsSaved();
      onSaved();
    });
  return (
    <Sheet tall title="Save your new code">
      <div className="pb-4 space-y-4">
        <Note>{children}</Note>
        <div className="ios-card rounded-[22px] p-5 space-y-3.5 text-center">
          <p className="font-mono text-[17px] font-bold tracking-[0.06em] py-3 px-2 rounded-[14px] bg-[var(--bg-secondary)] text-[var(--warm-accent)] select-all [overflow-wrap:anywhere]">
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
        {!codeEnded && (
          <label className="min-h-11 px-1 flex items-center gap-3 text-[14px] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={saved}
              disabled={busy}
              onChange={(e) => setSaved(e.target.checked)}
              className="w-5 h-5 accent-[var(--warm-accent)]"
            />
            I saved this code
          </label>
        )}
        {error && <ErrorNote>{error}</ErrorNote>}
        {codeEnded ? (
          <PrimaryButton onClick={onMakeNew}>Make a new code</PrimaryButton>
        ) : (
          <PrimaryButton busy={busy} disabled={!saved} onClick={confirmSaved}>
            Done
          </PrimaryButton>
        )}
      </div>
    </Sheet>
  );
};

const RecoveryCodePage: React.FC<PageProps> = ({ user, onClose, onBack }) => {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState<string | null>(null);
  const { busy, error, run, reset } = useRequest();
  const attemptId = useAttemptId();

  if (code) {
    return (
      <NewCodeSheet
        code={code}
        handle={user.handle}
        onSaved={onBack}
        onMakeNew={() => {
          setCode(null);
          setPassword('');
          reset();
        }}
      >
        If you forget your password, this code is the only way back into your account. Your old code keeps working until
        you save this one. You won&apos;t see it again.
      </NewCodeSheet>
    );
  }

  const make = () =>
    void run(async () => setCode((await bitsApi.newRecoveryCode(password, attemptId(password))).recoveryCode));
  return (
    <FormPage title="New recovery code" {...{ busy, onClose, onBack }} onSubmit={make}>
      <Note>
        The recovery code gets you back in when you forget your password. Your old code keeps working until you save the
        new one.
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
  const mayBeGone = useRef(false);
  const deleteIt = async () => {
    const isSignedOut = (err: unknown) => err instanceof BitsApiError && err.status === 401;
    try {
      await bitsApi.deleteAccount(password);
    } catch (err) {
      if (isUnclear(err)) {
        mayBeGone.current = true;
        await pause(300);
      }
      // Then it shows in whether this phone is still signed in
      const isGone =
        mayBeGone.current && (isSignedOut(err) || (await bitsApi.me().then(() => false, isSignedOut)));
      if (!isGone) throw err;
    }
    onAccountDeleted();
  };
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
          onConfirm={deleteIt}
        />
      </div>
    </Sheet>
  );
};

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
