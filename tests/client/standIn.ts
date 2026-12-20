import { FeedPost } from '../../src/types.ts';
import { isTooLong, TEXT_LIMITS } from '../../src/utils/textLimits.ts';
import { isFromEarlierDay, startOfToday, timeAgo } from '../../src/utils/timeLabels.ts';

/**
 * Stands in for the server in tests of the whole app. Tests say what there is (`server.posts` and so on);
 * what the app gets to see is written here field by field, the way the real one does it.
 * tests/server/stand_in.test.ts asks both the same things and fails on any difference, because a stand-in
 * that is kinder than the real server hides faults. A route that is added here needs a question there.
 */
export const person = (id: string, name: string) => ({
  id,
  handle: id,
  displayName: name,
  firstName: name.split(' ')[0],
  initials: (name.includes(' ') ? name.split(' ').map((word) => word[0]).join('') : name.slice(0, 2)).toUpperCase(),
  bio: '',
  avatarGradient: '#333',
  role: 'member',
  createdAt: 1,
});
type Person = ReturnType<typeof person> & { avatarUrl?: string };

/** What a test says about a post. Everything that can be worked out from the rest is worked out. */
export type PostSeed = Partial<Omit<FeedPost, 'replies' | 'commentsLoaded'>> & { id: string; authorId: string; type: string };
type Seed = Record<string, any>;

const HOUR = 3_600_000;

/** An hour old, or from yesterday with `isOlder`. The higher the number in the id, the newer. */
export const post = (id: string, over: Partial<PostSeed>): PostSeed => {
  const offset = (Number(id.slice(1)) || 0) * 1000;
  const todayStart = startOfToday();
  const createdAt = over.isOlder
    ? todayStart - 6 * HOUR + offset
    : Math.max(todayStart + 60_000, Date.now() - HOUR) + offset;
  return {
    id,
    authorId: 'kim',
    type: 'photo',
    createdAt,
    ...over,
  };
};
export const talk = (id: string, text: string, over: Partial<PostSeed> = {}): PostSeed =>
  post(id, { type: 'discussion', text, ...over });

export interface Answer {
  status: number;
  body: unknown;
}

const fresh = () => ({
  /** The first page of the feed */
  posts: [talk('p3', 'Newest thought'), talk('p2', 'Second thought'), talk('p1', 'First thought')] as PostSeed[],
  /** Older than all of those, so the feed only has them on its next page */
  elsewhere: [] as PostSeed[],
  comments: {} as Record<string, Seed[]>,
  /** The question, the answers of everybody, and how much time is left */
  prompt: null as Seed | null,
  me: person('sam', 'Sam') as Person,
  /** Everyone in your circle. Anybody else is a stranger. */
  circle: [person('kim', 'Kim')] as Person[],
  activity: [] as Seed[],
  unread: 0,
  prefs: { replies: true, mentions: true, videoReplies: true, nfcConnects: true, dailyPrompt: true, newPosts: true },
  invites: [] as Seed[],
  events: [] as { seq: number; type: string; at: number; payload?: Record<string, unknown> }[],
  /** Which save your profile picture came from, as the phone called it */
  saveId: undefined as string | undefined,
  /** Which kind of file each uploaded key is */
  uploads: {} as Record<string, string>,
  /** "METHOD /path?query" of every request, in order. */
  calls: [] as string[],
  /** The last body sent to each path. */
  sent: {} as Record<string, any>,
  signedIn: true,
  /** Of the person who is signed in here */
  password: 'Password123!',
  recoveryCode: 'BITS-AAAA-BBBB-CCCC-DDDD',
  /** A new one that nobody has said they saved. Until then both work. */
  unsavedCode: null as string | null,
  /** How many other phones are signed in to the same account */
  otherPhones: 0,
  /** Invites of others that a new account can be made with, and who they are from */
  invitesFrom: {} as Record<string, Person>,
  /** What was done for an attempt, by its id, in case its answer got lost */
  attempts: {} as Record<string, { secrets: string; password: string; until: number; answer: Answer }>,
  /** When the password changed without the app hearing of it. It has its old cookie until it sends that again. */
  unheardSince: null as number | null,
  /** No connection at all: fetch itself fails, as it does on a phone without internet. */
  offline: false,
  /**
   * A slow or broken line. `there` is the way to the server and `back` the way of its answer:
   * a promise that waits makes it slow, one that fails loses it.
   */
  onTheWay: null as null | ((call: string) => { there?: Promise<unknown>; back?: Promise<unknown> } | undefined),
  /** A page from the proxy in front of the server, not from the server itself. */
  restarting: false,
  /** What a path answers instead of the usual. */
  instead: {} as Record<string, Answer>,
  /** Every route fails this way: 500 for a fault, 429 for a busy server, which may say how long to wait. */
  failing: null as null | { status: number; waitSec?: number },
  /** The question arrives, and no answer ever comes. */
  silent: false,
  /** A wifi that answers everything with its own sign-in page. */
  captured: false,
  /** How long an answer is under way, in ms. */
  takes: 0,
  /** Photos, videos and recordings that the server has no more, or that are not for you. All others are there. */
  files: {} as Record<string, 'gone' | 'not yours'>,
});

export const server = fresh();
export const resetServer = () => void Object.assign(server, fresh());

export const happens = (type: string, payload: Record<string, unknown>) =>
  void server.events.push({ seq: server.events.length + 1, type, at: Date.now(), payload });

const refuse = (status: number, error: string, code?: string): Answer => ({ status, body: { error, ...(code && { code }) } });
const ok = (body: unknown, status = 200): Answer => ({ status, body });

