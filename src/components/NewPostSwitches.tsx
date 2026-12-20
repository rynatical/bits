import React, { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { bitsApi } from '../api/client';
import { Friend } from '../types';
import { plainError } from '../utils/plainError';
import { playSoftTap } from '../utils/sound';
import { NotAllowedError, usePhoneNotifications } from '../utils/usePhoneNotifications';
import { Avatar } from './Avatar';
import { ErrorNote } from './ConfirmDialog';
import { SwitchRow } from './FormParts';

const explain = (err: unknown) => (err instanceof NotAllowedError ? err.message : plainError(err));

/** "Notify me when Ben posts", in the menu of a friend. Ben is never told. */
export const FriendPostsSwitch: React.FC<{ friend: Friend }> = ({ friend }) => {
  const [settings, setSettings] = useState<{ allOn: boolean; friendOn: boolean } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const phone = usePhoneNotifications();

  const load = useCallback(() => {
    setLoadError(null);
    bitsApi.getNotifPrefs().then(
      ({ prefs, postsOffFor }) =>
        setSettings({ allOn: prefs.newPosts !== false, friendOn: !postsOffFor.includes(friend.id) }),
      (err: unknown) => setLoadError(plainError(err))
    );
  }, [friend.id]);
  useEffect(load, [load]);

  const attempt = async (work: () => Promise<unknown>) => {
    playSoftTap();
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(explain(err));
    } finally {
      setBusy(false);
    }
  };

  if (loadError) {
    return (
      <div className="ios-card rounded-[22px] pl-4 pr-2 py-2 flex items-center gap-2">
        <p className="flex-1 text-[13px] text-[var(--label-secondary)]">{loadError}</p>
        <SmallButton onClick={load}>Try again</SmallButton>
      </div>
    );
  }

  const ready = settings !== null && phone.on !== null;
  const blocked = !ready
    ? null
    : !phone.on
      ? { why: 'Notifications are off on this phone.', how: phone.obstacle, fix: phone.turnOn }
      : !settings.allOn
        ? {
            why: 'You turned off new posts from all friends.',
            how: null,
            fix: async () => {
              await bitsApi.updateNotifPrefs({ newPosts: true });
              setSettings({ ...settings, allOn: true });
            },
          }
        : null;

  const toggle = () => {
    if (!settings) return;
    const friendOn = !settings.friendOn;
    setSettings({ ...settings, friendOn });
    void attempt(() =>
      bitsApi.setFriendPosts(friend.id, friendOn).catch((err: unknown) => {
        setSettings(settings);
        throw err;
      })
    );
  };

  return (
    <div className="space-y-2">
      <div className="ios-card rounded-[22px] overflow-hidden">
        <SwitchRow
          label={`Notify me when ${friend.firstName} posts`}
          // Never on while nothing would arrive
          checked={ready && !blocked && settings.friendOn}
          disabled={!ready || busy || blocked !== null}
          onChange={toggle}
        />
        {blocked && (
          <div className="pl-4 pr-2 pb-2 -mt-1 flex items-center gap-2">
            <p className="flex-1 min-h-11 flex flex-col justify-center text-[13px] leading-snug text-[var(--label-secondary)]">
              <span>{blocked.why}</span>
              {blocked.how && <span>{blocked.how}</span>}
            </p>
            {!blocked.how && (
              <SmallButton busy={busy} onClick={() => void attempt(blocked.fix)}>
                Turn on
              </SmallButton>
            )}
          </div>
        )}
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
};

interface NewPostsSettingProps {
  enabled: boolean;
  onChange: (enabled: boolean) => void;
  friendsMap: Record<string, Friend>;
}

/** "New posts from friends" in Settings, with the friends you turned off below it. */
export const NewPostsSetting: React.FC<NewPostsSettingProps> = ({ enabled, onChange, friendsMap }) => {
  const [off, setOff] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    bitsApi.getNotifPrefs().then(
      (res) => setOff(res.postsOffFor),
      () => {} // the switch above still works; the list is an extra
    );
  }, []);

  const turnOn = async (friendId: string) => {
    playSoftTap();
    setError(null);
    try {
      setOff((await bitsApi.setFriendPosts(friendId, true)).postsOffFor);
    } catch (err) {
      setError(plainError(err));
    }
  };

  const people = off.flatMap((id) => friendsMap[id] ?? []);
  return (
    <div>
      <SwitchRow
        label="New posts from friends"
        detail="When a friend shares something"
        checked={enabled}
        onChange={() => {
          playSoftTap();
          onChange(!enabled);
        }}
      />
      {enabled && people.length > 0 && (
        <div className="pl-4 pr-2 pb-2 space-y-1">
          <p className="text-[12.5px] text-[var(--label-secondary)]">Turned off for</p>
          {people.map((friend) => (
            <div key={friend.id} className="min-h-11 flex items-center gap-2.5">
              <Avatar friend={friend} size="sm" />
              <span className="flex-1 min-w-0 truncate text-[14px] font-medium">{friend.name}</span>
              <SmallButton label={`Turn on for ${friend.name}`} onClick={() => void turnOn(friend.id)}>
                Turn on
              </SmallButton>
            </div>
          ))}
          {error && <ErrorNote>{error}</ErrorNote>}
        </div>
      )}
    </div>
  );
};

const SmallButton: React.FC<{ onClick: () => void; busy?: boolean; label?: string; children: React.ReactNode }> = ({
  onClick,
  busy = false,
  label,
  children,
}) => (
  <button
    type="button"
    disabled={busy}
    onClick={onClick}
    aria-label={label}
    className="shrink-0 h-11 px-3 text-[13.5px] font-semibold text-[var(--warm-accent)] flex items-center gap-1.5 cursor-pointer"
  >
    {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden />}
    {children}
  </button>
);
