// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bitsApi, BitsApiError } from '../../src/api/client.ts';
import { AccountSheet } from '../../src/components/AccountSheet.tsx';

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
      .mockResolvedValue({ ok: true, signedOut: 2, invitesCancelled: 1 });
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
    expect(change).toHaveBeenLastCalledWith('right', 'long enough');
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

    it('signs out one, or all the others, after asking', async () => {
      vi.spyOn(bitsApi, 'getDevices').mockResolvedValue({ sessions });
      const one = vi.spyOn(bitsApi, 'signOutDevice').mockResolvedValue({ ok: true });
      const rest = vi.spyOn(bitsApi, 'signOutOtherDevices').mockResolvedValue({ ok: true, signedOut: 1 });
      open('Signed-in devices');
      fireEvent.click(await screen.findByRole('button', { name: 'Sign out iPad' }));
      expect(one).not.toHaveBeenCalled();
      tap('Sign out');
      await waitFor(() => expect(screen.queryByText('iPad')).toBeNull());
      expect(one).toHaveBeenCalledWith('c3');

      tap('Sign out all other devices');
      tap('Sign out');
      await waitFor(() => expect(screen.queryByText('Chrome on Windows')).toBeNull());
      expect(rest).toHaveBeenCalledTimes(1);
      expect(screen.getByText('iPhone')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Sign out all other devices' })).toBeNull();
    });
  });

  it('shows a new recovery code once, and does not close before it is saved', async () => {
    vi.spyOn(bitsApi, 'newRecoveryCode').mockResolvedValue({ recoveryCode: 'BITS-AAAA-BBBB-CCCC-DDDD' });
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { userAgent: '', clipboard: { writeText } });
    const { onClose } = open('New recovery code');
    expect(screen.getByRole('dialog')).toHaveTextContent('Your old code stops working');
    type('Password', 'right');
    tap('Make a new code');
    expect(await screen.findByText('BITS-AAAA-BBBB-CCCC-DDDD')).toBeInTheDocument();
    tap('Copy');
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('BITS-AAAA-BBBB-CCCC-DDDD'));

    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Done' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'I saved this code' }));
    tap('Done');
    expect(screen.queryByText('BITS-AAAA-BBBB-CCCC-DDDD')).toBeNull();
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
