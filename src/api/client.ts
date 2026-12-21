import {
  ActivityItem,
  ActivityTimelineEntry,
  CommentGif,
  Friend,
  NotificationPrefs,
  OpenInvite,
  PushDeviceInfo,
  Reply,
  SentPost,
  SignedInDevice,
  UpdateStatusInfo,
  VideoReplySummary,
} from '../types';
import { heardFromServer, noAnswer } from '../utils/connection';
import { getCurrentEndpoint } from '../utils/pushClient';

export class BitsApiError extends Error {
  status: number;
  code?: string;
  reason?: string;
  /** How long a busy server asks to be left alone */
  retryAfterMs?: number;
  /** The message is the server's own, not something in front of it or this app. */
  fromBits: boolean;
  constructor(
    message: string,
    status: number,
    code?: string,
    reason?: string,
    retryAfterMs?: number,
    fromBits = false
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.reason = reason;
    this.retryAfterMs = retryAfterMs;
    this.fromBits = fromBits;
  }
}

const WENT_WRONG = 'Something went wrong. Please try again.';
const NO_CONNECTION = 'No connection. Check your internet and try again.';
const NOT_REACHED = "bits can't be reached right now. Try again in a minute.";
/** A phone by itself waits for minutes. Only for questions: what is being sent might arrive twice. */
const LONGEST_SILENCE_MS = 20_000;

const isFromBits = (res: Response) => res.headers.get('x-bits-app') === '1';

/**
 * Reverse-proxy resilient JSON reader (GC Hub pattern):
 * Verifies X-Bits-App: 1 header so 502/503 HTML proxy error pages during restarts never crash JSON.parse.
 */
async function readJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (!isFromBits(res) && res.status >= 500) throw new BitsApiError(NOT_REACHED, res.status);
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new BitsApiError(WENT_WRONG, res.status);
    }
  }
  if (!res.ok) {
    // A plain 500 is a fault nobody planned for: its text is for the log, not for a person
    const fromBits = isFromBits(res) && typeof parsed.error === 'string' && res.status !== 500;
    throw new BitsApiError(
      fromBits ? (parsed.error as string) : WENT_WRONG,
      res.status,
      typeof parsed.code === 'string' ? parsed.code : undefined,
      typeof parsed.reason === 'string' ? parsed.reason : undefined,
      Number(res.headers.get('retry-after')) * 1000 || undefined,
      fromBits
    );
  }
  return parsed as T;
}

/** The password was changed, and this phone has not heard of it yet: it still has its old cookie. */
export const isPasswordChanged = (err: unknown): boolean =>
  err instanceof BitsApiError && err.status === 409 && err.code === 'answer-outstanding';

/** While true, the page that changed the password is sending that again. Then everything works as before. */
let passwordIsSentAgain = false;
export const holdOtherRequests = (hold: boolean) => {
  passwordIsSentAgain = hold;
};
const OTHERS_WAIT_MS = 10_000;

