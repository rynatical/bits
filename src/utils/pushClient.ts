/**
 * GC Hub-grade Web Push helper for iPhone Standalone PWA & Android Chrome.
 */

export type PushGateState =
  | { status: 'ready' }
  | { status: 'insecure-context'; message: string }
  | { status: 'ios-needs-homescreen'; message: string }
  | { status: 'unsupported'; message: string }
  | { status: 'denied'; message: string };

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

export type DeviceOs = 'ios' | 'android' | 'desktop';

export function detectDeviceOs(): DeviceOs {
  if (isIosDevice()) return 'ios';
  if (typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent || '')) return 'android';
  return 'desktop';
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone)
  );
}

export function checkPushGate(): PushGateState {
  if (typeof window === 'undefined') {
    return { status: 'unsupported', message: 'Browser environment unavailable' };
  }
  if (!window.isSecureContext) {
    return {
      status: 'insecure-context',
      message: 'Notifications only work on the secure (https) address of bits.',
    };
  }
  if (isIosDevice() && !isStandalonePwa() && !('PushManager' in window)) {
    return {
      status: 'ios-needs-homescreen',
      message: 'On iPhone: tap Share → Add to Home Screen, then open bits from your Home Screen to enable notifications.',
    };
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return { status: 'unsupported', message: 'This browser does not support notifications.' };
  }
  if (Notification.permission === 'denied') {
    return {
      status: 'denied',
      message: 'Notifications are blocked in your browser/site settings. Re-enable them for bits to get Daily Prompts & replies.',
    };
  }
  return { status: 'ready' };
}

export async function sha256Hex16(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 16);
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function registerBitsServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    return await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  } catch {
    return null;
  }
}

/** Where this device receives its notifications, if they are on. */
export async function getCurrentEndpoint(): Promise<string | null> {
  try {
    const reg = await navigator.serviceWorker?.getRegistration('/');
    return (await reg?.pushManager?.getSubscription())?.endpoint ?? null;
  } catch {
    return null;
  }
}

export async function getCurrentEndpointKey(): Promise<string | null> {
  const endpoint = await getCurrentEndpoint();
  return endpoint && sha256Hex16(endpoint);
}

/** Subscribes this device after Notification.permission === 'granted' is already secured. */
export async function subscribeAfterPermission(
  publicVapidKey: string,
  serverKnowsThisDevice: boolean
): Promise<{ endpoint: string; keys: { p256dh: string; auth: string } }> {
  // Always register AND await activation so fresh SW installs never race pushManager.subscribe (fixes F13!)
  await registerBitsServiceWorker();
  const reg = await navigator.serviceWorker.ready;
  const appServerKey = urlBase64ToUint8Array(publicVapidKey);

  let sub = await reg.pushManager.getSubscription();
  // GC Hub dead/mismatched subscription recovery: unsubscribe cleanly before re-subscribing!
  if (sub) {
    const existingKey = sub.options?.applicationServerKey
      ? new Uint8Array(sub.options.applicationServerKey)
      : null;
    const keyMismatch =
      !existingKey ||
      existingKey.length !== appServerKey.length ||
      existingKey.some((b, i) => b !== appServerKey[i]);
    if (keyMismatch || !serverKnowsThisDevice) {
      try {
        await sub.unsubscribe();
      } catch {
        // ignore
      }
      sub = null;
    }
  }

  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: appServerKey,
    });
  }

  const json = sub.toJSON();
  if (!sub.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
    throw new Error('Browser returned an incomplete push subscription');
  }
  return {
    endpoint: sub.endpoint,
    keys: {
      p256dh: json.keys.p256dh,
      auth: json.keys.auth,
    },
  };
}

/**
 * Enables Web Push on this device following GC Hub's stale/mismatched subscription recovery rule.
 */
export async function enablePushOnThisDevice(
  publicVapidKey: string,
  serverKnowsThisDevice: boolean
): Promise<{ endpoint: string; keys: { p256dh: string; auth: string } }> {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    throw new Error('Notification permission was not granted');
  }
  return subscribeAfterPermission(publicVapidKey, serverKnowsThisDevice);
}

export type RegistrationPushResult = 'enabled' | 'denied' | 'unavailable';
export type PushEnforcementStatus = 'active' | 'needs-action' | 'not-applicable';

