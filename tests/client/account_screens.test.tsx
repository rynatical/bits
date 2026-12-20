// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitsApi } from '../../src/api/client.ts';
import { AuthView } from '../../src/components/AuthView.tsx';
import { CircleTab } from '../../src/components/CircleTab.tsx';
import { LandingPage } from '../../src/components/LandingPage.tsx';
import { ProfileView } from '../../src/components/ProfileView.tsx';
import { SettingsSheet } from '../../src/components/SettingsSheet.tsx';
import { FeedPost, Friend } from '../../src/types.ts';

const FAKE = /demo|simulat|sample|720p|post-quantum|ML-KEM|preview prompt/i;
const DEBUG = /Send a Daily Prompt|test notification|Server Updates|Server Status|Handshake/i;

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('signing up needs an invite', () => {
  const auth = (props: Partial<React.ComponentProps<typeof AuthView>> = {}) =>
    render(<AuthView accentColor="#fff" onAuthComplete={vi.fn()} {...props} />);

  it('offers only signing in to someone who was not invited', () => {
    const { container } = auth({ initialMode: 'register' });
    expect(screen.queryByRole('button', { name: 'Create' })).toBeNull();
    expect(screen.queryByLabelText(/Display Name/i)).toBeNull();
    expect(screen.getByText(/bits is invite-only/i)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(FAKE);
  });

  it('names every field, for a screen reader and for a tap on the words', () => {
    auth();
    const fields = () => screen.getAllByText(/^(Handle|Password|New Password|Saved Recovery Code.*)$/).map((words) => {
      const field = words.closest('label')?.control;
      return [words.textContent, field?.getAttribute('autocomplete')];
    });
    expect(fields()).toEqual([['Handle', 'username'], ['Password', 'current-password']]);
    expect(screen.getByLabelText('Handle')).toHaveAttribute('autocomplete', 'username');
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: 'Forgot password' }));
    expect(screen.getByLabelText('New Password')).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText(/Saved Recovery Code/)).toHaveAttribute('type', 'text');
  });

  it('offers an account to an invited person, without asking for an email', () => {
    const { container } = auth({
      initialMode: 'register',
      inviteContext: { code: 'c', inviterName: 'Maya', inviterHandle: 'maya' },
    });
    expect(screen.getByRole('button', { name: 'Create' })).toBeInTheDocument();
    expect(screen.getByLabelText(/Display Name/i)).toBeInTheDocument();
    expect(container.querySelector('input[type="email"]')).toBeNull();
    expect(screen.queryByText(/invite-only/i)).toBeNull();
  });

  it('signs up a phone that joined the waitlist with the token it kept', async () => {
    window.localStorage.setItem('bits_waitlist_claim_v1', JSON.stringify({ claimToken: 'tok', inviterName: 'Maya' }));
    const register = vi.spyOn(bitsApi, 'register').mockRejectedValue(new Error('taken'));
    const { container } = auth();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    fireEvent.submit(container.querySelector('form')!);
    await waitFor(() =>
      expect(register).toHaveBeenCalledWith(expect.objectContaining({ waitlistClaimToken: 'tok' }), expect.any(AbortSignal))
    );
  });

  it('lets the first account of a new server be made', () => {
    auth({ firstAccount: true });
    expect(screen.getByRole('button', { name: 'Create' })).toBeInTheDocument();
  });

  it('only shows Create Account on the welcome page where it can work', () => {
    const { rerender, container } = render(
      <LandingPage accentColor="#fff" onGetStarted={vi.fn()} onSignIn={vi.fn()} />
    );
    expect(screen.queryByRole('button', { name: /Create Account/i })).toBeNull();
    expect(screen.getByText(/bits is invite-only/i)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(FAKE);
    rerender(<LandingPage accentColor="#fff" canCreateAccount onGetStarted={vi.fn()} onSignIn={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Create Account/i })).toBeInTheDocument();
  });
});

