import { useCallback, useEffect, useRef, useState } from 'react';
import { bitsApi } from '../api/client';
import { FeedPost } from '../types';
import { withoutComments } from './sentPost';

/** One person's posts for their profile, newest first, with the real totals. */
export function useAuthorPosts(authorId: string) {
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [counts, setCounts] = useState<{ bits: number; talk: number } | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [cursor, setCursor] = useState<number | null>(null);
  const latest = useRef('');

  const load = useCallback(
    async (from: number | null) => {
      latest.current = authorId;
      setStatus('loading');
      try {
        const page = await bitsApi.getPostsBy(authorId, from);
        if (latest.current !== authorId) return;
        const loaded = page.posts.map(withoutComments);
        setPosts((prev) => (from === null ? loaded : [...prev, ...loaded]));
        setCounts(page.counts);
        setCursor(page.hasMore ? page.nextCursor : null);
        setStatus('ready');
      } catch {
        if (latest.current === authorId) setStatus('failed');
      }
    },
    [authorId]
  );

  useEffect(() => {
    setPosts([]);
    setCounts(null);
    setCursor(null);
    void load(null);
    return () => {
      latest.current = '';
    };
  }, [load]);

  /** Loads the newest posts again. Rejects when that fails, and leaves what is there alone until then. */
  const reload = async () => {
    const page = await bitsApi.getPostsBy(authorId, null);
    if (latest.current !== authorId) return;
    const oldest = Math.min(...page.posts.map((p) => p.createdAt ?? 0));
    const older = page.hasMore ? posts.filter((p) => (p.createdAt ?? 0) < oldest) : [];
    setPosts([...page.posts.map(withoutComments), ...older]);
    setCounts(page.counts);
    if (older.length === 0) setCursor(page.hasMore ? page.nextCursor : null);
    setStatus('ready');
  };

  return { posts, counts, status, hasMore: cursor !== null, loadMore: () => load(cursor), reload };
}