/** Nothing was done for a request in between, so it waits for the new cookie and is sent again. */
async function onceSignedIn<T>(request: () => Promise<T>): Promise<T> {
  const giveUpAt = Date.now() + OTHERS_WAIT_MS;
  for (;;) {
    const heldBefore = passwordIsSentAgain;
    try {
      return await request();
    } catch (err) {
      // A request sent while the password page was retrying still carried the old cookie: give it another try once the new one lands.
      if (!isPasswordChanged(err) || (!passwordIsSentAgain && !heldBefore && Date.now() >= giveUpAt)) throw err;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

const apiFetch = <T>(url: string, init?: RequestInit & { background?: boolean }): Promise<T> =>
  onceSignedIn(() => fetchOnce<T>(url, init));

async function fetchOnce<T>(
  url: string,
  init: RequestInit & { background?: boolean } = {}
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('X-Bits-Client', '1');
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (init.background) {
    headers.set('X-Bits-Background', '1');
  }
  return ask(url, { credentials: 'same-origin', ...init, headers }, readJson<T>);
}

async function ask<T>(url: string, init: RequestInit, read: (res: Response) => Promise<T>): Promise<T> {
  const caller = init.signal;
  if (caller?.aborted) throw new BitsApiError(NO_CONNECTION, 0);
  const limit = init.method ? null : new AbortController();
  let timedOut = false;
  const onCallerAbort = () => limit?.abort();
  if (limit && caller) caller.addEventListener('abort', onCallerAbort, { once: true });
  const timer = limit
    ? setTimeout(() => {
        timedOut = true;
        limit.abort();
      }, LONGEST_SILENCE_MS)
    : undefined;
  try {
    const res = await fetch(url, { ...init, signal: limit ? limit.signal : caller });
    if (isFromBits(res)) heardFromServer();
    else noAnswer();
    return await read(res);
  } catch (err) {
    if (err instanceof BitsApiError) throw err;
    noAnswer();
    throw new BitsApiError(timedOut ? NOT_REACHED : NO_CONNECTION, 0); // no answer ever came
  } finally {
    clearTimeout(timer);
    if (limit && caller) caller.removeEventListener('abort', onCallerAbort);
  }
}

let afterOthersSignedOut = () => {};
/** For after a new password or signing out all others: that can have ended the notifications on this phone too. */
export const onOthersSignedOut = (then: () => void) => {
  afterOthersSignedOut = then;
};

/** Says which phone this is, because every other one loses its notifications. */
async function signingOutOthers<T>(
  url: string,
  init: RequestInit,
  body: { attemptId?: string; [key: string]: unknown } = {}
): Promise<T> {
  const pushEndpoint = await getCurrentEndpoint();
  if (init.signal?.aborted) throw new BitsApiError(NO_CONNECTION, 0);
  const { attemptId, ...rest } = body;
  const payload = { ...rest, ...(attemptId !== undefined && { attemptId }), pushEndpoint };
  const done = await apiFetch<T>(url, { ...init, signal: init.signal, body: JSON.stringify(payload) });
  afterOthersSignedOut();
  return done;
}

/** A single byte is enough to know whether it is there. */
const ONE_BYTE: RequestInit = { credentials: 'same-origin', cache: 'no-store', headers: { Range: 'bytes=0-0' } };

async function readWhetherThere(res: Response): Promise<'there' | 'gone'> {
  if (isFromBits(res) && res.ok) return 'there';
  if (isFromBits(res) && [403, 404, 410].includes(res.status)) return 'gone';
  await readJson(res);
  throw new BitsApiError(NOT_REACHED, res.status); // something else answered, such as a wifi that wants a sign-in
}

/** Like apiFetch, but says how much has been sent: fetch cannot do that. */
const apiUpload = <T>(
  url: string,
  body: string,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal
): Promise<T> => onceSignedIn(() => uploadOnce<T>(url, body, onProgress, signal));

function uploadOnce<T>(
  url: string,
  body: string,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    if (signal?.aborted) return reject(new BitsApiError(NO_CONNECTION, 0));
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.open('POST', url);
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.setRequestHeader('X-Bits-Client', '1');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total);
    };
    xhr.onerror = () => reject(new BitsApiError(NO_CONNECTION, 0));
    xhr.onabort = xhr.onerror;
    xhr.onload = () => {
      const headers = { 'x-bits-app': xhr.getResponseHeader('x-bits-app') ?? '' };
      resolve(readJson<T>(new Response(xhr.responseText, { status: xhr.status, headers })));
    };
    xhr.send(body);
  });
}

export interface ApiUser {
  id: string;
  handle: string;
  displayName: string;
  firstName: string;
  initials: string;
  bio: string;
  currentVibe?: string;
  avatarGradient: string;
  avatarUrl?: string;
  role: string;
  notifPrefs?: NotificationPrefs;
}

/** You, with the profile picture the server has now. */
export interface AvatarAnswer {
  user: ApiUser;
  /** The id a phone made up for the save this picture came from. */
  saveId?: string;
}

export function apiUserToFriend(u: ApiUser, isYou = false): Friend {
  return {
    id: u.id,
    handle: u.handle,
    name: u.displayName,
    firstName: isYou ? 'You' : u.firstName,
    initials: u.initials,
    bio: u.bio || '',
    currentVibe: u.currentVibe,
    avatarGradient: u.avatarGradient,
    avatarUrl: u.avatarUrl,
    metViaNfcDate: '',
    mutualFriendIds: [],
    role: u.role,
    notifPrefs: u.notifPrefs,
    isYou,
  };
}

