import { vi } from 'vitest';
import { bitsApi } from '../../src/api/client.ts';
import { CommentOutbox } from '../../src/utils/commentOutbox.ts';
import { openDrafts } from '../../src/utils/drafts.ts';

type Sent = Parameters<typeof bitsApi.addComment>[1];

/** An outbox for tests of the comments sheet alone. `add` says what the server does with a comment. */
export function testOutbox(add: (comment: Sent) => unknown = () => true, me = 'me') {
  vi.spyOn(bitsApi, 'addComment').mockImplementation(async (_postId, comment) => {
    await add(comment);
    return { comment: { id: 'new', authorId: me, timestamp: 'now', replyTo: {}, ...comment } } as never;
  });
  vi.spyOn(bitsApi, 'uploadMedia').mockImplementation(async (media) => ({ mediaKey: `key-${media.kind}` }) as never);
  const { fetch } = globalThis;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
    String(url).startsWith('blob:') ? { blob: async () => new Blob(['sound'], { type: 'audio/mp4' }) } : fetch(url, init)
  );
  openDrafts(me);
  const outbox = new CommentOutbox();
  outbox.open(me);
  for (const postId of ['p1', 'p2', 'p3']) outbox.saw(postId, []); // their comments have been loaded
  return outbox;
}
