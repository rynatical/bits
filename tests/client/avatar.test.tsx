// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiUser, bitsApi, BitsApiError } from '../../src/api/client.ts';
import { Avatar } from '../../src/components/Avatar.tsx';
import { EditAvatarSheet } from '../../src/components/EditAvatarSheet.tsx';
import { NfcInviteView } from '../../src/components/NfcInviteView.tsx';
import { ProfileView } from '../../src/components/ProfileView.tsx';
import { Friend } from '../../src/types.ts';

const MAYA: Friend = {
  id: 'maya',
  handle: 'maya',
  name: 'Maya Lin',
  firstName: 'Maya',
  initials: 'ML',
  bio: '',
  avatarGradient: '#333',
  metViaNfcDate: 'Oct',
  metContext: '',
  mutualFriendIds: [],
};
const WITH_PICTURE: Friend = { ...MAYA, avatarUrl: '/media/one.jpg' };
const SAVED = { id: 'maya', avatarUrl: '/media/new.jpg' } as ApiUser;
const TECHNICAL = /jpe?g|png|px|\bKB\b|\bMB\b|upload|server|crop|avatar|HTTP|fetch/i;

const picture = (root: ParentNode) => root.querySelector('img');

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:http://localhost/photo');
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Avatar', () => {
  it('shows only initials when there is no picture', () => {
    const { container } = render(<Avatar friend={MAYA} />);

    expect(screen.getByText('ML')).toBeInTheDocument();
    expect(picture(container)).toBeNull();
  });

  it('puts the picture over the initials, so they show while it loads', () => {
    const { container } = render(<Avatar friend={WITH_PICTURE} />);

    expect(picture(container)).toHaveAttribute('src', '/media/one.jpg');
    expect(screen.getByText('ML')).toBeInTheDocument();
  });

  it('falls back to initials when the picture cannot load, and tries again when it changes', () => {
    const { container, rerender } = render(<Avatar friend={WITH_PICTURE} />);

    fireEvent.error(picture(container)!);
    expect(picture(container)).toBeNull();

    rerender(<Avatar friend={{ ...MAYA, avatarUrl: '/media/two.jpg' }} />);
    expect(picture(container)).toHaveAttribute('src', '/media/two.jpg');
  });
});