/** True on phones/browsers where Web Push is supported (or unlocked via iPhone Home Screen). */
export function requiresNotificationGate(gate: PushGateState = checkPushGate()): boolean {
  return gate.status === 'ready' || gate.status === 'denied' || gate.status === 'ios-needs-homescreen';
}

/**
 * Verifies whether this device has active push notifications for the signed-in user.
 * When browser permission is already 'granted', silently subscribes/links with the server
 * without bothering the user. Returns 'needs-action' when the mandatory gate must be shown.
 */
export async function verifyOrAutoEnablePush(
  getDevices: (
    hereKey: string | null
  ) => Promise<{ here: { on: boolean; mine: boolean; id: string | null; label: string | null } | null }>,
  fetchKey: () => Promise<string>,
  saveSubscription: (sub: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
    label?: string;
  }) => Promise<unknown>
): Promise<PushEnforcementStatus> {
  const gate = checkPushGate();
  if (!requiresNotificationGate(gate)) return 'not-applicable';
  if (gate.status === 'denied' || gate.status === 'ios-needs-homescreen') return 'needs-action';
  if (Notification.permission !== 'granted') return 'needs-action';

  const existingEndpoint = await getCurrentEndpoint();
  try {
    const hereKey = existingEndpoint ? await sha256Hex16(existingEndpoint) : null;
    const { here } = await getDevices(hereKey);
    if (here?.mine) return 'active';
    const publicKey = await fetchKey();
    if (!publicKey) return 'needs-action';
    const sub = await subscribeAfterPermission(publicKey, false);
    await saveSubscription({ ...sub, label: here?.label ?? undefined });
    return 'active';
  } catch {
    // Do not lock out an offline user who already granted permission and holds a valid local subscription.
    return existingEndpoint ? 'active' : 'needs-action';
  }
}

/**
 * Requests notification permission SYNCHRONOUSLY inside a user tap gesture (required on iOS Safari PWA)
 * while fetching the VAPID key in parallel, then subscribes the device immediately.
 */
export async function enablePushWithGesture(
  fetchKey: () => Promise<string>,
  saveSubscription: (sub: { endpoint: string; keys: { p256dh: string; auth: string } }) => Promise<unknown>,
  serverKnowsThisDevice = false
): Promise<RegistrationPushResult> {
  const gate = checkPushGate();
  if (gate.status !== 'ready') return 'unavailable';
  const permPromise = Notification.requestPermission();
  const keyPromise = fetchKey().catch(() => null);
  const perm = await permPromise;
  if (perm !== 'granted') return 'denied';
  const publicKey = await keyPromise;
  if (!publicKey) return 'unavailable';
  const sub = await subscribeAfterPermission(publicKey, serverKnowsThisDevice);
  await saveSubscription(sub);
  return 'enabled';
}

const PENDING_REG_PUSH_KEY = 'bits_pending_reg_push_v1';

export function markRegistrationNeedsPush(userId: string): void {
  try {
    localStorage.setItem(PENDING_REG_PUSH_KEY, userId);
  } catch {
    // private mode
  }
}

export function clearRegistrationNeedsPush(): void {
  try {
    localStorage.removeItem(PENDING_REG_PUSH_KEY);
  } catch {
    // private mode
  }
}

export function registrationNeedsPushFor(userId: string): boolean {
  try {
    return localStorage.getItem(PENDING_REG_PUSH_KEY) === userId;
  } catch {
    return false;
  }
}

const NOTIF_PROMPT_SEEN_PREFIX = 'bits_notif_prompt_v1_seen_';

export function hasDismissedNotificationPrompt(userId: string): boolean {
  try {
    return localStorage.getItem(`${NOTIF_PROMPT_SEEN_PREFIX}${userId}`) === '1';
  } catch {
    return false;
  }
}

export function markNotificationPromptDismissed(userId: string): void {
  try {
    localStorage.setItem(`${NOTIF_PROMPT_SEEN_PREFIX}${userId}`, '1');
  } catch {
    // private mode
  }
}

export function clearNotificationPromptDismissed(userId: string): void {
  try {
    localStorage.removeItem(`${NOTIF_PROMPT_SEEN_PREFIX}${userId}`);
  } catch {
    // private mode
  }
}