const known = (id: string) => [server.me, ...server.circle].find((p) => p.id === id);
const isKnown = (item: Seed) => Boolean(known(item.authorId));
let made = 0;
const newId = (what: string) => `${what}${++made + 100}`;

const allPosts = (): PostSeed[] => {
  const todayStart = startOfToday();
  const oldestFirst = server.posts.reduce((min, p) => Math.min(min, p.createdAt!), Date.now());
  return [
    ...server.posts,
    ...server.elsewhere.map((p, i) => {
      const shifted = p.createdAt! - 2 * HOUR;
      const createdAt =
        p.isOlder || shifted >= todayStart
          ? shifted
          : Math.max(todayStart + 1, oldestFirst - (i + 1) * 1000);
      return { ...p, createdAt };
    }),
  ].sort((a, b) => b.createdAt! - a.createdAt!);
};
const findPost = (id = '') => allPosts().find((p) => p.id === id);

/** What the real server says about a post that is not there, or not for you. */
const noPost = (id: string): Answer | null => {
  const found = findPost(id);
  if (!found) return refuse(404, 'Post not found');
  return isKnown(found) ? null : refuse(403, 'You are not connected with this poster');
};
const notYours = (item: Seed | undefined, what: string): Answer | null => {
  if (!item || !isKnown(item)) return refuse(404, `${what} not found`);
  return item.authorId === server.me.id ? null : refuse(403, 'Only the person who shared this can do that');
};
/** The file itself is left out: pictures and videos are loaded by tests/client/fakeFiles.ts. */
const fileAnswer = (key: string): Answer => {
  const state = server.files[`/media/${key}`];
  if (state === 'gone') return refuse(404, 'Media not found');
  return state ? refuse(403, 'You are not connected with this media owner') : ok('a file');
};
const changePost = (id: string, to: (p: PostSeed) => PostSeed[]) => {
  const each = (list: PostSeed[]) => list.flatMap((p) => (p.id === id ? to(p) : [p]));
  server.posts = each(server.posts);
  server.elsewhere = each(server.elsewhere);
};

function originalOf({ replyingTo }: PostSeed) {
  if (!replyingTo) return undefined;
  const original = findPost(replyingTo.postId);
  const by = replyingTo.authorId ?? original?.authorId;
  const author = by && known(by);
  if (!author) return { originalInCircle: false, originalDeleted: by ? undefined : true };
  return {
    postId: replyingTo.postId,
    authorId: by,
    authorName: author === server.me ? 'Your' : author.firstName,
    snippet: original && (original.text ?? original.caption ?? 'Bit').slice(0, 62),
    originalInCircle: true,
    originalDeleted: original ? undefined : true,
  };
}

const postAnswer = (p: PostSeed) => ({
  id: p.id,
  authorId: p.authorId,
  type: p.type,
  timestamp: timeAgo(p.createdAt!),
  createdAt: p.createdAt,
  editedAt: p.editedAt,
  isOlder: isFromEarlierDay(p.createdAt!),
  text: p.text,
  caption: p.caption,
  mediaUrl: p.mediaUrl,
  proxyDataUrl: p.proxyDataUrl,
  videoUrl: p.videoUrl,
  durationSec: p.durationSec,
  voiceMemo: p.voiceMemo,
  videoEdit: p.videoEdit,
  replyingTo: originalOf(p),
  commentCount: (server.comments[p.id] ?? []).filter(isKnown).length + videoRepliesOf(p.id).length,
  isOwnPost: p.authorId === server.me.id,
});

/** What the real server calls a conversation whose first comment is gone, or by somebody you do not know. */
const nameOfThread = (topId: string) =>
  `thread_${[...topId].map((letter) => letter.charCodeAt(0).toString(16)).join('').padStart(12, '0').slice(-12)}`;

function answeredComment(id: string, { answeredBy }: Seed, all: Seed[]) {
  const found = all.find((c) => c.id === id);
  if (found && isKnown(found)) return { kind: 'visible', commentId: id, authorId: found.authorId };
  return { kind: !found && known(answeredBy) ? 'deleted' : 'hidden' };
}

/** Somebody deletes a comment of theirs. The answers to it stay, and still know whom they answered. */
export function deleteComment(postId: string, id: string) {
  const gone = server.comments[postId].find((c) => c.id === id)!;
  server.comments[postId] = server.comments[postId]
    .filter((c) => c !== gone)
    .map((c) => ((c.answers ?? c.replyToCommentId) === id ? { ...c, answeredBy: gone.authorId } : c));
  happens('post.comments', { postId, authorId: findPost(postId)!.authorId });
}