describe('EditAvatarSheet', () => {
  function renderSheet(person = MAYA) {
    const props = { person, onClose: vi.fn(), onSaved: vi.fn() };
    return { ...props, ...render(<EditAvatarSheet {...props} />) };
  }

  /** Chooses a photo and lets it load. jsdom has no image decoder or canvas, so both are stood in for. */
  function choosePhoto(container: HTMLElement, opts: { capture?: boolean; width?: number; height?: number } = {}) {
    const input = container.querySelector(
      opts.capture ? 'input[type="file"][capture]' : 'input[type="file"]:not([capture])'
    ) as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['GPS'], 'IMG_1.HEIC', { type: 'image/heic' })] } });
    const photo = screen.getByAltText('The photo you chose');
    Object.defineProperties(photo, {
      naturalWidth: { value: opts.width ?? 3000 },
      naturalHeight: { value: opts.height ?? 4000 },
    });
    fireEvent.load(photo);
  }

  function installCanvas() {
    const ctx = { fillRect: vi.fn(), drawImage: vi.fn() };
    const made: HTMLCanvasElement[] = [];
    const jpeg = new Blob(['only pixels'], { type: 'image/jpeg' });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      made.push(this);
      return ctx as unknown as CanvasRenderingContext2D;
    } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done, type) =>
      done(type === 'image/jpeg' ? jpeg : null)
    );
    return { ctx, made, jpeg };
  }

  it('offers to remove the picture only when there is one', () => {
    renderSheet();
    expect(screen.getByRole('button', { name: 'Take a photo' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose from your photos' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /remove/i })).toBeNull();
    cleanup();

    renderSheet(WITH_PICTURE);
    expect(screen.getByRole('button', { name: 'Remove picture' })).toBeInTheDocument();
  });

  it.each([true, false])('sends a 512 px square drawn from the photo, never the photo itself (camera: %s)', async (capture) => {
    const { ctx, made, jpeg } = installCanvas();
    const setAvatar = vi.spyOn(bitsApi, 'setAvatar').mockResolvedValue({ user: SAVED });
    const { container, onSaved } = renderSheet();

    choosePhoto(container, { capture });
    expect(container.textContent).not.toMatch(TECHNICAL);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(SAVED));
    expect(setAvatar).toHaveBeenCalledWith(jpeg, expect.anything());
    expect([made[0].width, made[0].height]).toEqual([512, 512]);
    const [, x, y, width, height] = ctx.drawImage.mock.calls[0].map((n: number) => Math.round(n));
    expect([x, y, width, height]).toEqual([-0, -85, 512, 683]); // the middle square of a 3000 x 4000 photo
  });

  it('keeps the photo and the old picture when saving fails, says so plainly, and can try again', async () => {
    installCanvas();
    const setAvatar = vi
      .spyOn(bitsApi, 'setAvatar')
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new BitsApiError('This picture is too large.', 413))
      .mockResolvedValueOnce({ user: SAVED });
    const { container, onSaved, onClose } = renderSheet(WITH_PICTURE);
    choosePhoto(container);

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('button', { name: /Saving/ })).toBeDisabled();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/couldn't be saved.*connection/i);
    expect(alert.textContent).not.toMatch(TECHNICAL);
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByText('This picture is too large.')).getAttribute('role')).toBe('alert');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(SAVED));
    expect(setAvatar).toHaveBeenCalledTimes(3);
  });

  it('sends the picture once when Save is tapped twice', async () => {
    installCanvas();
    const setAvatar = vi.spyOn(bitsApi, 'setAvatar').mockReturnValue(new Promise(() => {}));
    const { container } = renderSheet();
    choosePhoto(container);
    const save = screen.getByRole('button', { name: 'Save' });
    await act(async () => {
      save.click(); // both before React can show the button as busy
      save.click();
    });
    expect(setAvatar).toHaveBeenCalledOnce();
  });

  it('keeps server faults in plain words', async () => {
    installCanvas();
    vi.spyOn(bitsApi, 'setAvatar').mockRejectedValue(new BitsApiError('SQLITE_BUSY: database is locked', 500));
    const { container } = renderSheet();
    choosePhoto(container);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe("Your picture couldn't be saved. Try again.");
    expect(screen.getByAltText('The photo you chose')).toBeInTheDocument();
  });

  it('does not lose the photo to a tap beside the sheet', () => {
    const { container, onClose } = renderSheet();
    choosePhoto(container);
    fireEvent.click(screen.getByRole('dialog').parentElement!);
    expect(onClose).not.toHaveBeenCalled();
    cleanup();

    const choices = renderSheet(); // nothing to lose yet
    fireEvent.click(screen.getByRole('dialog').parentElement!);
    expect(choices.onClose).toHaveBeenCalledOnce();
  });

  it('goes back to the choices when the file cannot be opened as a photo', () => {
    const { container } = renderSheet();
    const input = container.querySelector('input[type="file"]:not([capture])') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['?'], 'notes.txt', { type: 'text/plain' })] } });

    fireEvent.error(screen.getByAltText('The photo you chose'));

    expect(screen.getByRole('alert').textContent).toMatch(/couldn't be opened/i);
    expect(screen.getByRole('button', { name: 'Take a photo' })).toBeInTheDocument();
  });

  it('cancels without saving anything', () => {
    const setAvatar = vi.spyOn(bitsApi, 'setAvatar');
    const { container, onClose } = renderSheet(WITH_PICTURE);
    choosePhoto(container);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onClose).toHaveBeenCalled();
    expect(setAvatar).not.toHaveBeenCalled();
  });

  it('removes the picture, and says so when that fails', async () => {
    const removed = { id: 'maya' } as ApiUser;
    vi.spyOn(bitsApi, 'removeAvatar')
      .mockRejectedValueOnce(new TypeError('Load failed'))
      .mockResolvedValueOnce({ user: removed });
    const { onSaved } = renderSheet(WITH_PICTURE);

    fireEvent.click(screen.getByRole('button', { name: 'Remove picture' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/connection/i);
    expect(onSaved).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Remove picture' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(removed));
  });
});

describe('Where the picture can be changed and seen', () => {
  const profile = (isOwnProfile: boolean, onEditAvatar = vi.fn()) => {
    vi.spyOn(bitsApi, 'getPostsBy').mockReturnValue(new Promise(() => {})); // their posts are not the point here
    render(
      <ProfileView
        profile={WITH_PICTURE}
        friendsMap={{ maya: WITH_PICTURE }}
        isOwnProfile={isOwnProfile}
        onEditAvatar={onEditAvatar}
        onSelectFriend={vi.fn()}
        onShowToast={vi.fn()}
      />
    );
    return onEditAvatar;
  };

  it('opens the choices from your own profile only', () => {
    const onEditAvatar = profile(true);
    fireEvent.click(screen.getByRole('button', { name: 'Change your profile picture' }));
    expect(onEditAvatar).toHaveBeenCalledOnce();
    cleanup();

    profile(false);
    expect(screen.queryByRole('button', { name: /profile picture/ })).toBeNull();
  });

  it.each([true, false])('shows the inviter on the invite page (signed in: %s)', async (isSignedIn) => {
    const avatarUrl = '/api/nfc/invites/abc/avatar';
    vi.spyOn(bitsApi, 'previewNfcInvite').mockResolvedValue({
      code: 'abc',
      label: '',
      inviter: { id: 'maya', handle: 'maya', displayName: 'Maya', initials: 'ML', avatarGradient: '#333', avatarUrl },
    });
    const { container } = render(
      <NfcInviteView
        code="abc"
        accentColor="#fff"
        isSignedIn={isSignedIn}
        onProceedToSignup={vi.fn()}
        onConnected={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    await screen.findByText('ML');
    expect(picture(container)).toHaveAttribute('src', avatarUrl);
    fireEvent.error(picture(container)!);
    expect(picture(container)).toBeNull();
    expect(screen.getByText('ML')).toBeInTheDocument();
  });
});
