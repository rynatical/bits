import { act } from '@testing-library/react';
import { vi } from 'vitest';
import { FeedPost } from '../../src/types.ts';

/** A small stand-in for the server: the app talks to it through fetch, as it does for real. */
export const person = (id: string, name: string) => ({
  id,
  handle: id,
  displayName: name,
  firstName: name,
  initials: name.slice(0, 2).toUpperCase(),
  bio: '',
  avatarGradient: '#333',
  role: 'member',
});

export const talk = (id: string, text: string, over: Partial<FeedPost> = {}): FeedPost => ({
  id,
  authorId: 'kim',
  type: 'discussion',
  text,
  timestamp: 'now',
  createdAt: Number(id.slice(1)),
  commentCount: 0,
  replies: [],
  ...over,
});

interface Answer {
  status: number;
  body: unknown;
}

export const server = {
  posts: [] as FeedPost[],
  /** Posts that are not in the feed's first page, only in a profile or behind a video reply. */
  elsewhere: [] as FeedPost[],
  comments: {} as Record<string, unknown[]>,
  prompt: null as unknown,
  /** Everyone in your circle. */
  circle: [] as ReturnType<typeof person>[],
  activity: [] as Record<string, unknown>[],
  unread: 0,
  events: [] as { seq: number; type: string; at: number; payload?: Record<string, unknown> }[],
  /** "METHOD /path?query" of every request, in order. */
  calls: [] as string[],
  /** The last body sent to each path. */
  sent: {} as Record<string, unknown>,
  signedIn: true,
  /** No connection at all: fetch itself fails, as it does on a phone without internet. */
  offline: false,
  /** A page from the proxy in front of the server, not from the server itself. */
  restarting: false,
  /** What a path answers instead of the usual. */
  instead: {} as Record<string, Answer>,
};

export const happens = (type: string, payload: Record<string, unknown>) =>
  server.events.push({ seq: server.events.length + 1, type, at: 0, payload });

function answer(url: string, method: string, sent?: string): unknown {
  const { posts, comments, events } = server;
  const path = url.split('?')[0];
  const postId = path.match(/^\/api\/posts\/([^/]+)/)?.[1];
  const author = new URL(url, 'http://x').searchParams.get('author');
  const everything = [...posts, ...server.elsewhere];
  if (path === '/api/auth/me') return { user: person('sam', 'Sam') };
  if (path === '/healthz') return { version: '1', firstAccount: false };
  if (path === '/api/auth/login') return { user: person('sam', 'Sam') };
  if (path === '/api/notifications') return { unread: server.unread, notifications: server.activity };
  if (path === '/api/notifications/read') return { unread: (server.unread = 0) };
  if (path === '/api/auth/logout') return { ok: true };
  if (path === '/api/push/unsubscribe') return { removed: true };
  if (path === '/api/posts' && sent) {
    const post = talk(`p${server.calls.length + 50}`, '', { authorId: 'sam', isOwnPost: true, ...JSON.parse(sent) });
    server.posts = [post, ...posts];
    return { post };
  }
  if (path.startsWith('/api/prompt/') && sent) {
    const item = { authorId: 'sam', timestamp: 'now', mediaUrl: '/media/k.jpg', visualReplies: [], ...JSON.parse(sent) };
    return path.endsWith('/replies') ? { reply: { ...item, id: 'v9' } } : { response: { ...item, id: 'a9' } };
  }
  if (path.startsWith('/api/circle/') && method === 'DELETE') {
    const gone = path.split('/').pop();
    server.circle = server.circle.filter((f) => f.id !== gone);
    server.posts = posts.filter((p) => p.authorId !== gone);
    return { ok: true };
  }
  if (path === '/api/profile' && sent) return { user: { ...person('sam', 'Sam'), ...JSON.parse(sent) } };
  if (path === '/api/account/delete' || path.startsWith('/api/prompt/re')) return { ok: true, canAnswerAgain: true };
  if (path === '/api/nfc/invites' && method === 'GET') return { invites: [] };
  if (path === '/api/nfc/invites') {
    return { invite: { code: 'abc', label: '', url: 'https://bits.example/connect/abc', path: '/connect/abc', expiresAt: Date.UTC(2030, 0, 3, 12) } };
  }
  if (path === '/api/circle') return { friends: server.circle.map((f) => ({ ...f, metViaNfcDate: 'May 1', mutualFriendIds: [] })) };
  if (path === '/api/feed' && author) {
    const theirs = everything.filter((p) => p.authorId === author);
    const talk = theirs.filter((p) => p.type === 'discussion').length;
    return { posts: theirs, nextCursor: null, hasMore: false, counts: { bits: theirs.length - talk, talk } };
  }
  if (path === '/api/feed') return { posts, nextCursor: null, hasMore: false };
  if (path === '/api/prompt/today') return { prompt: server.prompt };
  if (path.endsWith('/prefs')) return { prefs: { newPosts: true, ...(sent && JSON.parse(sent)) }, postsOffFor: [] };
  if (path === '/api/push/devices') return { devices: [], here: null };
  if (path === '/api/live') {
    const since = new URL(url, 'http://x').searchParams.get('since')?.split(':')[1];
    return { bootId: 'b', version: '1', seq: events.length, reset: false, unread: server.unread, events: since ? events.slice(Number(since)) : [] };
  }
  if (postId && path.endsWith('/comments') && method === 'GET') return { comments: comments[postId] ?? [] };
  if (postId && path.endsWith('/comments') && sent) {
    const comment = { id: `new${server.calls.length}`, authorId: 'sam', timestamp: 'now', ...JSON.parse(sent) };
    comments[postId] = [...(comments[postId] ?? []), comment];
    return { comment };
  }
  const post = everything.find((p) => p.id === postId);
  if (post && path === `/api/posts/${postId}` && method === 'DELETE') {
    server.posts = posts.filter((p) => p !== post);
    server.elsewhere = server.elsewhere.filter((p) => p !== post);
    return { ok: true };
  }
  if (post && method === 'PATCH' && sent) return { post: Object.assign(post, JSON.parse(sent), { editedAt: 5000 }) };
  return post ? { post } : undefined;
}

export function installServer() {
  window.history.replaceState(null, '', '/'); // the app opens what the address says, and the last test left one
  Object.assign(server, {
    posts: [talk('p3', 'Newest thought'), talk('p2', 'Second thought'), talk('p1', 'First thought')],
    elsewhere: [],
    comments: {},
    prompt: null,
    circle: [person('kim', 'Kim')],
    activity: [],
    unread: 0,
    events: [],
    calls: [],
    sent: {},
    signedIn: true,
    offline: false,
    restarting: false,
    instead: {},
  });
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollTo = vi.fn() as never;
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    server.calls.push(`${method} ${url}`);
    if (typeof init?.body === 'string') server.sent[url] = JSON.parse(init.body);
    if (server.offline) throw new TypeError('Failed to fetch');
    if (server.restarting) return new Response('<html>502 Bad Gateway</html>', { status: 502 });
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { 'x-bits-app': '1' } });
    if (!server.signedIn && url !== '/healthz') return json(401, { error: 'Not signed in' });
    const other = server.instead[url.split('?')[0]];
    if (other) return json(other.status, other.body);
    const body = answer(url, method, init?.body as string | undefined);
    return body ? json(200, body) : json(404, { error: 'Post not found' });
  });
}

export const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
