// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitsApi } from '../../src/api/client.ts';
import { App } from '../../src/App.tsx';
import { AuthView } from '../../src/components/AuthView.tsx';
import {
  clearNotificationPromptDismissed,
  clearRegistrationNeedsPush,
  hasDismissedNotificationPrompt,
  markRegistrationNeedsPush,
  registrationNeedsPushFor,
} from '../../src/utils/pushClient.ts';
import { NotificationGate } from '../../src/components/NotificationGate.tsx';
import { installServer, person, server } from './appServer.ts';

function stubPushSupport(
  permissionResult: NotificationPermission = 'granted',
  initialPermission: NotificationPermission = 'default'
) {
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  const subObj = {
    endpoint: 'https://push.example.com/sub/new-user',
    options: { applicationServerKey: null },
    unsubscribe: vi.fn().mockResolvedValue(true),
    toJSON: () => ({
      endpoint: 'https://push.example.com/sub/new-user',
      keys: { p256dh: 'p256dh_key', auth: 'auth_key' },
    }),
  };
  const pushManager = {
    getSubscription: vi.fn().mockResolvedValue(null),
    subscribe: vi.fn().mockResolvedValue(subObj),
  };
  const registration = { pushManager };
  Object.defineProperty(window, 'PushManager', { value: class {}, configurable: true });
  Object.defineProperty(navigator, 'serviceWorker', {
    value: {
      register: vi.fn().mockResolvedValue(registration),
      getRegistration: vi.fn().mockResolvedValue(registration),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      ready: Promise.resolve(registration),
    },
    configurable: true,
  });

  const callOrder: string[] = [];
  const notificationMock = {
    permission: initialPermission,
    requestPermission: vi.fn(async () => {
      callOrder.push('requestPermission');
      notificationMock.permission = permissionResult;
      return permissionResult;
    }),
  };
  Object.defineProperty(window, 'Notification', {
    value: notificationMock,
    configurable: true,
  });
  return { requestPermission: notificationMock.requestPermission, pushManager, callOrder, subObj };
}

beforeEach(() => {
  window.localStorage.clear();
  clearRegistrationNeedsPush();
  MotionGlobalConfig.skipAnimations = true;
});