/** `answers` is the very comment that was answered, `replyToCommentId` the first one of that conversation. */
function commentAnswer(c: Seed, i: number, all: Seed[]) {
  const createdAt = c.createdAt ?? Date.now() - HOUR / 2 + i;
  const top = c.replyToCommentId;
  const canSee = (id: string) => all.some((other) => other.id === id && isKnown(other));
  const target = c.answers ?? top;
  const handles = [server.me, ...server.circle].map((p) => p.handle);
  const typed = [...String(c.text ?? '').matchAll(/(?<![a-z0-9_])@([a-z0-9_]{2,24})/gi)].map((m) => m[1].toLowerCase());
  return {
    id: c.id,
    authorId: c.authorId,
    type: c.type,
    text: c.text,
    mentions: [...new Set(typed)].filter((handle) => handles.includes(handle)),
    threadId: !top ? c.id : canSee(top) ? top : nameOfThread(top),
    replyTo: target && answeredComment(target, c, all),
    replyToCommentId: top && canSee(top) ? top : undefined,
    audioUrl: c.audioUrl,
    audioDurationSec: c.audioDurationSec,
    audioBars: c.audioBars,
    gif: c.gif,
    createdAt,
    timestamp: timeAgo(createdAt),
  };
}
const commentsOf = (postId: string) => (server.comments[postId] ?? []).map(commentAnswer).filter(isKnown);
const videoRepliesOf = (postId: string) => {
  const handles = [server.me, ...server.circle].map((p) => p.handle);
  return allPosts()
    .filter((p) => p.type === 'video-reply' && p.replyingTo?.postId === postId && isKnown(p))
    .sort((a, b) => a.createdAt! - b.createdAt!)
    .map((p) => {
      const typed = [...String(p.caption ?? '').matchAll(/(?<![a-z0-9_])@([a-z0-9_]{2,24})/gi)].map((m) =>
        m[1].toLowerCase()
      );
      return {
        id: p.id,
        authorId: p.authorId,
        mediaUrl: p.mediaUrl,
        proxyDataUrl: p.proxyDataUrl,
        videoUrl: p.videoUrl,
        durationSec: p.durationSec,
        caption: p.caption,
        mentions: [...new Set(typed)].filter((handle) => handles.includes(handle)),
        createdAt: p.createdAt!,
        timestamp: timeAgo(p.createdAt!),
      };
    });
};

const promptReply = (r: Seed) => {
  const createdAt = r.createdAt ?? Date.now() - 60_000;
  return {
    id: r.id,
    authorId: r.authorId,
    mediaType: r.mediaType,
    mediaUrl: r.mediaUrl,
    videoUrl: r.videoUrl,
    timestamp: timeAgo(createdAt),
    createdAt,
  };
};
const promptAnswer = (r: Seed) => ({
  ...promptReply(r),
  durationSec: r.durationSec,
  isOwnPost: r.authorId === server.me.id,
  visualReplies: (r.visualReplies ?? []).filter(isKnown).map(promptReply),
});
const promptAnswers = (): Seed[] => (server.prompt?.responses ?? []).filter(isKnown);
const isLocked = () =>
  server.prompt !== null &&
  server.prompt.secondsRemaining > 0 &&
  !promptAnswers().some((r) => r.authorId === server.me.id);
const changeAnswers = (to: (r: Seed) => Seed[]) => {
  server.prompt = { ...server.prompt, responses: server.prompt!.responses.flatMap(to) };
};

const activityAnswer = (n: Seed) => ({
  id: n.id,
  kind: n.kind,
  actorId: n.actorId ?? null,
  targetPostId: n.targetPostId ?? n.url?.match(/^\/post\/([^?]+)/)?.[1] ?? null,
  targetCommentId: n.targetCommentId ?? null,
  targetResponseId: n.targetResponseId ?? null,
  targetReplyId: n.targetReplyId ?? null,
  title: 'bits',
  body: n.body,
  url: n.url,
  readAt: n.readAt ?? null,
  createdAt: n.createdAt,
});

const markRead = (which: (n: Seed) => boolean) => {
  server.activity = server.activity.map((n) => (!n.readAt && which(n) ? { ...n, readAt: Date.now() } : n));
  server.unread = server.activity.filter((n) => !n.readAt).length;
};

const inviteAnswer = ({ code, label, expiresAt }: Seed) => ({
  code,
  label,
  url: `https://bits.example/connect/${code}`,
  path: `/connect/${code}`,
  expiresAt,
});

/** The file behind a key somebody uploaded. Tests that fake the upload itself name their keys after the kind. */
function fileOf(key: unknown, kind: 'photo' | 'video' | 'audio'): { url?: string; refused?: Answer } {
  if (typeof key !== 'string' || !key) return {};
  const is = server.uploads[key] ?? key.match(/^key-(\w+)$/)?.[1];
  if (!is) return { refused: refuse(400, 'Media object not found or not owned by caller') };
  if (is !== kind) return { refused: refuse(400, `Media object kind (${is}) does not match expected ${kind}`) };
  return { url: `/media/${key}` };
}
const wholeSeconds = (raw: unknown) =>
  typeof raw === 'number' ? Math.max(1, Math.min(30, Math.round(raw))) : undefined;
const words = (raw: unknown) => (typeof raw === 'string' ? raw.trim() : undefined);

function tooLong(name: string, text: string | undefined, max: number): Answer | undefined {
  if (!text || !isTooLong(text, max)) return undefined;
  const over = text.length - max;
  return refuse(400, `${name} is ${over} ${over === 1 ? 'character' : 'characters'} too long. The most is ${max}.`);
}

/** The same send again, also in a changed version ("<id>-v2"), because the phone never heard that the first one arrived. */
const firstOf = (clientId: unknown) => String(clientId).replace(/-v\d+$/, '');
const sentBefore = <T extends Seed>(list: T[], clientId: unknown) =>
  clientId
    ? list.find((item) => item.clientId && firstOf(item.clientId) === firstOf(clientId) && item.authorId === server.me.id)
    : undefined;

const pictureAnswer = () => ({ user: { ...server.me, notifPrefs: server.prefs }, saveId: server.saveId });

const oneMoment = () => refuse(409, 'One moment. Please try again.', 'answer-outstanding');
const wrongPassword = () => refuse(403, 'That password is not right', 'WRONG_PASSWORD');
const RETRY_MS = 15 * 60_000;
const plainHandle = (raw: unknown) => String(raw ?? '').trim().toLowerCase().replace(/^@+/, '');
const isPassword = (raw: unknown) => typeof raw === 'string' && raw.length >= 8 && raw.length <= 128;

