// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitsApi } from '../../src/api/client.ts';
import { linkPushToSignIn, rememberPushBeforeSignOut } from '../../src/utils/pushLink.ts';

type Here =
  | { on: boolean; mine: boolean; id: string | null; label: string | null; droppedAtSignOut?: boolean }
  | null;

describe('keeping notifications on this phone with the person who is signed in', () => {
  let subscribe: ReturnType<typeof vi.spyOn>;
  let here: Here;
  let hasSubscription: boolean;

  beforeEach(() => {
    localStorage.clear();
    here = { on: true, mine: true, id: 'dev_1', label: 'My phone' };
    hasSubscription = true;
    const sub = {
      endpoint: 'https://push.example/1',
      toJSON: () => ({ keys: { p256dh: 'p', auth: 'a' } }),
    };
    vi.stubGlobal('navigator', {
      serviceWorker: {
        getRegistration: async () => ({ pushManager: { getSubscription: async () => (hasSubscription ? sub : null) } }),
      },
    });
    vi.stubGlobal('crypto', { subtle: { digest: async () => new ArrayBuffer(32) } });
    vi.spyOn(bitsApi, 'getPushDevices').mockImplementation(async () => ({ devices: [], here }));
    subscribe = vi.spyOn(bitsApi, 'subscribePush').mockResolvedValue({ ok: true, device: {} as never });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('tells the server again when they are on here, with the same name', async () => {
    await linkPushToSignIn('u_1');
    expect(subscribe).toHaveBeenCalledWith({
      endpoint: 'https://push.example/1',
      keys: { p256dh: 'p', auth: 'a' },
      label: 'My phone',
    });
  });

  it('never turns them on by itself', async () => {
    here = { on: false, mine: false, id: null, label: null };
    await linkPushToSignIn('u_1');
    here = { on: true, mine: false, id: null, label: null }; // somebody else uses this phone for theirs
    await linkPushToSignIn('u_1');
    hasSubscription = false;
    await linkPushToSignIn('u_1');
    expect(subscribe).not.toHaveBeenCalled();
  });

  it('turns them on again when the server ended them only because another device was signed out', async () => {
    here = { on: false, mine: false, id: null, label: null, droppedAtSignOut: true };
    await linkPushToSignIn('u_1');
    expect(subscribe).toHaveBeenCalledTimes(1);
    here = { on: true, mine: false, id: null, label: null, droppedAtSignOut: true }; // somebody else's now
    await linkPushToSignIn('u_1');
    expect(subscribe).toHaveBeenCalledTimes(1);
  });

  it('leaves them off when the phone does not allow them any more', async () => {
    here = { on: false, mine: false, id: null, label: null, droppedAtSignOut: true };
    vi.stubGlobal('Notification', { permission: 'denied' });
    await linkPushToSignIn('u_1');
    expect(subscribe).not.toHaveBeenCalled();
    vi.stubGlobal('Notification', { permission: 'granted' });
    await linkPushToSignIn('u_1');
    expect(subscribe).toHaveBeenCalledTimes(1);
  });

  it('turns them on again for the same person who signed out here, once, and not for somebody else', async () => {
    await rememberPushBeforeSignOut('u_1');
    here = { on: false, mine: false, id: null, label: null };
    await linkPushToSignIn('u_2');
    expect(subscribe).not.toHaveBeenCalled();

    here = { on: true, mine: true, id: 'dev_1', label: 'My phone' };
    await rememberPushBeforeSignOut('u_1');
    here = { on: false, mine: false, id: null, label: null };
    await linkPushToSignIn('u_1');
    await linkPushToSignIn('u_1');
    expect(subscribe).toHaveBeenCalledTimes(1);
  });

  it('does not remember anything when they were off, and never gets in the way of signing in or out', async () => {
    here = { on: false, mine: false, id: null, label: null };
    await rememberPushBeforeSignOut('u_1');
    await linkPushToSignIn('u_1');
    expect(subscribe).not.toHaveBeenCalled();

    vi.spyOn(bitsApi, 'getPushDevices').mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(rememberPushBeforeSignOut('u_1')).resolves.toBeUndefined();
    await expect(linkPushToSignIn('u_1')).resolves.toBeUndefined();
  });
});