afterEach(() => {
  cleanup();
  MotionGlobalConfig.skipAnimations = false;
  Reflect.deleteProperty(window, 'PushManager');
  Reflect.deleteProperty(window, 'Notification');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('immediate notification signup on registration', () => {
  const newUser = {
    id: 'u-new',
    handle: 'samnew',
    displayName: 'Sam New',
    initials: 'SN',
    bio: '',
    avatarGradient: '#333',
    metViaNfcDate: '',
    isAdmin: false,
    joinedAt: new Date().toISOString(),
  };

  it('requests notification permission synchronously on Continue to bits and subscribes the device immediately', async () => {
    const { requestPermission, pushManager, callOrder } = stubPushSupport('granted');

    vi.spyOn(bitsApi, 'register').mockResolvedValue({
      user: newUser,
      recoveryCode: 'BITS-AAAA-BBBB-CCCC-DDDD',
      connectedWith: null,
    });
    const getPushKey = vi.spyOn(bitsApi, 'getPushKey').mockImplementation(async () => {
      callOrder.push('getPushKey');
      return { publicKey: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U' };
    });
    const subscribePush = vi.spyOn(bitsApi, 'subscribePush').mockImplementation(async () => {
      callOrder.push('subscribePush');
      return { id: 'dev-1', ok: true } as never;
    });
    const onAuthComplete = vi.fn();

    render(<AuthView initialMode="register" firstAccount accentColor="#C8F542" onAuthComplete={onAuthComplete} />);

    fireEvent.change(screen.getByLabelText('Handle'), { target: { value: 'samnew' } });
    fireEvent.change(screen.getByLabelText('Display Name'), { target: { value: 'Sam New' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'StrongPass1!' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Account/ }));

    expect(await screen.findByText('BITS-AAAA-BBBB-CCCC-DDDD')).toBeInTheDocument();
    expect(screen.getByText(/Allow notifications next/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Continue to bits' }));

    await waitFor(() => expect(onAuthComplete).toHaveBeenCalledWith(newUser, null, 'enabled'));
    // requestPermission MUST fire synchronously BEFORE getPushKey network fetch so iOS Safari accepts the user gesture!
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(callOrder[0]).toBe('requestPermission');
    expect(getPushKey).toHaveBeenCalledOnce();
    expect(pushManager.subscribe).toHaveBeenCalledOnce();
    expect(subscribePush).toHaveBeenCalledWith({
      endpoint: 'https://push.example.com/sub/new-user',
      keys: { p256dh: 'p256dh_key', auth: 'auth_key' },
    });
    expect(registrationNeedsPushFor(newUser.id)).toBe(false);
  });

  it('still enters bits cleanly if the user denies notification permission during registration', async () => {
    const { requestPermission } = stubPushSupport('denied');
    vi.spyOn(bitsApi, 'register').mockResolvedValue({
      user: newUser,
      recoveryCode: 'BITS-AAAA-BBBB-CCCC-DDDD',
      connectedWith: null,
    });
    vi.spyOn(bitsApi, 'getPushKey').mockResolvedValue({ publicKey: 'key' });
    const subscribePush = vi.spyOn(bitsApi, 'subscribePush');
    const onAuthComplete = vi.fn();

    render(<AuthView initialMode="register" firstAccount accentColor="#C8F542" onAuthComplete={onAuthComplete} />);
    fireEvent.change(screen.getByLabelText('Handle'), { target: { value: 'samnew' } });
    fireEvent.change(screen.getByLabelText('Display Name'), { target: { value: 'Sam New' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'StrongPass1!' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Account/ }));

    await screen.findByText('BITS-AAAA-BBBB-CCCC-DDDD');
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Continue to bits' }));

    await waitFor(() => expect(onAuthComplete).toHaveBeenCalledWith(newUser, null, 'denied'));
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(subscribePush).not.toHaveBeenCalled();
  });

  it('does not re-prompt for notifications on password recovery (only new registrations)', async () => {
    const { requestPermission } = stubPushSupport('granted');
    vi.spyOn(bitsApi, 'recover').mockResolvedValue({
      user: newUser,
      recoveryCode: 'BITS-NEW1-NEW2-NEW3-NEW4',
    });
    const onAuthComplete = vi.fn();

    render(<AuthView initialMode="recover" accentColor="#C8F542" onAuthComplete={onAuthComplete} />);
    fireEvent.change(screen.getByLabelText('Handle'), { target: { value: 'samnew' } });
    fireEvent.change(screen.getByLabelText(/Saved Recovery Code/), { target: { value: 'BITS-OLD1-OLD2-OLD3-OLD4' } });
    fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'NewStrong1!' } });
    fireEvent.click(screen.getByRole('button', { name: /Reset Password/ }));

    await screen.findByText('BITS-NEW1-NEW2-NEW3-NEW4');
    expect(screen.queryByText(/Allow notifications next/i)).toBeNull();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Continue to bits' }));

    await waitFor(() => expect(onAuthComplete).toHaveBeenCalledWith(newUser, undefined, undefined));
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it('guides iPhone Safari users to Add to Home Screen and shows a one-tap Turn on notifications pill once installed', async () => {
    // Part 1: Registration in iOS Safari browser (not standalone, no PushManager)
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'
    );
    Reflect.deleteProperty(window, 'PushManager');
    vi.spyOn(bitsApi, 'register').mockResolvedValue({
      user: newUser,
      recoveryCode: 'BITS-IOS1-IOS2-IOS3-IOS4',
      connectedWith: null,
    });
    const onAuthComplete = vi.fn();

    render(<AuthView initialMode="register" firstAccount accentColor="#C8F542" onAuthComplete={onAuthComplete} />);
    fireEvent.change(screen.getByLabelText('Handle'), { target: { value: 'samnew' } });
    fireEvent.change(screen.getByLabelText('Display Name'), { target: { value: 'Sam New' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'StrongPass1!' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Account/ }));

    await screen.findByText('BITS-IOS1-IOS2-IOS3-IOS4');
    expect(screen.getByText(/add bits to your Home Screen/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Continue to bits' }));
    await waitFor(() => expect(onAuthComplete).toHaveBeenCalledOnce());
    expect(registrationNeedsPushFor(newUser.id)).toBe(true);
    cleanup();

    // Part 2: User opens installed Home Screen PWA (PushManager now ready) -> sees one-tap Turn on notifications pill!
    installServer();
    server.signedIn = true;
    server.me = person('samnew', 'Sam New');
    markRegistrationNeedsPush(server.me.id);
    const { requestPermission } = stubPushSupport('granted');
    server.instead['/api/push/key'] = {
      status: 200,
      body: { publicKey: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U' },
    };
    server.instead['/api/push/subscribe'] = { status: 200, body: { id: 'dev-ios', ok: true } };

    render(<App />);
    const pill = await screen.findByRole('button', { name: 'Turn on notifications' });
    await act(async () => {
      fireEvent.click(pill);
    });
    await waitFor(() => expect(requestPermission).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Turn on notifications' })).toBeNull());
    expect(server.calls).toContain('POST /api/push/subscribe');
    expect(registrationNeedsPushFor(server.me.id)).toBe(false);
  });
});

describe('dismissible notification and OS-aware install popup on update and sign-up', () => {
  it('shows the popup to existing signed-in users without notifications, remembers Not now dismissal across reload, and lets them enable later', async () => {
    installServer();
    server.signedIn = true;
    server.me = person('existing', 'Existing User');
    clearNotificationPromptDismissed(server.me.id);
    stubPushSupport('granted', 'default');
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36'
    );

    render(<App />);
    const popup = await screen.findByTestId('notification-prompt-popup');
    expect(popup).toBeInTheDocument();
    const guide = screen.getByTestId('popup-install-guide');
    expect(guide).toHaveAttribute('data-os', 'android');
    expect(screen.getByText(/How to install on Android \(Chrome\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Install app/i)).toBeInTheDocument();

    // User can dismiss with Not now without being locked out
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByTestId('notification-prompt-popup')).toBeNull());
    expect(hasDismissedNotificationPrompt(server.me.id)).toBe(true);
    cleanup();

    // Next reload does not nag the user again
    render(<App />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Share a new Bit' })).toBeInTheDocument());
    expect(screen.queryByTestId('notification-prompt-popup')).toBeNull();
  });

  it('shows iPhone Safari Home Screen install steps to existing iPhone browser users when update pushes', async () => {
    installServer();
    server.signedIn = true;
    server.me = person('iosfriend', 'iOS Friend');
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'
    );
    Reflect.deleteProperty(window, 'PushManager');

    render(<App />);
    expect(await screen.findByTestId('notification-prompt-popup')).toBeInTheDocument();
    expect(screen.getByText(/Install bits & get notifications/i)).toBeInTheDocument();
    const guide = screen.getByTestId('popup-install-guide');
    expect(guide).toHaveAttribute('data-os', 'ios');
    expect(screen.getByText(/How to install on iPhone \(Safari\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Add to Home Screen/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    await waitFor(() => expect(screen.queryByTestId('notification-prompt-popup')).toBeNull());
  });

  it('does not interrupt existing users who already have notifications enabled', async () => {
    installServer();
    server.signedIn = true;
    server.me = person('alreadyon', 'Already On');
    const { pushManager, subObj } = stubPushSupport('granted', 'granted');
    pushManager.getSubscription.mockResolvedValue(subObj);
    server.instead['/api/push/devices'] = {
      status: 200,
      body: {
        devices: [{ id: 'd1', label: 'Phone', createdAt: new Date().toISOString() }],
        here: { on: true, mine: true, id: 'd1', label: 'Phone' },
      },
    };

    render(<App />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Share a new Bit' })).toBeInTheDocument());
    expect(screen.queryByTestId('notification-prompt-popup')).toBeNull();
  });

  it('shows desktop install guidance, standalone Home Screen badge, and install-only mode cleanly', () => {
    stubPushSupport('granted', 'default');
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'
    );

    const onClose = vi.fn();
    const { rerender } = render(<NotificationGate onEnabled={vi.fn()} onClose={onClose} />);
    expect(screen.getByTestId('popup-install-guide')).toHaveAttribute('data-os', 'desktop');
    expect(screen.getByText(/Safari/i)).toBeInTheDocument();
    expect(screen.getByText(/Chrome/i)).toBeInTheDocument();

    // Escape closes the popup cleanly
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();

    // Standalone PWA shows installed pill instead of browser install steps
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({
        matches: true,
        media: '(display-mode: standalone)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })
    );
    rerender(<NotificationGate onEnabled={vi.fn()} onClose={onClose} />);
    expect(screen.getByText('Installed on your Home Screen')).toBeInTheDocument();

    // Install-only mode (after Android Chrome registration already granted push) shows Done, no duplicate enable button
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({
        matches: false,
        media: '(display-mode: standalone)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })
    );
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36'
    );
    rerender(<NotificationGate notificationsEnabled onEnabled={vi.fn()} onClose={onClose} />);
    expect(screen.getByText('Add bits to your Home Screen')).toBeInTheDocument();
    expect(screen.getByText('Notifications are on for this device')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Turn on notifications' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
  });
});
