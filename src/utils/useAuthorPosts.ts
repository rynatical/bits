import { useCallback, useEffect, useRef, useState } from 'react';
import { bitsApi } from '../api/client';
import { FeedPost } from '../types';
import { withoutComments } from './sentPost';
import { keepTrying, Trying } from './tryAgain';

/** One person's posts for their profile, newest first, with the real totals. What fails is tried again by itself. */
export function useAuthorPosts(authorId: string) {
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [counts, setCounts] = useState<{ bits: number; talk: number } | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [cursor, setCursor] = useState<number | null>(null);
  const latest = useRef('');
  const loading = useRef<Trying | null>(null);

  const load = useCallback(
    (from: number | null) => {
      setStatus('loading');
      loading.current?.stop();
      const trying = keepTrying(
        async () => {
          const page = await bitsApi.getPostsBy(authorId, from);
          if (loading.current !== trying) return;
          const loaded = page.posts.map(withoutComments);
          setPosts((prev) => (from === null ? loaded : [...prev, ...loaded]));
          setCounts(page.counts);
          setCursor(page.hasMore ? page.nextCursor : null);
          setStatus('ready');
        },
        { onFail: () => setStatus('failed') }
      );
      loading.current = trying;
    },
    [authorId]
  );

  useEffect(() => {
    setPosts([]);
    setCounts(null);
    setCursor(null);
    latest.current = authorId;
    load(null);
    return () => {
      latest.current = '';
      loading.current?.stop();
      loading.current = null;
    };
  }, [authorId, load]);

  /** Loads the newest posts again. Rejects when that fails, and leaves what is there alone until then. */
  const reload = async () => {
    const page = await bitsApi.getPostsBy(authorId, null);
    if (latest.current !== authorId) return;
    loading.current?.stop(); // what it waits for may not fit to the new list
    loading.current = null;
    const oldest = Math.min(...page.posts.map((p) => p.createdAt ?? 0));
    const older = page.hasMore ? posts.filter((p) => (p.createdAt ?? 0) < oldest) : [];
    setPosts([...page.posts.map(withoutComments), ...older]);
    setCounts(page.counts);
    if (older.length === 0) setCursor(page.hasMore ? page.nextCursor : null);
    setStatus('ready');
  };

  const tryAgain = () => loading.current?.now() ?? Promise.resolve();
  return { posts, counts, status, cursor, hasMore: cursor !== null, loadMore: () => load(cursor), tryAgain, reload };
}
