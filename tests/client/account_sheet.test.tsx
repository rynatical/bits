// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bitsApi, BitsApiError } from '../../src/api/client.ts';
import { AccountSheet } from '../../src/components/AccountSheet.tsx';
import { OpenInvite } from '../../src/types.ts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

function open(row?: string | RegExp) {
  const on = { onClose: vi.fn(), onRenamed: vi.fn(), onAccountDeleted: vi.fn(), onShowToast: vi.fn() };
  render(<AccountSheet user={{ handle: 'ana', name: 'Ana Host' }} {...on} />);
  if (row) tap(row);
  return on;
}

describe('AccountSheet', () => {
  it('changes the name and says where it shows', async () => {
    const user = { displayName: 'Ana Maria' } as never;
    const save = vi.spyOn(bitsApi, 'updateProfile').mockResolvedValue({ user });
    const { onRenamed } = open(/^Name/);
    expect(screen.getByLabelText('Name')).toHaveValue('Ana Host');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    type('Name', '   ');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    type('Name', 'A'.repeat(43));
    expect(screen.getByText('3 characters too many')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    type('Name', 'Ana Maria');
    expect(screen.queryByText(/character/)).toBeNull();
    tap('Save');
    await waitFor(() => expect(onRenamed).toHaveBeenCalledWith(user));
    expect(save).toHaveBeenCalledWith({ displayName: 'Ana Maria' });
  });

  it('changes the password, and says that other devices were signed out', async () => {
    const change = vi
      .spyOn(bitsApi, 'changePassword')
      .mockRejectedValueOnce(new BitsApiError('That password is not right', 403, 'WRONG_PASSWORD'))
      .mockResolvedValue({ ok: true, signedOut: 2, invitesCancelled: 1, waitingCancelled: 0 });
    const { onShowToast } = open('Password');
    expect(screen.getByLabelText('Current password')).toHaveAttribute('autocomplete', 'current-password');
    expect(screen.getByLabelText('New password')).toHaveAttribute('autocomplete', 'new-password');
    type('Current password', 'wrong');
    type('New password', 'short');
    expect(screen.getByRole('button', { name: 'Change password' })).toBeDisabled();
    type('New password', 'long enough');
    tap('Change password');
    expect(await screen.findByRole('alert')).toHaveTextContent('That password is not right');
    expect(screen.getByLabelText('New password')).toHaveValue('long enough');

    type('Current password', 'right');
    tap('Change password');
    await waitFor(() => expect(onShowToast).toHaveBeenCalledWith('Password changed. 2 other devices were signed out.'));
    expect(change).toHaveBeenLastCalledWith('right', 'long enough', expect.any(String), expect.any(AbortSignal));
  });

  describe('what a new password ends', () => {
    const invite = (waiting: number) => ({ code: `c${waiting}`, waiting }) as OpenInvite;
    const GENERAL = 'Your other devices are signed out, and invite links you have shared stop working.';

    it.each<[string, OpenInvite[], string]>([
      ['nothing is open', [], 'Your other devices are signed out. This device stays signed in.'],
      ['one invite', [invite(0)], 'Your other devices are signed out, and your open invite stops working. This device stays'],
      ['somebody waits', [invite(1)], 'and your open invite stops working. 1 person is waiting to join with it and loses their place. This'],
      ['several wait', [invite(1), invite(2), invite(0)],
        'and your 3 open invites stop working. 3 people are waiting to join with them and lose their place. This'],
    ])('is said before it happens: %s', async (_what, invites, words) => {
      vi.spyOn(bitsApi, 'getOpenInvites').mockResolvedValue({ invites });
      open('Password');
      await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent(words));
      expect(screen.getByRole('dialog')).toHaveTextContent('If you have a recovery code, a new one takes its place.');
    });

    it('is said without numbers while they are not known', async () => {
      vi.spyOn(bitsApi, 'getOpenInvites').mockRejectedValue(new TypeError('Failed to fetch'));
      open('Password');
      await act(async () => {});
      expect(screen.getByRole('dialog')).toHaveTextContent(GENERAL);
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  it('shows the new recovery code that comes with a new password, until it is saved', async () => {
    vi.spyOn(bitsApi, 'getOpenInvites').mockResolvedValue({ invites: [] });
    vi.spyOn(bitsApi, 'changePassword').mockResolvedValue({
      ok: true, signedOut: 2, invitesCancelled: 0, waitingCancelled: 0, recoveryCode: 'BITS-EEEE-FFFF-GGGG-HHHH',
    });
    const confirmSaved = vi.spyOn(bitsApi, 'recoveryCodeSaved').mockResolvedValue({ ok: true });
    const { onClose, onShowToast } = open('Password');
    type('Current password', 'right');
    type('New password', 'long enough');
    tap('Change password');
    expect(await screen.findByText('BITS-EEEE-FFFF-GGGG-HHHH')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'Your password is changed, and 2 other devices were signed out. The recovery code you had does not work any more.'
    );
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Done' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'I saved this code' }));
    tap('Done');
    await waitFor(() => expect(confirmSaved).toHaveBeenCalledWith('BITS-EEEE-FFFF-GGGG-HHHH'));
    await waitFor(() => expect(screen.queryByText('BITS-EEEE-FFFF-GGGG-HHHH')).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Account' })).toBeInTheDocument();
    expect(onShowToast).not.toHaveBeenCalled(); // it would lie over the title of the code
  });

  it('offers to make a new code when the password-change recovery code gets 409 CODE_ENDED', async () => {
    vi.spyOn(bitsApi, 'getOpenInvites').mockResolvedValue({ invites: [] });
    vi.spyOn(bitsApi, 'changePassword').mockResolvedValue({
      ok: true, signedOut: 0, invitesCancelled: 0, waitingCancelled: 0, recoveryCode: 'BITS-EEEE-FFFF-GGGG-HHHH',
    });
    vi.spyOn(bitsApi, 'recoveryCodeSaved').mockRejectedValueOnce(
      new BitsApiError('This code does not work any more. Make a new one.', 409, 'CODE_ENDED')
    );
    open('Password');
    type('Current password', 'right');
    type('New password', 'long enough');
    tap('Change password');
    expect(await screen.findByText('BITS-EEEE-FFFF-GGGG-HHHH')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'I saved this code' }));
    tap('Done');
    expect(await screen.findByRole('alert')).toHaveTextContent('This code does not work any more. Make a new one.');
    tap('Make a new code');
    expect(screen.getByRole('dialog', { name: 'New recovery code' })).toBeInTheDocument();
  });

  describe('devices', () => {
    const sessions = [
      { id: 'a1', name: 'iPhone', current: true, createdAt: 1, lastSeenAt: Date.now() },
      { id: 'b2', name: 'Chrome on Windows', current: false, createdAt: 1, lastSeenAt: Date.now() - 3 * 3600_000 },
      { id: 'c3', name: 'iPad', current: false, createdAt: 1, lastSeenAt: Date.now() - 48 * 3600_000 },
    ];

    it('lists them, with no way to sign out this one by accident', async () => {
      vi.spyOn(bitsApi, 'getDevices').mockResolvedValue({ sessions });
      open('Signed-in devices');
      expect(await screen.findByText('This device')).toBeInTheDocument();
      expect(screen.getByText('Last used 3h ago')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Sign out iPhone' })).toBeNull();
    });

    it('signs out one, or all the others, after asking and warning that all open invites end', async () => {
      vi.spyOn(bitsApi, 'getDevices').mockResolvedValue({ sessions });
      vi.spyOn(bitsApi, 'getOpenInvites').mockResolvedValue({
        invites: [{ code: 'inv1', waiting: 2 } as OpenInvite],
      });
      const one = vi.spyOn(bitsApi, 'signOutDevice').mockResolvedValue({ ok: true });
      const rest = vi.spyOn(bitsApi, 'signOutOtherDevices').mockResolvedValue({ ok: true, signedOut: 1, invitesCancelled: 1, waitingCancelled: 2 });
      open('Signed-in devices');
      fireEvent.click(await screen.findByRole('button', { name: 'Sign out iPad' }));
      expect(screen.getByRole('alertdialog')).not.toHaveTextContent(/open invite/i);
      expect(one).not.toHaveBeenCalled();
      tap('Sign out');
      await waitFor(() => expect(screen.queryByText('iPad')).toBeNull());
      expect(one).toHaveBeenCalledWith('c3');

      tap('Sign out all other devices');
      const dialog = screen.getByRole('alertdialog', { name: 'Sign out all other devices?' });
      expect(dialog).toHaveTextContent(/all open invites end/i);
      expect(dialog).toHaveTextContent('2 people are waiting to join with it and lose their place.');
      tap('Sign out');
      await waitFor(() => expect(screen.queryByText('Chrome on Windows')).toBeNull());
      expect(rest).toHaveBeenCalledTimes(1);
      expect(screen.getByText('iPhone')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Sign out all other devices' })).toBeNull();
    });

    it('still warns that all open invites end when signing out all other devices even with no loaded invites', async () => {
      vi.spyOn(bitsApi, 'getDevices').mockResolvedValue({ sessions });
      vi.spyOn(bitsApi, 'getOpenInvites').mockResolvedValue({ invites: [] });
      open('Signed-in devices');
      await screen.findByText('Chrome on Windows');
      tap('Sign out all other devices');
      expect(screen.getByRole('alertdialog')).toHaveTextContent(/all open invites end/i);
    });
  });

  it('shows a new recovery code once, keeps the old code valid until saved via POST /recovery-code/saved', async () => {
    vi.spyOn(bitsApi, 'newRecoveryCode').mockResolvedValue({ recoveryCode: 'BITS-AAAA-BBBB-CCCC-DDDD' });
    const confirmSaved = vi.spyOn(bitsApi, 'recoveryCodeSaved').mockResolvedValue({ ok: true });
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { userAgent: '', clipboard: { writeText } });
    const { onClose } = open('New recovery code');
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/Your old code stops working as soon as/i);
    expect(screen.getByRole('dialog')).toHaveTextContent(/old code keeps working until you save/i);
    type('Password', 'right');
    tap('Make a new code');
    expect(await screen.findByText('BITS-AAAA-BBBB-CCCC-DDDD')).toBeInTheDocument();
    expect(confirmSaved).not.toHaveBeenCalled();
    tap('Copy');
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('BITS-AAAA-BBBB-CCCC-DDDD'));

    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Done' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'I saved this code' }));
    tap('Done');
    await waitFor(() => expect(confirmSaved).toHaveBeenCalledWith('BITS-AAAA-BBBB-CCCC-DDDD'));
    await waitFor(() => expect(screen.queryByText('BITS-AAAA-BBBB-CCCC-DDDD')).toBeNull());
  });

  it('offers to make a new recovery code when saving fails with 409 CODE_ENDED', async () => {
    vi.spyOn(bitsApi, 'newRecoveryCode')
      .mockResolvedValueOnce({ recoveryCode: 'BITS-OLD1-OLD2-OLD3-OLD4' })
      .mockResolvedValueOnce({ recoveryCode: 'BITS-NEW1-NEW2-NEW3-NEW4' });
    const confirmSaved = vi
      .spyOn(bitsApi, 'recoveryCodeSaved')
      .mockRejectedValueOnce(new BitsApiError('This code does not work any more. Make a new one.', 409, 'CODE_ENDED'))
      .mockResolvedValueOnce({ ok: true });

    open('New recovery code');
    type('Password', 'right');
    tap('Make a new code');
    expect(await screen.findByText('BITS-OLD1-OLD2-OLD3-OLD4')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: 'I saved this code' }));
    tap('Done');
    expect(await screen.findByRole('alert')).toHaveTextContent('This code does not work any more. Make a new one.');
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();

    // Offers to make a new one right away
    tap('Make a new code');
    expect(screen.getByRole('dialog', { name: 'New recovery code' })).toBeInTheDocument();
    type('Password', 'right');
    tap('Make a new code');
    expect(await screen.findByText('BITS-NEW1-NEW2-NEW3-NEW4')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: 'I saved this code' }));
    tap('Done');
    await waitFor(() => expect(confirmSaved).toHaveBeenLastCalledWith('BITS-NEW1-NEW2-NEW3-NEW4'));
    await waitFor(() => expect(screen.queryByText('BITS-NEW1-NEW2-NEW3-NEW4')).toBeNull());
  });

  it('stays open and lets you retry Done if saving the recovery code hits a connection error', async () => {
    vi.spyOn(bitsApi, 'newRecoveryCode').mockResolvedValue({ recoveryCode: 'BITS-AAAA-BBBB-CCCC-DDDD' });
    const confirmSaved = vi
      .spyOn(bitsApi, 'recoveryCodeSaved')
      .mockRejectedValueOnce(new BitsApiError('No connection. Check your internet and try again.', 0))
      .mockResolvedValueOnce({ ok: true });

    open('New recovery code');
    type('Password', 'right');
    tap('Make a new code');
    expect(await screen.findByText('BITS-AAAA-BBBB-CCCC-DDDD')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: 'I saved this code' }));
    tap('Done');
    expect(await screen.findByRole('alert')).toHaveTextContent(/No connection/);
    expect(screen.getByText('BITS-AAAA-BBBB-CCCC-DDDD')).toBeInTheDocument();

    tap('Done');
    await waitFor(() => expect(confirmSaved).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText('BITS-AAAA-BBBB-CCCC-DDDD')).toBeNull());
  });

  it('deletes the account only with the password and a long hold, and is honest about backups', async () => {
    const remove = vi
      .spyOn(bitsApi, 'deleteAccount')
      .mockRejectedValueOnce(new BitsApiError('That password is not right', 403, 'WRONG_PASSWORD'))
      .mockResolvedValue({ ok: true });
    const { onAccountDeleted } = open('Delete account');
    const page = screen.getByRole('dialog');
    expect(page).toHaveTextContent('all your photos, videos, Talks, comments and answers');
    expect(page).toHaveTextContent('The nightly backup keeps deleted things for up to 14 days. After that they are gone there too.');
    expect(screen.getByRole('button', { name: 'Hold to delete my account' })).toBeDisabled();

    type('Password', 'wrong');
    tap('Hold to delete my account');
    expect(screen.getByRole('status')).toHaveTextContent('Keep holding to delete');
    fireEvent.submit(screen.getByLabelText('Password'));
    expect(remove).not.toHaveBeenCalled();

    tap("Can't hold? Type instead");
    type('Type ana to confirm', 'ana');
    tap('Delete');
    expect(await screen.findByRole('alert')).toHaveTextContent('That password is not right');
    expect(onAccountDeleted).not.toHaveBeenCalled();

    type('Password', 'right');
    tap('Delete');
    await waitFor(() => expect(onAccountDeleted).toHaveBeenCalledTimes(1));
    expect(remove).toHaveBeenLastCalledWith('right');
  });

  it('goes back to the overview, and closes from there', () => {
    const { onClose } = open('Password');
    tap('Back');
    expect(screen.getByRole('button', { name: 'Password' })).toBeInTheDocument();
    tap('Close');
    expect(onClose).toHaveBeenCalled();
  });
});
