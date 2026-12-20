import { bitsApi } from '../api/client';
import { getCurrentEndpointKey } from './pushClient';

/** Who had notifications on here when they signed out, so signing in again does not leave them off. */
const SIGNED_OUT_KEY = 'bits_push_signed_out_user';

/**
 * Call after signing in and when the app starts. Notifications belong to a sign-in: signing a
 * device out ends them. This renews that link, and never turns on what was off.
 */
export async function linkPushToSignIn(userId: string): Promise<void> {
  const cameBack = localStorage.getItem(SIGNED_OUT_KEY) === userId;
  localStorage.removeItem(SIGNED_OUT_KEY);
  try {
    const registration = await navigator.serviceWorker?.getRegistration('/');
    const subscription = await registration?.pushManager?.getSubscription();
    const keys = subscription?.toJSON().keys;
    if (!subscription || !keys?.p256dh || !keys.auth) return;
    if (typeof Notification !== 'undefined' && Notification.permission !== 'granted') return;
    const { here } = await bitsApi.getPushDevices(await getCurrentEndpointKey());
    // Nobody turned them off here: they only ended because this sign-in, or that of another device, did
    const endedBySignOut = cameBack || here?.droppedAtSignOut;
    if (!here?.mine && !(endedBySignOut && !here?.on)) return;
    await bitsApi.subscribePush({
      endpoint: subscription.endpoint,
      keys: { p256dh: keys.p256dh, auth: keys.auth },
      label: here?.label ?? undefined,
    });
  } catch {
    // Not now, then at the next start
  }
}

/** Call before signing out. */
export async function rememberPushBeforeSignOut(userId: string): Promise<void> {
  try {
    const { here } = await bitsApi.getPushDevices(await getCurrentEndpointKey(), { atOnce: true });
    if (here?.mine) localStorage.setItem(SIGNED_OUT_KEY, userId);
  } catch {
    // Signing out matters more
  }
}