describe('settings keep testing tools for admins who ask for them', () => {
  const settings = (isAdmin: boolean, here: { id: string; mine: boolean } | null = null, waiting: unknown[] = [], onClose = vi.fn()) => {
    vi.spyOn(bitsApi, 'getPushDevices').mockResolvedValue({ devices: [], here });
    vi.spyOn(bitsApi, 'getAdminWaitlist').mockResolvedValue({ pendingCount: 1, entries: waiting, testFlightCsv: 'a,b' } as never);
    if (!vi.isMockFunction(bitsApi.getUpdateStatus)) vi.spyOn(bitsApi, 'getUpdateStatus').mockRejectedValue(new Error('offline'));
    if (!vi.isMockFunction(bitsApi.getAdminStatus)) vi.spyOn(bitsApi, 'getAdminStatus').mockRejectedValue(new Error('offline'));
    return render(
      <SettingsSheet
        appearance="auto"
        isAdmin={isAdmin}
        notifPrefs={{ replies: true, mentions: true, videoReplies: true, nfcConnects: true, dailyPrompt: true }}
        onClose={onClose}
        onChooseAppearance={vi.fn()}
        onUpdateNotifPrefs={vi.fn()}
        onExportAllData={vi.fn()}
        onLogout={vi.fn()}
        onShowToast={vi.fn()}
      />
    );
  };

  it('is a dialog with a name, takes the focus, and closes with Escape', () => {
    const onClose = vi.fn();
    settings(false, null, [], onClose);
    const sheet = screen.getByRole('dialog', { name: 'Preferences' });
    expect(sheet).toHaveAttribute('aria-modal', 'true');
    expect(sheet).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows members nothing technical, even on a phone where an admin had it on', () => {
    window.localStorage.setItem('bits_debug', '1');
    const { baseElement } = settings(false);
    expect(baseElement.textContent).not.toMatch(/debug/i);
    expect(baseElement.textContent).not.toMatch(DEBUG);
    expect(baseElement.textContent).not.toMatch(FAKE);
    expect(bitsApi.getAdminStatus).not.toHaveBeenCalled();
  });

  it('is off for an admin until switched on, and is remembered on that phone', async () => {
    const { baseElement } = settings(true);
    expect(baseElement.textContent).not.toMatch(DEBUG);
    fireEvent.click(screen.getByRole('switch', { name: 'Debug' }));
    expect(await screen.findByText('Send a Daily Prompt to everyone now')).toBeInTheDocument();
    cleanup();
    settings(true);
    expect(await screen.findByText('Send a Daily Prompt to everyone now')).toBeInTheDocument();
  });

  it('lists who waits for an iPhone app in plain words, outside Debug as well', async () => {
    const waiting = (id: string, status: 'pending' | 'invited' | 'joined', tappedInBy: { displayName: string; handle: string }[]) => ({
      id, appleIdEmail: `${id}@example.com`, displayName: '', deviceType: 'ios' as const, status, tappedInBy,
    });
    const people = [waiting('eve', 'pending', [{ displayName: 'Ana', handle: 'ana' }]), waiting('tom', 'joined', [])];
    const { baseElement } = settings(true, null, people);
    expect(await screen.findByText('Waiting for an iPhone app')).toBeInTheDocument();
    expect(screen.getByText('2 people, 1 with an account')).toBeInTheDocument();
    expect(screen.getByText('No account yet')).toBeInTheDocument();
    expect(screen.getByText('Invited by @ana')).toBeInTheDocument();
    expect(baseElement.textContent).not.toMatch(/testflight|apple id|waitlist|\bCSV\b|tapped in|signup/i);
    cleanup();

    settings(true); // nobody waits: nothing to show
    await waitFor(() => expect(bitsApi.getAdminWaitlist).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(screen.queryByText('Waiting for an iPhone app')).toBeNull();
  });

  it('says who gets a Daily Prompt, and asks before sending it', async () => {
    window.localStorage.setItem('bits_debug', '1');
    const trigger = vi.spyOn(bitsApi, 'triggerPrompt').mockResolvedValue({} as never);
    settings(true);
    expect(await screen.findByText(/All members get a notification and 10 minutes to answer/i)).toBeInTheDocument();
    const send = screen.getByRole('button', { name: 'Send a Daily Prompt to everyone now' });

    fireEvent.click(send);
    const question = screen.getByRole('alertdialog', { name: 'Send to everyone?' });
    expect(trigger).not.toHaveBeenCalled();
    expect(question).toHaveTextContent("Everybody's answers to the current prompt, and the replies to them, are deleted for good.");
    fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(trigger).not.toHaveBeenCalled();

    fireEvent.click(send);
    fireEvent.click(screen.getByRole('button', { name: 'Send to everyone' }));
    await waitFor(() => expect(trigger).toHaveBeenCalledTimes(1));
  });

  it('asks before an update restarts bits for everybody', async () => {
    window.localStorage.setItem('bits_debug', '1');
    vi.spyOn(bitsApi, 'getUpdateStatus').mockResolvedValue({ updateAvailable: true, commitsBehind: 2 } as never);
    const apply = vi.spyOn(bitsApi, 'applyUpdate').mockResolvedValue({ message: 'ok', snapshot: {} } as never);
    settings(true);
    const install = await screen.findByRole('button', { name: /Install Update/ });

    fireEvent.click(install);
    const question = screen.getByRole('alertdialog', { name: 'Install the update?' });
    expect(question).toHaveTextContent('bits restarts for everybody and is away for about a minute.');
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(within(question).getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(apply).not.toHaveBeenCalled();

    fireEvent.click(install);
    fireEvent.click(screen.getByRole('button', { name: 'Install and restart' }));
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
  });

  it('tests notifications on this phone alone, without a prompt for anybody', async () => {
    window.localStorage.setItem('bits_debug', '1');
    const trigger = vi.spyOn(bitsApi, 'triggerPrompt');
    const test = vi.spyOn(bitsApi, 'testPush').mockResolvedValue({ ok: true } as never);
    const { unmount } = settings(true);
    expect(await screen.findByRole('button', { name: 'Send a test notification to this phone' })).toBeDisabled();
    unmount();

    settings(true, { id: 'd1', mine: true });
    const button = await screen.findByRole('button', { name: 'Send a test notification to this phone' });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(test).toHaveBeenCalledWith('d1'));
    expect(trigger).not.toHaveBeenCalled();
  });
});

describe('circle and profile show real people and real counts', () => {
  const me: Friend = {
    id: 'me',
    handle: 'sam',
    name: 'Sam',
    firstName: 'You',
    initials: 'SA',
    bio: '',
    avatarGradient: '#222',
    metViaNfcDate: '',
    mutualFriendIds: [],
    isYou: true,
  };
  const post = (id: string, over: Partial<FeedPost> = {}): FeedPost => ({
    id,
    authorId: 'me',
    type: 'discussion',
    text: `Thought ${id}`,
    timestamp: '1h ago',
    replies: [],
    ...over,
  });

  it('says how to get a first friend', () => {
    render(<CircleTab friends={[me]} friendsMap={{ me }} onOpenNfc={vi.fn()} onSelectFriend={vi.fn()} />);
    expect(screen.getByText(/No one here yet/i)).toBeInTheDocument();
  });

  it('counts every post, not only the loaded ones, and finds those further back', async () => {
    const getPostsBy = vi
      .spyOn(bitsApi, 'getPostsBy')
      .mockResolvedValueOnce({ posts: [post('1')], nextCursor: 9, hasMore: true, counts: { bits: 1, talk: 1 } })
      .mockResolvedValueOnce({
        posts: [post('2', { type: 'video', text: undefined, mediaUrl: '/media/2.jpg', caption: 'Older clip' })],
        nextCursor: null,
        hasMore: false,
        counts: { bits: 1, talk: 1 },
      });
    const { container } = render(
      <ProfileView profile={me} friendsMap={{ me }} isOwnProfile onSelectFriend={vi.fn()} onShowToast={vi.fn()} />
    );
    expect(await screen.findByText('Older clip')).toBeInTheDocument();
    expect(getPostsBy.mock.calls.map((c) => c[1])).toEqual([null, 9]);
    expect(screen.getByRole('button', { name: 'Bits (1)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Talk (1)' })).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/0:\d\d/); // no invented video length
    expect(container.textContent).not.toMatch(FAKE);
  });

  it('can empty the bio and keeps the editor open when saving fails', async () => {
    vi.spyOn(bitsApi, 'getPostsBy').mockResolvedValue({
      posts: [],
      nextCursor: null,
      hasMore: false,
      counts: { bits: 0, talk: 0 },
    });
    const save = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(
      <ProfileView
        profile={{ ...me, bio: 'Old words', currentVibe: 'Hiking' }}
        friendsMap={{ me }}
        isOwnProfile
        onSelectFriend={vi.fn()}
        onShowToast={vi.fn()}
        onUpdateProfile={save}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Edit profile/i }));
    fireEvent.change(screen.getByLabelText(/About you/i), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ bio: '', currentVibe: 'Hiking' }));
    expect(await screen.findByRole('button', { name: 'Save' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
  });
});
