// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitsApi } from '../../src/api/client.ts';
import { NfcConnectSheet } from '../../src/components/NfcConnectSheet.tsx';
import { NfcInviteView } from '../../src/components/NfcInviteView.tsx';

beforeEach(() => {
  MotionGlobalConfig.skipAnimations = true;
});

afterEach(() => {
  cleanup();
  MotionGlobalConfig.skipAnimations = false;
  Reflect.deleteProperty(window, 'NDEFReader');
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('NameDrop-style NFC tap animations', () => {
  const inviter = {
    id: 'u-alex',
    handle: 'alex',
    displayName: 'Alex Rivera',
    initials: 'AR',
    avatarGradient: '#6B8F56',
  };

  it('shows arrival light bloom, plays tactile pulse, and plays full connection ceremony on accept', async () => {
    vi.useFakeTimers();
    const vibrate = vi.fn().mockReturnValue(true);
    Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true });

    vi.spyOn(bitsApi, 'previewNfcInvite').mockResolvedValue({
      inviter,
      label: 'Invite link',
      expiresAt: Date.now() + 60_000,
    });
    const acceptSpy = vi.spyOn(bitsApi, 'acceptNfcInvite').mockResolvedValue({
      ok: true,
      connectedWith: {
        ...inviter,
        bio: '',
        metViaNfcDate: '',
        isAdmin: false,
        joinedAt: new Date().toISOString(),
      },
    } as never);
    const onConnected = vi.fn();

    render(
      <NfcInviteView
        code="tap123"
        accentColor="#7FA36B"
        myId="u-me"
        isFriend={() => false}
        onProceedToSignup={vi.fn()}
        onConnected={onConnected}
        onCancel={vi.fn()}
      />
    );

    expect(screen.getByTestId('nfc-top-bloom')).toBeInTheDocument();

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByText('Alex Rivera wants to be friends on bits')).toBeInTheDocument();
    expect(vibrate).toHaveBeenCalledWith(10);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add Alex Rivera' }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(acceptSpy).toHaveBeenCalledWith('tap123');
    expect(screen.getByTestId('nfc-success-animation')).toBeInTheDocument();
    expect(screen.getByText('You and Alex Rivera are friends now')).toBeInTheDocument();
    expect(screen.getByText('Added to your circle')).toBeInTheDocument();
    expect(vibrate).toHaveBeenCalledWith([14, 42, 26]);
    expect(onConnected).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1250);
    });
    expect(onConnected).toHaveBeenCalledWith('Alex Rivera');
  });

  it('shows live QR proximity aura, NFC radar while writing tag, and shockwave burst on completion', async () => {
    const vibrate = vi.fn().mockReturnValue(true);
    Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true });

    vi.spyOn(bitsApi, 'createNfcInvite').mockResolvedValue({
      invite: {
        code: 'nfc999',
        url: 'https://bits.gripe/connect/nfc999',
        label: 'Invite link',
        expiresAt: Date.now() + 86_400_000,
      },
    } as never);

    let finishWrite!: () => void;
    const write = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishWrite = resolve;
        })
    );
    Object.defineProperty(window, 'NDEFReader', {
      value: class {
        write = write;
      },
      configurable: true,
    });

    const onShowToast = vi.fn();
    render(<NfcConnectSheet onClose={vi.fn()} onShowToast={onShowToast} />);

    expect(await screen.findByTestId('nfc-beacon-pulse')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Write NFC Tag/i }));
    expect(await screen.findByTestId('nfc-writing-radar')).toBeInTheDocument();
    expect(screen.getByText('Ready to tap')).toBeInTheDocument();
    expect(vibrate).toHaveBeenCalledWith(10);

    await act(async () => {
      finishWrite();
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.getByTestId('nfc-written-burst')).toBeInTheDocument());
    expect(screen.getByText('Invite written to tag')).toBeInTheDocument();
    expect(vibrate).toHaveBeenCalledWith([14, 42, 26]);
    expect(onShowToast).toHaveBeenCalledWith('Your invite is on the tag');
  });
});