export const bitsApi = {
  // Auth
  me: () => apiFetch<{ user: ApiUser }>('/api/auth/me', { cache: 'no-store' }),
  register: (body: {
    handle: string;
    displayName: string;
    password: string;
    inviteCode?: string;
    waitlistClaimToken?: string;
    /** See useAttemptId. The server answers a repeat as it would have the first time. */
    attemptId: string;
  }, signal: AbortSignal) =>
    apiFetch<{
      user: ApiUser;
      recoveryCode: string;
      connectedWith: { id: string; handle: string; displayName: string } | null;
      retroactiveConnections?: Array<{ id: string; handle: string; displayName: string }>;
    }>('/api/auth/register', { method: 'POST', body: JSON.stringify(body), signal }),
  login: (body: { handle: string; password: string; inviteCode?: string }) =>
    apiFetch<{
      user: ApiUser;
      connectedWith: { id: string; handle: string; displayName: string } | null;
    }>('/api/auth/login', { method: 'POST', body: JSON.stringify(body) }),
  recover: (
    body: { handle: string; recoveryCode: string; newPassword: string; attemptId: string },
    signal: AbortSignal
  ) =>
    apiFetch<{ user: ApiUser; recoveryCode: string }>('/api/auth/recover', {
      method: 'POST',
      body: JSON.stringify(body),
      signal,
    }),
  logout: () => apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  updateProfile: (body: { displayName?: string; bio?: string; currentVibe?: string }) =>
    apiFetch<{ user: ApiUser }>('/api/profile', { method: 'PATCH', body: JSON.stringify(body) }),
  getAvatar: () => apiFetch<AvatarAnswer>('/api/profile/avatar', { cache: 'no-store' }),
  setAvatar: (jpeg: Blob, saveId: string, signal?: AbortSignal) =>
    apiFetch<AvatarAnswer>('/api/profile/avatar', {
      method: 'PUT',
      headers: { 'Content-Type': 'image/jpeg', 'X-Bits-Save-Id': saveId },
      body: jpeg,
      signal,
    }),
  removeAvatar: (signal?: AbortSignal) =>
    apiFetch<AvatarAnswer>('/api/profile/avatar', { method: 'DELETE', signal }),

  // Circle & NFC
  getCircle: () =>
    apiFetch<{
      friends: Array<
        ApiUser & { metViaNfcDate: string; mutualFriendIds: string[] }
      >;
    }>('/api/circle'),
  /** `reuse`: the newest link nobody has used yet, if there is one, instead of one more */
  createNfcInvite: (label?: string, reuse = false) =>
    apiFetch<{ invite: { code: string; label: string; url: string; path: string; expiresAt: number } }>(
      '/api/nfc/invites',
      { method: 'POST', body: JSON.stringify({ label, reuse }) }
    ),
  previewNfcInvite: (code: string) =>
    apiFetch<{
      code: string;
      label: string;
      inviter: {
        id: string;
        handle: string;
        displayName: string;
        initials: string;
        avatarGradient: string;
        avatarUrl?: string;
      };
    }>(`/api/nfc/invites/${encodeURIComponent(code)}`),
  acceptNfcInvite: (code: string) =>
    apiFetch<{ ok: boolean; connectedWith: { id: string; handle: string; displayName: string } }>(
      `/api/nfc/invites/${encodeURIComponent(code)}/accept`,
      { method: 'POST' }
    ),

  // NFC Waitlist (required Apple ID email for TestFlight + retroactive tap memory)
  joinWaitlist: (body: {
    appleIdEmail: string;
    displayName?: string;
    deviceType?: 'ios' | 'android';
    inviteCode?: string;
    /** From an earlier sign-up on this phone, so it can collect several inviters. */
    waitlistClaimToken?: string;
  }) =>
    apiFetch<{
      ok: boolean;
      waitlistId: string;
      claimToken: string;
      appleIdEmail: string;
      tappedInBy: { id: string; handle: string; displayName: string } | null;
    }>('/api/waitlist', { method: 'POST', body: JSON.stringify(body) }),
  getAdminWaitlist: () =>
    apiFetch<{
      entries: Array<{
        id: string;
        appleIdEmail: string;
        displayName: string;
        deviceType: 'ios' | 'android';
        status: 'pending' | 'invited' | 'joined';
        createdAt: number;
        tappedInBy: Array<{
          id: string;
          handle: string;
          displayName: string;
          metContext: string;
          tappedAt: number;
        }>;
      }>;
      pendingCount: number;
      testFlightCsv: string;
    }>('/api/admin/waitlist', { cache: 'no-store' }),
  updateWaitlistStatus: (id: string, status: 'pending' | 'invited') =>
    apiFetch<{ ok: boolean; status: string }>(`/api/admin/waitlist/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),

  // Feed & Lazy Comments
  getFeed: (cursor?: number | null, limit = 15) =>
    apiFetch<{ posts: SentPost[]; nextCursor: number | null; hasMore: boolean }>(
      `/api/feed?limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`
    ),
  /** One person's posts, newest first, with how many there are in total. */
  getPostsBy: (authorId: string, cursor?: number | null, limit = 20) =>
    apiFetch<{
      posts: SentPost[];
      nextCursor: number | null;
      hasMore: boolean;
      counts: { bits: number; talk: number };
    }>(`/api/feed?author=${encodeURIComponent(authorId)}&limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`),
  getPost: (id: string) => apiFetch<{ post: SentPost }>(`/api/posts/${encodeURIComponent(id)}`),
  /** `sentAs` comes along when this, or an earlier version of it, was there already (see useSend). */
  createPost: (body: Record<string, unknown>, signal?: AbortSignal) =>
    apiFetch<{ post: SentPost; sentAs?: string }>('/api/posts', {
      method: 'POST',
      body: JSON.stringify(body),
      signal,
    }),
  /** Whether a send without an answer arrived, in any version, and as which post. */
  getSentPost: (clientId: string) =>
    apiFetch<{ post: SentPost | null; sentAs?: string }>(`/api/posts/sent/${encodeURIComponent(clientId)}`),
  uploadMedia: (
    body: {
      kind: 'photo' | 'video' | 'audio';
      mimeType: string;
      dataBase64: string;
      proxyDataUrl?: string;
    },
    onProgress?: (fraction: number) => void,
    signal?: AbortSignal
  ) => {
    type Uploaded = { mediaKey: string; mediaUrl: string; proxyDataUrl?: string; sizeBytes: number };
    const url = '/api/media/upload';
    return onProgress
      ? apiUpload<Uploaded>(url, JSON.stringify(body), onProgress, signal)
      : apiFetch<Uploaded>(url, { method: 'POST', body: JSON.stringify(body), signal });
  },
  /** Whether the server still has a photo, video or recording for you. Rejects when it can't say. */
  checkMedia: (url: string) => ask(url, ONE_BYTE, readWhetherThere),
  getComments: (postId: string) =>
    apiFetch<{ comments: Reply[]; videoReplies?: VideoReplySummary[] }>(
      `/api/posts/${encodeURIComponent(postId)}/comments`
    ),
  addComment: (
    postId: string,
    body: {
      type: 'text' | 'audio' | 'gif';
      text?: string;
      replyToCommentId?: string;
      audioKey?: string;
      audioDurationSec?: number;
      audioBars?: number[];
      gif?: CommentGif;
      /** Made up per send (see useSend). Sending the same one again never posts twice. */
      clientId?: string;
    }
  ) =>
    apiFetch<{ comment: Reply }>(`/api/posts/${encodeURIComponent(postId)}/comments`, {
      method: 'POST',
      body: JSON.stringify(body),
      keepalive: true, // still goes out when the app is closed in the same moment
    }),
  getSavedGifs: () => apiFetch<{ gifs: CommentGif[] }>('/api/gifs'),
  createSavedGif: (body: {
    sourcePostId: string;
    mediaKey: string;
    posterKey?: string;
    width: number;
    height: number;
    title?: string;
  }) =>
    apiFetch<{ gif: CommentGif }>('/api/gifs', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  saveGifFromComment: (postId: string, commentId: string) =>
    apiFetch<{ gif: CommentGif }>('/api/gifs/save', {
      method: 'POST',
      body: JSON.stringify({ postId, commentId }),
    }),
  deleteSavedGif: (id: string) =>
    apiFetch<{ ok: true }>(`/api/gifs/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Daily Prompt
  getTodayPrompt: () =>
    apiFetch<{
      prompt: {
        id: string;
        question: string;
        windowMinutes: number;
        secondsRemaining: number;
        locked: boolean;
        answeredBy: string[];
        responses: Array<{
          id: string;
          authorId: string;
          mediaType: 'photo' | 'video';
          mediaUrl: string;
          videoUrl?: string;
          durationSec?: number;
          timestamp: string;
          isOwnPost: boolean;
          visualReplies: Array<{
            id: string;
            authorId: string;
            mediaType: 'photo' | 'video';
            mediaUrl: string;
            videoUrl?: string;
            timestamp: string;
          }>;
        }>;
      } | null;
    }>('/api/prompt/today'),
  triggerPrompt: () =>
    apiFetch<{ id: string; secondsRemaining: number }>('/api/prompt/trigger', { method: 'POST' }),
  postPromptResponse: (
    promptId: string,
    body: {
      mediaType: 'photo' | 'video';
      mediaKey?: string;
      mediaUrl?: string;
      videoKey?: string;
      videoUrl?: string;
      durationSec?: number;
    }
  ) =>
    apiFetch<{
      response: {
        id: string;
        authorId: string;
        mediaType: 'photo' | 'video';
        mediaUrl: string;
        videoUrl?: string;
        durationSec?: number;
        timestamp: string;
        isOwnPost: boolean;
        visualReplies: Array<{
          id: string;
          authorId: string;
          mediaType: 'photo' | 'video';
          mediaUrl: string;
          videoUrl?: string;
          timestamp: string;
        }>;
      };
    }>(`/api/prompt/${encodeURIComponent(promptId)}/responses`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  postPromptVisualReply: (
    responseId: string,
    body: {
      mediaType: 'photo' | 'video';
      mediaKey?: string;
      mediaUrl?: string;
      videoKey?: string;
      videoUrl?: string;
      clientId?: string;
    }
  ) =>
    apiFetch<{
      reply: {
        id: string;
        authorId: string;
        mediaType: 'photo' | 'video';
        mediaUrl: string;
        videoUrl?: string;
        timestamp: string;
      };
      sentAs?: string;
    }>(`/api/prompt/responses/${encodeURIComponent(responseId)}/replies`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Web Push & Notification Preferences
  getPushKey: () => apiFetch<{ publicKey: string }>('/api/push/key', { cache: 'no-store' }),
  getPushDevices: (here?: string | null, { atOnce = false } = {}) =>
    (atOnce ? fetchOnce : apiFetch)<{
      devices: PushDeviceInfo[];
      here: {
        on: boolean;
        mine: boolean;
        id: string | null;
        label: string | null;
        /** They were on for you here, and ended only because another device was signed out */
        droppedAtSignOut?: boolean;
      } | null;
    }>(`/api/push/devices${here ? `?here=${encodeURIComponent(here)}` : ''}`, { cache: 'no-store' }),
  subscribePush: (body: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
    label?: string;
    takeOver?: boolean;
  }) =>
    apiFetch<{ ok: boolean; device: PushDeviceInfo }>('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  unsubscribePush: (body: { id?: string; endpoint?: string }) =>
    apiFetch<{ removed: boolean }>('/api/push/unsubscribe', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  testPush: (id: string) =>
    apiFetch<{ ok: boolean; error?: string; gone?: boolean }>('/api/push/test', {
      method: 'POST',
      body: JSON.stringify({ id }),
    }),
  /** `postsOffFor`: ids of the friends whose new posts you do not want to hear about */
  getNotifPrefs: () =>
    apiFetch<{ prefs: NotificationPrefs; postsOffFor: string[] }>('/api/notifications/prefs', { cache: 'no-store' }),
  setFriendPosts: (friendId: string, posts: boolean) =>
    apiFetch<{ postsOffFor: string[] }>(`/api/notifications/prefs/friends/${encodeURIComponent(friendId)}`, {
      method: 'PUT',
      body: JSON.stringify({ posts }),
    }),
  updateNotifPrefs: (patch: Partial<NotificationPrefs>) =>
    apiFetch<{ prefs: NotificationPrefs }>('/api/notifications/prefs', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  // Deleting and editing what you shared
  deletePost: (id: string) =>
    apiFetch<{ ok: true }>(`/api/posts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /** `text` for a Talk, `caption` for everything else. */
  editPost: (id: string, words: { text: string } | { caption: string }) =>
    apiFetch<{ post: SentPost }>(`/api/posts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(words),
    }),
  deleteComment: (postId: string, commentId: string) =>
    apiFetch<{ ok: true; commentCount: number }>(
      `/api/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}`,
      { method: 'DELETE' }
    ),
  deletePromptAnswer: (responseId: string) =>
    apiFetch<{ ok: true; canAnswerAgain: boolean }>(`/api/prompt/responses/${encodeURIComponent(responseId)}`, {
      method: 'DELETE',
    }),
  deletePromptReply: (replyId: string) =>
    apiFetch<{ ok: true }>(`/api/prompt/replies/${encodeURIComponent(replyId)}`, { method: 'DELETE' }),

  // Friends and your own open invites
  removeFriend: (friendId: string) =>
    apiFetch<{ ok: true }>(`/api/circle/${encodeURIComponent(friendId)}`, { method: 'DELETE' }),
  getOpenInvites: () => apiFetch<{ invites: OpenInvite[] }>('/api/nfc/invites', { cache: 'no-store' }),
  cancelInvite: (code: string) =>
    apiFetch<{ ok: true }>(`/api/nfc/invites/${encodeURIComponent(code)}`, { method: 'DELETE' }),
  cancelAllInvites: () => apiFetch<{ ok: true; cancelled: number }>('/api/nfc/invites', { method: 'DELETE' }),

  // Your account
  /** An account with a recovery code gets a new one with it, which is shown this once. */
  changePassword: (currentPassword: string, newPassword: string, attemptId: string, signal: AbortSignal) =>
    signingOutOthers<{
      ok: true;
      signedOut: number;
      invitesCancelled: number;
      waitingCancelled: number;
      recoveryCode?: string;
    }>('/api/auth/password', { method: 'POST', signal }, { currentPassword, newPassword, attemptId }),
  getDevices: () => apiFetch<{ sessions: SignedInDevice[] }>('/api/auth/sessions', { cache: 'no-store' }),
  signOutDevice: (id: string) =>
    apiFetch<{ ok: true }>(`/api/auth/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  signOutOtherDevices: (attemptId?: string, signal?: AbortSignal) =>
    signingOutOthers<{ ok: true; signedOut: number; invitesCancelled: number; waitingCancelled: number }>(
      '/api/auth/sessions',
      { method: 'DELETE', ...(signal && { signal }) },
      attemptId !== undefined ? { attemptId } : {}
    ),
  newRecoveryCode: (password: string, attemptId?: string, signal?: AbortSignal) =>
    apiFetch<{ recoveryCode: string }>('/api/auth/recovery-code', {
      method: 'POST',
      body: JSON.stringify({ password, ...(attemptId !== undefined && { attemptId }) }),
      ...(signal && { signal }),
    }),
  recoveryCodeSaved: (recoveryCode: string) =>
    apiFetch<{ ok: true }>('/api/auth/recovery-code/saved', {
      method: 'POST',
      body: JSON.stringify({ recoveryCode }),
    }),
  deleteAccount: (password: string) =>
    apiFetch<{ ok: true }>('/api/account/delete', { method: 'POST', body: JSON.stringify({ password }) }),

  // Activity list + optional chronological group-chat timeline
  getActivity: (opts?: { timeline?: boolean }) =>
    apiFetch<{ unread: number; notifications: ActivityItem[]; timeline?: ActivityTimelineEntry[] }>(
      opts?.timeline ? '/api/notifications?timeline=1' : '/api/notifications',
      { cache: 'no-store' }
    ),
  markActivityRead: (what: { ids: string[] } | { postId: string } | { all: true }) =>
    apiFetch<{ unread: number }>('/api/notifications/read', { method: 'POST', body: JSON.stringify(what) }),

  // Live Bus & Graceful Updates (GC Hub pattern)
  pollLive: (since?: string) =>
    apiFetch<{
      bootId: string;
      version: string;
      seq: number;
      reset: boolean;
      /** Entries in the activity list nobody has looked at yet */
      unread: number;
      events: Array<{ seq: number; type: string; at: number; payload?: Record<string, unknown> }>;
    }>(`/api/live${since ? `?since=${encodeURIComponent(since)}` : ''}`, {
      cache: 'no-store',
      background: true,
    }),
  /** Says whether a new server still waits for its first account. */
  health: () => apiFetch<{ version: string; firstAccount?: boolean; writesCaptions?: boolean }>('/healthz', { cache: 'no-store' }),
  getAdminStatus: () =>
    apiFetch<{
      version: string;
      uptimeSec: number;
      cache: { cachedItems: number; cachedBytes: number; diskUsageBytes: number };
      prompt: { enabled: boolean; awakeHoursLabel: string; todayState: string };
    }>('/api/admin/status', { cache: 'no-store' }),
  getUpdateStatus: () => apiFetch<UpdateStatusInfo>('/api/updates/status', { cache: 'no-store' }),
  checkUpdates: () => apiFetch<UpdateStatusInfo>('/api/updates/check', { method: 'POST' }),
  applyUpdate: (opts?: { dryRun?: boolean; force?: boolean }) =>
    apiFetch<{ ok: boolean; message: string; snapshot: UpdateStatusInfo }>('/api/updates/apply', {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    }),
};
