export type AppLink =
  /** `comments`: with its comments open, also without leading to one of them */
  | { kind: 'post'; postId: string; commentId?: string; comments?: true }
  | { kind: 'prompt'; answerId?: string; replyId?: string }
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
  const idIn = (name: string) => parsed.searchParams.get(name)?.match(/^\w+$/)?.[0];
  if (page === 'prompt' && !id) {
    const answerId = idIn('answer');
    const replyId = idIn('reply');
    return { kind: 'prompt', ...(answerId && { answerId }), ...(replyId && { replyId }) };
  }
  if (!id || !/^\w+$/.test(id)) return null;
  if (page === 'friend') return { kind: 'friend', friendId: id };
  if (page !== 'post') return null;
  const commentId = idIn('comment');
  return { kind: 'post', postId: id, ...(commentId && { commentId }) };
}
