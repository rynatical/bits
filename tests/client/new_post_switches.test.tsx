// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitsApi, BitsApiError } from '../../src/api/client.ts';
import { FriendMenu } from '../../src/components/FriendMenu.tsx';
import { NewPostsSetting } from '../../src/components/NewPostSwitches.tsx';
import { Friend, NotificationPrefs } from '../../src/types.ts';
import * as pushClient from '../../src/utils/pushClient.ts';

const friend = (id: string, firstName: string) =>
  ({ id, firstName, name: `${firstName} Friend`, handle: id, initials: firstName[0], avatarGradient: '#333' }) as Friend;
const ben = friend('ben', 'Ben');
const cleo = friend('cleo', 'Cleo');
const offline = new BitsApiError('No connection. Check your internet and try again.', 0);
const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

/** What the server knows and what this phone allows */
let world: { newPosts: boolean; off: string[]; phoneOn: boolean; gate: pushClient.PushGateState };

beforeEach(() => {
  world = { newPosts: true, off: [], phoneOn: true, gate: { status: 'ready' } };
  vi.spyOn(pushClient, 'checkPushGate').mockImplementation(() => world.gate);
  vi.spyOn(pushClient, 'getCurrentEndpointKey').mockResolvedValue('0123456789abcdef');
  vi.spyOn(bitsApi, 'getPushDevices').mockImplementation(async () => ({
    devices: [],
    here: { on: world.phoneOn, mine: world.phoneOn, id: null, label: null },
  }));
  vi.spyOn(bitsApi, 'getNotifPrefs').mockImplementation(async () => ({
    prefs: { newPosts: world.newPosts } as NotificationPrefs,
    postsOffFor: world.off,
  }));
  vi.spyOn(bitsApi, 'setFriendPosts').mockImplementation(async (id, on) => {
    world.off = on ? world.off.filter((x) => x !== id) : [...world.off, id];
    return { postsOffFor: world.off };
  });
  vi.spyOn(bitsApi, 'updateNotifPrefs').mockImplementation(async (patch) => {
    world.newPosts = patch.newPosts ?? world.newPosts;
    return { prefs: { newPosts: world.newPosts } as NotificationPrefs };
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('"Notify me when Ben posts" in the menu of a friend', () => {
  /** It is there at once, but shows nothing before it has loaded. */
  const loaded = async () => {
    const toggle = await screen.findByRole('switch', { name: 'Notify me when Ben posts' });
    await waitFor(() =>
      expect(toggle.matches(':enabled') || screen.queryByText(/^(Notifications are off|You turned off)/)).toBeTruthy()
    );
    return toggle;
  };
  const open = async () => {
    render(<FriendMenu friend={ben} onClose={vi.fn()} onRemoved={vi.fn()} />);
    return loaded();
  };

  it('shows whether it is on, and switches it, above "Remove from circle"', async () => {
    const toggle = await open();
    expect(toggle).toBeChecked();
    const remove = screen.getByRole('button', { name: 'Remove from circle' });
    expect(toggle.compareDocumentPosition(remove) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(bitsApi.setFriendPosts).toHaveBeenLastCalledWith('ben', false);
    await waitFor(() => expect(toggle).toBeEnabled());
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    expect(bitsApi.setFriendPosts).toHaveBeenLastCalledWith('ben', true);
  });

  it('goes back and says so when switching fails', async () => {
    const toggle = await open();
    vi.spyOn(bitsApi, 'setFriendPosts').mockRejectedValue(offline);
    fireEvent.click(toggle);
    expect(await screen.findByRole('alert')).toHaveTextContent('No connection');
    expect(toggle).toBeChecked();
  });

  it('never looks on while notifications are off on this phone, and turns them on', async () => {
    world.phoneOn = false;
    vi.spyOn(bitsApi, 'getPushKey').mockResolvedValue({ publicKey: 'k' });
    vi.spyOn(pushClient, 'enablePushOnThisDevice').mockResolvedValue({
      endpoint: 'https://push.example/1',
      keys: { p256dh: 'p', auth: 'a' },
    });
    const subscribe = vi.spyOn(bitsApi, 'subscribePush').mockImplementation(async () => {
      world.phoneOn = true;
      return { ok: true, device: {} as never };
    });
    const toggle = await open();
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeDisabled();
    expect(screen.getByText('Notifications are off on this phone.')).toBeInTheDocument();

    tap('Turn on');
    await waitFor(() => expect(toggle).toBeChecked());
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Notifications are off on this phone.')).toBeNull();
    expect(bitsApi.setFriendPosts).not.toHaveBeenCalled();
  });

  it('explains what to do when they cannot be turned on from here', async () => {
    world.phoneOn = false;
    world.gate = { status: 'denied', message: 'Notifications are blocked in your settings.' };
    expect(await open()).not.toBeChecked();
    expect(screen.getByText(/Notifications are blocked in your settings\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Turn on' })).toBeNull();
  });

  it('says so when permission is not given', async () => {
    world.phoneOn = false;
    vi.spyOn(bitsApi, 'getPushKey').mockResolvedValue({ publicKey: 'k' });
    vi.spyOn(pushClient, 'enablePushOnThisDevice').mockRejectedValue(new Error('Notification permission was not granted'));
    await open();
    tap('Turn on');
    expect(await screen.findByRole('alert')).toHaveTextContent('bits is not allowed to send notifications on this phone.');
  });

  it('never looks on while new posts are off altogether, and turns those on', async () => {
    world.newPosts = false;
    const toggle = await open();
    expect(toggle).not.toBeChecked();
    expect(screen.getByText('You turned off new posts from all friends.')).toBeInTheDocument();
    tap('Turn on');
    await waitFor(() => expect(toggle).toBeChecked());
    expect(bitsApi.updateNotifPrefs).toHaveBeenCalledWith({ newPosts: true });
  });

  it('can be tried again when it could not be loaded, and removing still works', async () => {
    const load = vi.spyOn(bitsApi, 'getNotifPrefs').mockRejectedValueOnce(offline);
    render(<FriendMenu friend={ben} onClose={vi.fn()} onRemoved={vi.fn()} />);
    expect(await screen.findByText(/^No connection/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove from circle' })).toBeEnabled();
    tap('Try again');
    expect(await loaded()).toBeChecked();
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('"New posts from friends" in Settings', () => {
  const open = (enabled = true) => {
    const onChange = vi.fn();
    const view = render(<NewPostsSetting enabled={enabled} onChange={onChange} friendsMap={{ ben, cleo }} />);
    return { ...view, onChange };
  };

  it('is one switch, with nothing below it while nobody is turned off', async () => {
    const { onChange } = open();
    const toggle = screen.getByRole('switch', { name: 'New posts from friends' });
    expect(toggle).toBeChecked();
    await waitFor(() => expect(bitsApi.getNotifPrefs).toHaveBeenCalled());
    expect(screen.queryByText('Turned off for')).toBeNull();
    fireEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it('lists the friends that are turned off, and turns one back on', async () => {
    world.off = ['ben', 'cleo', 'gone'];
    open();
    expect(await screen.findByText('Turned off for')).toBeInTheDocument();
    expect(screen.getByText('Cleo Friend')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Turn on for/ })).toHaveLength(2);
    tap('Turn on for Ben Friend');
    await waitFor(() => expect(screen.queryByText('Ben Friend')).toBeNull());
    expect(bitsApi.setFriendPosts).toHaveBeenCalledWith('ben', true);
    expect(screen.getByText('Cleo Friend')).toBeInTheDocument();
  });

  it('hides the list while everything is off anyway', async () => {
    world.off = ['ben'];
    open(false);
    await waitFor(() => expect(bitsApi.getNotifPrefs).toHaveBeenCalled());
    expect(screen.queryByText('Ben Friend')).toBeNull();
  });
});