function makeCode() {
  const letters = String(++made).replace(/\d/g, (digit) => 'ABCDEFGHJK'[Number(digit)]).padStart(4, 'Z');
  return `BITS-${letters}-BBBB-CCCC-DDDD`;
}

/** From now on only this recovery code works. */
function useCode(recoveryCode: string) {
  Object.assign(server, { recoveryCode, unsavedCode: null });
  return recoveryCode;
}
const isCode = (raw: unknown) => raw === server.recoveryCode || (raw !== null && raw === server.unsavedCode);

/**
 * Does something once for each attempt. The same again gets the same answer, but always with a new recovery code.
 * `isLate`: it was done before, and the password has changed since.
 */
function oncePerAttempt(route: string, attemptId: unknown, said: unknown[], work: (isLate: boolean) => Answer): Answer {
  const secrets = JSON.stringify(said);
  const key = typeof attemptId === 'string' && /^[\w-]{16,64}$/.test(attemptId) ? `${route} ${attemptId}` : '';
  const before = key ? server.attempts[key] : undefined;
  const isSame = before?.secrets === secrets && before.until >= Date.now();
  const isRepeat = isSame && before?.password === server.password;
  const answer = isRepeat ? before!.answer : work(isSame);
  if (answer.status >= 400) return answer;
  if (key && !isRepeat) server.attempts[key] = { secrets, password: server.password, until: Date.now() + RETRY_MS, answer };
  server.signedIn = true;
  server.unheardSince = null;
  return { ...answer, body: { ...(answer.body as object), recoveryCode: useCode(makeCode()) } };
}

/** Ends whatever others may have got hold of. */
function lockOthersOut() {
  const ended = {
    signedOut: server.otherPhones,
    invitesCancelled: server.invites.length,
    waitingCancelled: server.invites.reduce((sum, i) => sum + (i.waiting ?? 0), 0),
  };
  Object.assign(server, { otherPhones: 0, invites: [] });
  return ended;
}

function setPassword(password: string) {
  server.password = password;
  return lockOthersOut();
}

interface Asked {
  id: string;
  other: string;
  query: URLSearchParams;
  body: Record<string, any>;
  headers: Headers;
}

