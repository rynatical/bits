export type AppLink =
  | { kind: 'post'; postId: string; commentId?: string }
  | { kind: 'prompt' }
  | { kind: 'friend'; friendId: string };

/** What an address inside the app opens: from a notification, the activity list, or the address bar. */
export function parseAppLink(url: string): AppLink | null {
  let parsed: URL;
  try {
    parsed = new URL(url, 'https://bits.invalid');
  } catch {
    return null;
  }
  const [, page, id, ...rest] = parsed.pathname.split('/');
  if (rest.length > 0) return null;
  if (page === 'prompt' && !id) return { kind: 'prompt' };
  if (!id || !/^\w+$/.test(id)) return null;
  if (page === 'friend') return { kind: 'friend', friendId: id };
  if (page !== 'post') return null;
  const commentId = parsed.searchParams.get('comment') ?? '';
  return { kind: 'post', postId: id, ...(/^\w+$/.test(commentId) ? { commentId } : {}) };
}