export const routes: Record<string, (asked: Asked) => Answer> = {
  'GET /healthz': () =>
    ok({ status: 'ok', version: '1', bootId: 'b', startedAt: 1, refreshedAt: 1, firstAccount: false, writesCaptions: false, uptimeSec: 1 }),
  'GET /media/:id': ({ id }) => fileAnswer(id),
  'GET /api/auth/me': () => ok({ user: { ...server.me, notifPrefs: server.prefs } }),
  'POST /api/auth/login': () => {
    Object.assign(server, { signedIn: true, unheardSince: null });
    return ok({ user: { ...server.me, notifPrefs: server.prefs }, connectedWith: null });
  },
  'POST /api/auth/logout': () => {
    server.signedIn = false;
    return ok({ ok: true });
  },
  'POST /api/auth/register': ({ body: { displayName, password, inviteCode, attemptId, ...body } }) => {
    const handle = plainHandle(body.handle);
    if (!/^[a-z0-9_]{2,24}$/.test(handle)) return refuse(400, 'Handle must be 2 to 24 letters, numbers, or underscores');
    if (!words(displayName)) return refuse(400, 'Display name is required');
    if (!isPassword(password)) return refuse(400, 'Password must be between 8 and 128 characters');
    return oncePerAttempt('register', attemptId, [handle, password], () => {
      const friend = server.invitesFrom[inviteCode];
      if (!friend) {
        return refuse(
          403,
          inviteCode
            ? "Check the link, or ask your friend for a new invite."
            : 'bits is invite-only. Ask a friend who is already here for an invite.'
        );
      }
      if ([server.me, friend, ...server.circle].some((p) => p.handle === handle)) {
        return refuse(409, 'That handle is already taken');
      }
      const { prefs } = fresh();
      const me = person(handle, words(displayName)!);
      Object.assign(server, { me, prefs, password, circle: [friend], invites: [], activity: [], unread: 0, otherPhones: 0, attempts: {} });
      const { id, handle: name, displayName: shown } = friend;
      return ok(
        {
          user: { ...me, notifPrefs: prefs },
          connectedWith: { id, handle: name, displayName: shown },
          retroactiveConnections: [],
        },
        201
      );
    });
  },
  'POST /api/auth/recover': ({ body: { recoveryCode, newPassword, attemptId, ...body } }) => {
    const handle = plainHandle(body.handle);
    if (!isPassword(newPassword)) return refuse(400, 'New password must be 8 to 128 characters');
    return oncePerAttempt('recover', attemptId, [handle, recoveryCode, newPassword], () =>
      handle === server.me.handle && isCode(recoveryCode)
        ? ok({ user: { ...server.me, notifPrefs: server.prefs }, ...setPassword(newPassword) })
        : refuse(401, 'Invalid handle or recovery code')
    );
  },
  'POST /api/auth/password': ({ body: { currentPassword, newPassword, attemptId } }) => {
    if (!isPassword(newPassword)) return refuse(400, 'The new password needs 8 to 128 characters');
    return oncePerAttempt('password', attemptId, [currentPassword, newPassword], (isLate) => {
      if (server.unheardSince !== null && !server.attempts[`password ${attemptId}`]) return oneMoment();
      if (isLate || server.unheardSince !== null || currentPassword !== server.password) return wrongPassword();
      return ok({ ok: true, ...setPassword(newPassword) });
    });
  },
  'POST /api/auth/recovery-code': ({ body: { password } }) => {
    if (password !== server.password) return wrongPassword();
    server.unsavedCode = makeCode();
    return ok({ recoveryCode: server.unsavedCode });
  },
  'POST /api/auth/recovery-code/saved': ({ body: { recoveryCode } }) => {
    if (!isCode(recoveryCode)) return refuse(409, 'This code does not work any more. Make a new one.', 'CODE_ENDED');
    if (recoveryCode !== server.recoveryCode) useCode(recoveryCode);
    return ok({ ok: true });
  },
  'DELETE /api/auth/sessions': () => ok({ ok: true, ...lockOthersOut() }),
  'PATCH /api/profile': ({ body }) => {
    const name = words(body.displayName);
    if (name === '') return refuse(400, 'Your name cannot be empty');
    const { bio, currentVibe }: Seed = { ...server.me, ...body };
    const refused =
      tooLong('Your name', name, TEXT_LIMITS.name) ??
      tooLong('Your text about you', words(bio), TEXT_LIMITS.bio) ??
      tooLong('Your vibe', words(currentVibe), TEXT_LIMITS.vibe);
    if (refused) return refused;
    server.me = {
      ...person(server.me.id, name ?? server.me.displayName),
      avatarUrl: server.me.avatarUrl,
      bio: words(bio) ?? '',
      ...(words(currentVibe) && { currentVibe: words(currentVibe) }),
    };
    happens('profile.updated', { userId: server.me.id });
    return ok({ user: { ...server.me, notifPrefs: server.prefs } });
  },
  'GET /api/profile/avatar': () => ok(pictureAnswer()),
  'PUT /api/profile/avatar': ({ body, headers }) => {
    if (!(body instanceof Uint8Array || body instanceof Blob)) {
      return refuse(400, "This file isn't a picture bits can use. Try another one.");
    }
    server.me = { ...server.me, avatarUrl: `/media/${newId('face')}.jpg` };
    server.saveId = headers.get('X-Bits-Save-Id') ?? undefined;
    happens('profile.updated', { userId: server.me.id });
    return ok(pictureAnswer());
  },
  'DELETE /api/profile/avatar': () => {
    const had = server.me.avatarUrl;
    server.me = { ...server.me, avatarUrl: undefined };
    server.saveId = undefined;
    if (had) happens('profile.updated', { userId: server.me.id });
    return ok(pictureAnswer());
  },
  'POST /api/account/delete': () => {
    server.signedIn = false;
    return ok({ ok: true });
  },

  'GET /api/circle': () =>
    ok({
      friends: server.circle.map((f) => ({
        ...f,
        metContext: 'Invite link',
        metViaNfcDate: 'May 1',
        mutualFriendIds: [],
      })),
    }),
  'DELETE /api/circle/:id': ({ id }) => {
    if (!server.circle.some((f) => f.id === id)) return refuse(404, 'This person is not in your circle');
    server.circle = server.circle.filter((f) => f.id !== id);
    happens('circle.disconnected', { userA: server.me.id, userB: id });
    return ok({ ok: true });
  },
  'GET /api/nfc/invites': () =>
    ok({
      invites: server.invites.map((i) => ({
        ...inviteAnswer(i),
        uses: 0,
        maxUses: 25,
        waiting: i.waiting ?? 0,
        createdAt: i.createdAt,
      })),
    }),
  'POST /api/nfc/invites': ({ body }) => {
    if (body.reuse === true && server.invites.length > 0) return ok({ invite: inviteAnswer(server.invites[0]) });
    const invite = {
      code: newId('code'),
      label: words(body.label)?.slice(0, 60) ?? 'Invite link',
      createdAt: Date.now(),
      expiresAt: Date.now() + 14 * 24 * HOUR,
    };
    server.invites = [invite, ...server.invites];
    return ok({ invite: inviteAnswer(invite) }, 201);
  },

  'GET /api/feed': ({ query }) => {
    const author = query.get('author');
    if (author && !known(author)) return refuse(403, 'You are not connected with this person');
    const limit = Math.max(1, Math.min(30, Number.parseInt(query.get('limit') ?? '12', 10) || 12));
    const cursor = Number(query.get('cursor')) || null;
    const all = allPosts().filter((p) => (author ? p.authorId === author : isKnown(p)));
    const left = all.filter((p) => cursor === null || p.createdAt! < cursor);
    // The one thing made up here: the first page of the feed ends where a test wants it to, not at the limit
    const onFirstPage = left.filter((p) => !server.elsewhere.some((e) => e.id === p.id)).length;
    const page = left.slice(0, author || cursor !== null || onFirstPage === 0 ? limit : Math.min(limit, onFirstPage));
    const hasMore = left.length > page.length;
    const talks = all.filter((p) => p.type === 'discussion').length;
    return ok({
      posts: page.map(postAnswer),
      nextCursor: hasMore ? page.at(-1)!.createdAt : null,
      hasMore,
      ...(author && { counts: { bits: all.length - talks, talk: talks } }),
    });
  },
  'GET /api/posts/:id': ({ id }) => noPost(id) ?? ok({ post: postAnswer(findPost(id)!) }),
  'GET /api/posts/sent/:id': ({ id }) => {
    const before = sentBefore(server.posts, id);
    return ok(before ? { post: postAnswer(before), sentAs: before.clientId } : { post: null });
  },
  'POST /api/posts': ({ body }) => {
    const { type } = body;
    if (!['photo', 'video', 'discussion', 'video-reply'].includes(type)) return refuse(400, 'Invalid post type');
    const before = sentBefore(server.posts, body.clientId);
    if (before) return ok({ post: postAnswer(before), sentAs: before.clientId });

    const picture = fileOf(body.mediaKey, 'photo');
    const video = fileOf(body.videoKey, 'video');
    const refused = picture.refused ?? video.refused;
    if (refused) return refused;
    if (type === 'photo' && !picture.url) return refuse(400, 'Photo post requires verified media');
    if (type.startsWith('video') && !picture.url && !video.url) return refuse(400, 'Video post requires verified media');

    let voiceMemo;
    if (body.voiceMemo) {
      const { durationSec, audioKey, bars = [30, 50, 75, 45, 80, 60] } = body.voiceMemo;
      if (!(durationSec >= 1 && durationSec <= 60)) return refuse(400, 'Talk voice memos must be between 1 and 60 seconds');
      const audio = fileOf(audioKey, 'audio');
      if (!audio.url) return audio.refused ?? refuse(400, 'Voice memo has no recording');
      voiceMemo = { audioUrl: audio.url, durationSec: Math.round(durationSec), bars };
    }
    const text = words(body.text);
    const caption = words(body.caption);
    const { brightness, contrast, overlayText, overlayTextY, secondLayerUrl } = body.videoEdit ?? {};
    const long =
      tooLong('Your Talk', text, TEXT_LIMITS.talk) ??
      tooLong('The caption', caption, TEXT_LIMITS.caption) ??
      tooLong('The text on your video', words(overlayText), 120);
    if (long) return long;
    if (type === 'discussion' && !text && !voiceMemo) return refuse(400, 'Talk requires text, a voice memo, or both');

    const original = type === 'video-reply' ? findPost(body.replyingToPostId) : undefined;
    if (type === 'video-reply' && body.replyingToPostId && !(original && isKnown(original))) {
      return refuse(403, 'Cannot video-reply to a post outside your circle');
    }
    const created = {
      id: newId('p'),
      authorId: server.me.id,
      type,
      createdAt: Date.now(),
      text,
      caption,
      mediaUrl: picture.url,
      proxyDataUrl: String(body.proxyDataUrl).startsWith('data:image/') ? body.proxyDataUrl : undefined,
      videoUrl: video.url,
      durationSec: wholeSeconds(body.durationSec),
      voiceMemo,
      videoEdit: body.videoEdit && {
        brightness,
        contrast,
        overlayText: words(overlayText) || undefined,
        overlayTextY,
        secondLayerUrl,
      },
      replyingTo: original && { postId: original.id, authorId: original.authorId },
      clientId: body.clientId,
    };
    server.posts = [created, ...server.posts];
    happens('feed.new_post', { postId: created.id, authorId: server.me.id });
    if (original) happens('post.comments', { postId: original.id, authorId: original.authorId });
    return ok({ post: postAnswer(created) }, 201);
  },
  'PATCH /api/posts/:id': ({ id, body }) => {
    const found = findPost(id);
    const refused = notYours(found, 'Post');
    if (refused) return refused;
    const isTalk = found!.type === 'discussion';
    const field = isTalk ? 'text' : 'caption';
    const next = words(body[field]);
    if (next === undefined) return refuse(400, isTalk ? 'Send the new text' : 'Send the new caption');
    const long = isTalk ? tooLong('Your Talk', next, TEXT_LIMITS.talk) : tooLong('The caption', next, TEXT_LIMITS.caption);
    if (long) return long;
    if (isTalk && !next && !found!.voiceMemo) return refuse(400, 'A Talk cannot be empty. You can delete it instead.');
    if (next !== (found![field] ?? '')) {
      changePost(id, (p) => [{ ...p, [field]: next || undefined, editedAt: Date.now() }]);
      happens('post.updated', { postId: id, authorId: server.me.id });
      if (found!.type === 'video-reply' && found!.replyingTo?.postId && found!.replyingTo.authorId) {
        happens('post.comments', { postId: found!.replyingTo.postId, authorId: found!.replyingTo.authorId });
      }
    }
    return ok({ post: postAnswer(findPost(id)!) });
  },
  'DELETE /api/posts/:id': ({ id }) => {
    const found = findPost(id);
    const refused = notYours(found, 'Post');
    if (refused) return refused;
    changePost(id, () => []);
    happens('post.deleted', { postId: id, authorId: server.me.id });
    if (found!.type === 'video-reply' && found!.replyingTo?.postId && found!.replyingTo.authorId) {
      happens('post.comments', { postId: found!.replyingTo.postId, authorId: found!.replyingTo.authorId });
    }
    return ok({ ok: true });
  },

  'GET /api/posts/:id/comments': ({ id }) =>
    noPost(id) ?? ok({ comments: commentsOf(id), videoReplies: videoRepliesOf(id) }),
  'POST /api/posts/:id/comments': ({ id, body }) => {
    const refused = noPost(id);
    if (refused) return refused;
    if (!['text', 'audio', 'gif'].includes(body.type)) return refuse(400, 'Invalid comment type');
    const list = server.comments[id] ?? [];
    const asAnswer = (commentId: string) => ({ comment: commentsOf(id).find((c) => c.id === commentId) });
    const before = sentBefore(list, body.clientId);
    if (before) return ok(asAnswer(before.id));

    const isVoice = body.type === 'audio';
    const text = body.type === 'text' ? words(body.text) : undefined;
    if (body.type === 'text' && !text) return refuse(400, 'Comment text cannot be empty');
    const long = tooLong('Your comment', text, TEXT_LIMITS.comment);
    if (long) return long;
    if (isVoice && !(body.audioDurationSec >= 1 && body.audioDurationSec <= 60)) {
      return refuse(400, 'Audio comment must be 1 to 60 seconds');
    }
    const audio = isVoice ? fileOf(body.audioKey, 'audio') : {};
    if (isVoice && !audio.url) return audio.refused ?? refuse(400, 'Voice comment has no recording');

    const target = list.filter(isKnown).find((c) => c.id === body.replyToCommentId);
    const created = {
      id: newId('new'),
      authorId: server.me.id,
      type: body.type,
      text,
      replyToCommentId: target && (target.replyToCommentId ?? target.id),
      answers: target?.id,
      audioUrl: audio.url,
      audioDurationSec: isVoice ? Math.round(body.audioDurationSec) : undefined,
      audioBars: isVoice ? (body.audioBars ?? [30, 60, 80, 50, 70, 40]) : undefined,
      gif: body.type === 'gif' ? body.gif : undefined,
      createdAt: Date.now(),
      clientId: body.clientId,
    };
    server.comments[id] = [...list, created];
    happens('post.comments', { postId: id, authorId: findPost(id)!.authorId });
    return ok(asAnswer(created.id), 201);
  },
  'DELETE /api/posts/:id/comments/:other': ({ id, other }) => {
    const refused = notYours(server.comments[id]?.find((c) => c.id === other), 'Comment');
    if (refused) return refused;
    deleteComment(id, other);
    return ok({ ok: true, commentCount: commentsOf(id).length + videoRepliesOf(id).length });
  },

  'GET /api/prompt/today': () => {
    const scheduler = { enabled: true, startHour: 9, endHour: 21, awakeHoursLabel: '9 AM – 9 PM', todayState: 'triggered' };
    if (!server.prompt) return ok({ prompt: null, scheduler });
    const { id, question, windowMinutes, secondsRemaining, answeredBy = [] } = server.prompt;
    const nameOf = (userId: string) => known(userId)?.displayName ?? '';
    return ok({
      prompt: {
        id,
        question,
        windowMinutes,
        secondsRemaining,
        locked: isLocked(),
        answeredBy: [...new Set<string>([...promptAnswers().map((r) => r.authorId), ...answeredBy])].sort((a, b) =>
          nameOf(a).localeCompare(nameOf(b))
        ),
        responses: isLocked() ? [] : promptAnswers().map(promptAnswer),
      },
      scheduler,
    });
  },
  'POST /api/prompt/:id/responses': ({ id, body }) => {
    const { prompt } = server;
    if (!prompt || prompt.id !== id) return refuse(404, 'Daily prompt not found');
    if (prompt.secondsRemaining <= 0) return refuse(410, 'The 10 minutes are up, so answers are closed');
    if (!['photo', 'video'].includes(body.mediaType)) return refuse(400, 'Daily prompt accepts live photo or video only');
    const picture = fileOf(body.mediaKey, 'photo');
    const video = fileOf(body.videoKey, 'video');
    const mine = promptAnswers().find((r) => r.authorId === server.me.id);
    if (mine) {
      const isSame = body.mediaType === 'video' ? video.url === mine.videoUrl : picture.url === mine.mediaUrl;
      return isSame ? ok({ response: promptAnswer(mine) }) : refuse(409, 'You already answered today’s prompt');
    }
    const refused = picture.refused ?? video.refused;
    if (refused) return refused;
    if (!picture.url && !video.url) return refuse(400, 'Verified camera photo or video is required');
    const created = {
      id: newId('a'),
      authorId: server.me.id,
      mediaType: body.mediaType,
      mediaUrl: picture.url ?? video.url,
      videoUrl: video.url,
      durationSec: body.mediaType === 'video' ? wholeSeconds(body.durationSec) : undefined,
      createdAt: Date.now(),
      visualReplies: [],
    };
    server.prompt = { ...prompt, responses: [created, ...(prompt.responses ?? [])] };
    markRead((n) => n.kind === 'daily_prompt');
    happens('prompt.answers', { promptId: id, authorId: server.me.id });
    return ok({ response: promptAnswer(created) }, 201);
  },
  'DELETE /api/prompt/responses/:id': ({ id }) => {
    const refused = notYours(promptAnswers().find((r) => r.id === id), 'Prompt answer');
    if (refused) return refused;
    changeAnswers((r) => (r.id === id ? [] : [r]));
    happens('prompt.answers', { promptId: server.prompt!.id, authorId: server.me.id });
    return ok({ ok: true, canAnswerAgain: server.prompt!.secondsRemaining > 0 });
  },
  'POST /api/prompt/responses/:id/replies': ({ id, body }) => {
    const answer = promptAnswers().find((r) => r.id === id);
    if (!answer) return refuse(404, "This answer isn't available any more.");
    if (isLocked()) return refuse(403, "Answer today's prompt first, then you can reply");
    if (!['photo', 'video'].includes(body.mediaType)) return refuse(400, 'Prompt replies must be a photo or video');
    const before = sentBefore(answer.visualReplies ?? [], body.clientId);
    if (before) return ok({ reply: promptReply(before), sentAs: before.clientId });
    const picture = fileOf(body.mediaKey, 'photo');
    const video = fileOf(body.videoKey, 'video');
    const refused = picture.refused ?? video.refused;
    if (refused) return refused;
    if (!picture.url && !video.url) return refuse(400, 'Verified camera photo or video is required');
    const created = {
      id: newId('v'),
      authorId: server.me.id,
      mediaType: body.mediaType,
      mediaUrl: picture.url ?? video.url,
      videoUrl: video.url,
      createdAt: Date.now(),
      clientId: body.clientId,
    };
    changeAnswers((r) => [r.id === id ? { ...r, visualReplies: [...(r.visualReplies ?? []), created] } : r]);
    happens('prompt.answers', { promptId: server.prompt!.id, authorId: answer.authorId });
    return ok({ reply: promptReply(created) }, 201);
  },
  'DELETE /api/prompt/replies/:id': ({ id }) => {
    const isIt = (v: Seed) => v.id === id;
    const answer = promptAnswers().find((r) => r.visualReplies?.some(isIt));
    const refused = notYours(answer?.visualReplies.find(isIt), 'Prompt reply');
    if (refused) return refused;
    changeAnswers((r) => [{ ...r, visualReplies: (r.visualReplies ?? []).filter((v: Seed) => !isIt(v)) }]);
    happens('prompt.answers', { promptId: server.prompt!.id, authorId: answer!.authorId });
    return ok({ ok: true });
  },

  'POST /api/media/upload': ({ body }) => {
    if (!['photo', 'video', 'audio'].includes(body.kind)) return refuse(400, 'Invalid media kind');
    if (!body.dataBase64) return refuse(400, 'Missing media data');
    const mediaKey = newId('file');
    server.uploads[mediaKey] = body.kind;
    const sizeBytes = atob(body.dataBase64).length;
    const { proxyDataUrl } = body;
    return ok({ mediaKey, mediaUrl: `/media/${mediaKey}`, proxyDataUrl, sizeBytes, authSource: 'bits-camera' }, 201);
  },

  'GET /api/notifications': () => ok({ unread: server.unread, notifications: server.activity.map(activityAnswer) }),
  'POST /api/notifications/read': ({ body: { ids, postId, all } }) => {
    if (all !== true && typeof postId !== 'string' && !Array.isArray(ids)) {
      return refuse(400, 'Say which notifications were read');
    }
    markRead((n) => all === true || ids?.includes(n.id) || activityAnswer(n).targetPostId === postId);
    return ok({ unread: server.unread });
  },
  'GET /api/notifications/prefs': () => ok({ prefs: server.prefs, postsOffFor: [] }),
  'PATCH /api/notifications/prefs': ({ body }) => {
    server.prefs = { ...server.prefs, ...body };
    return ok({ prefs: server.prefs });
  },
  'GET /api/push/devices': ({ query }) => {
    const nothing = { id: null, label: null, lastOkAt: null, lastError: null, lastErrorAt: null, testOkAt: null };
    const here = /^[a-f0-9]{16}$/.test(query.get('here') ?? '') ? { on: false, mine: false, ...nothing } : null;
    return ok({ devices: [], here });
  },
  'POST /api/push/unsubscribe': () => ok({ removed: false }),

  'GET /api/live': ({ query }) => {
    const [boot, since] = query.get('since')?.split(':') ?? [];
    const reset = boot !== undefined && boot !== 'b';
    return ok({
      unread: server.unread,
      bootId: 'b',
      version: '1',
      seq: server.events.length,
      reset,
      events: boot === undefined || reset ? [] : server.events.filter((e) => e.seq > Number(since)),
    });
  },
};

/** Which route a request belongs to, with the parts of its address. */
function find(method: string, path: string) {
  for (const route of Object.keys(routes)) {
    const [wanted, pattern] = route.split(' ');
    const match = wanted === method && path.match(new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`));
    if (match) return { route, id: '', other: '', ...match.groups };
  }
  return null;
}

/** Every route that was asked for, so the comparison with the real server can tell what it left out. */
export const asked = new Set<string>();

const BRING_A_SIGN_IN = ['/api/auth/login', '/api/auth/register', '/api/auth/recover'];
const OPEN_TO_ALL = ['/healthz', '/api/auth/logout', ...BRING_A_SIGN_IN];
const CHANGE_PASSWORD = '/api/auth/password';

/** With the cookie from before a password change the app can send that again, see who is signed in, and sign out. */
const isOpenToOldCookie = (path: string, body: Record<string, any>) =>
  [...OPEN_TO_ALL, '/api/auth/me', CHANGE_PASSWORD].includes(path) || (path === '/api/push/unsubscribe' && Boolean(body.endpoint));

/** The server does what was asked, but neither its answer nor the cookie in it gets to the app. */
export function loseAnswer(method: string, url: string, body?: Record<string, any>, headers?: Headers): Answer {
  const { signedIn, unheardSince } = server;
  const answer = ask(method, url, body, headers);
  if (BRING_A_SIGN_IN.includes(url)) server.signedIn = signedIn;
  if (url === CHANGE_PASSWORD && answer.status === 200) server.unheardSince = unheardSince ?? Date.now();
  return answer;
}

export function ask(method: string, url: string, body: Record<string, any> = {}, headers = new Headers()): Answer {
  const { pathname, searchParams } = new URL(url, 'http://stand.in');
  if (server.unheardSince !== null && Date.now() - server.unheardSince > RETRY_MS) server.signedIn = false;
  if (!server.signedIn) server.unheardSince = null;
  if (!server.signedIn && !OPEN_TO_ALL.includes(pathname)) return refuse(401, 'Authentication required');
  if (server.unheardSince !== null && !isOpenToOldCookie(pathname, body)) return oneMoment();
  const found = find(method, pathname);
  if (!found) return { status: 404, body: undefined };
  asked.add(found.route);
  const [id, other] = [found.id, found.other].map(decodeURIComponent);
  return routes[found.route]({ id, other, query: searchParams, body, headers });
}
