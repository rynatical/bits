// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MotionGlobalConfig } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitsApi } from '../../src/api/client.ts';
import { App } from '../../src/App.tsx';
import { ComposeSheet } from '../../src/components/ComposeSheet.tsx';
import type { InlineCameraViewfinder } from '../../src/components/InlineCameraViewfinder.tsx';
import { clearDrafts } from '../../src/utils/drafts.ts';
import {
  clearAllPostDrafts,
  clearPostDraft,
  clearPostDraftsForAccount,
  hasPostDraft,
  loadPostDraft,
  openPostDrafts,
  POST_DRAFT_TTL_MS,
  postDraftSlot,
  pruneExpiredPostDrafts,
  rememberLocalBlob,
  savePostDraft,
} from '../../src/utils/postDrafts.ts';
import { installServer, person, server, wait } from './appServer.ts';
import { installFakeMicrophone } from './fakeMedia.ts';

const PHOTO_DATA_URL = `data:image/jpeg;base64,${btoa('fake-jpeg-bytes-123')}`;
const POSTER_DATA_URL = `data:image/jpeg;base64,${btoa('fake-poster-bytes')}`;

/** Minimal async in-memory IndexedDB for jsdom tests (uses microtasks so it works with fake and real timers). */
function createFakeIndexedDB() {
  const stores = new Map<string, Map<string, unknown>>();
  const clone = <T,>(v: T): T => {
    if (v instanceof Blob) return new Blob([v], { type: v.type }) as unknown as T;
    if (Array.isArray(v)) return v.map(clone) as unknown as T;
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v)) out[k] = clone(val);
      return out as T;
    }
    return v;
  };
  const makeReq = <T,>(run: () => T) => {
    const req: Record<string, unknown> = { result: undefined, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        req.result = run();
        if (typeof req.onsuccess === 'function') (req.onsuccess as (e: unknown) => void)({ target: req });
      } catch (err) {
        req.error = err;
        if (typeof req.onerror === 'function') (req.onerror as (e: unknown) => void)({ target: req });
      }
    });
    return req as unknown as IDBRequest<T>;
  };

  const factory = {
    open(_name: string, _version?: number) {
      const req: Record<string, unknown> = {
        result: undefined,
        error: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
      };
      const db = {
        objectStoreNames: {
          contains: (storeName: string) => stores.has(storeName),
        },
        createObjectStore: (storeName: string) => {
          if (!stores.has(storeName)) stores.set(storeName, new Map());
          return {};
        },
        close: () => {},
        transaction: (storeName: string, _mode?: IDBTransactionMode) => {
          const store = stores.get(storeName);
          if (!store) throw new DOMException(`Missing store ${storeName}`, 'NotFoundError');
          const tx: Record<string, unknown> = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            error: null,
            objectStore: () => ({
              get: (key: string) => makeReq(() => (store.has(key) ? clone(store.get(key)) : undefined)),
              put: (value: { id: string }) => makeReq(() => {
                store.set(value.id, clone(value));
                return value.id;
              }),
              delete: (key: string) => makeReq(() => {
                store.delete(key);
                return undefined;
              }),
              getAll: () => makeReq(() => [...store.values()].map(clone)),
              clear: () => makeReq(() => {
                store.clear();
                return undefined;
              }),
            }),
          };
          queueMicrotask(() => {
            queueMicrotask(() => {
              if (typeof tx.oncomplete === 'function') (tx.oncomplete as () => void)();
            });
          });
          return tx as unknown as IDBTransaction;
        },
      };
      queueMicrotask(() => {
        req.result = db;
        if (stores.size === 0 && typeof req.onupgradeneeded === 'function') {
          (req.onupgradeneeded as (e: unknown) => void)({ target: req });
        }
        if (typeof req.onsuccess === 'function') (req.onsuccess as (e: unknown) => void)({ target: req });
      });
      return req as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;

  return {
    factory,
    allRecords: () => [...(stores.get('drafts')?.values() ?? [])],
    clearAll: () => stores.forEach((m) => m.clear()),
  };
}

/** Tracks blob: URLs in jsdom so URL.createObjectURL + fetch(blob:) work like a real browser. */
function installBlobRegistry() {
  const blobs = new Map<string, Blob>();
  let seq = 0;
  URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
    const url = `blob:http://localhost/draft-${++seq}`;
    if (blob instanceof Blob) blobs.set(url, blob);
    return url;
  });
  URL.revokeObjectURL = vi.fn((url: string) => {
    blobs.delete(url);
  });
  return blobs;
}

const blobText = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });

vi.mock('../../src/components/InlineCameraViewfinder.tsx', () => ({
  canUseInlineCamera: () => true,
  InlineCameraViewfinder: ({ mode, onCapture }: React.ComponentProps<typeof InlineCameraViewfinder>) => (
    <button
      type="button"
      onClick={() => {
        if (mode === 'photo') {
          onCapture({ kind: 'photo', mediaUrl: PHOTO_DATA_URL, proxyDataUrl: PHOTO_DATA_URL });
        } else {
          const videoBlob = new Blob(['captured-video-bytes'], { type: 'video/mp4' });
          const videoUrl = URL.createObjectURL(videoBlob);
          rememberLocalBlob(videoUrl, videoBlob);
          onCapture({ kind: 'video', mediaUrl: POSTER_DATA_URL, videoUrl, durationSec: 7 });
        }
      }}
    >
      take {mode}
    </button>
  ),
}));

describe('postDrafts storage (IndexedDB + per-account + 24h TTL + fallback)', () => {
  let idb: ReturnType<typeof createFakeIndexedDB>;
  let blobs: Map<string, Blob>;

  beforeEach(async () => {
    idb = createFakeIndexedDB();
    blobs = installBlobRegistry();
    vi.stubGlobal('indexedDB', idb.factory);
    window.localStorage.clear();
    await clearAllPostDrafts();
  });

  afterEach(async () => {
    await clearAllPostDrafts();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('saves and restores Talk text, mode, photo, video, and voice memo blobs in IndexedDB', async () => {
    const videoBlob = new Blob(['mp4-clip-payload'], { type: 'video/mp4' });
    const videoUrl = URL.createObjectURL(videoBlob);
    rememberLocalBlob(videoUrl, videoBlob);

    const voiceBlob = new Blob(['aac-voice-payload'], { type: 'audio/mp4' });
    const voiceUrl = URL.createObjectURL(voiceBlob);
    rememberLocalBlob(voiceUrl, voiceBlob);

    await savePostDraft('user_a', {
      mode: 'video',
      text: 'Talk thought',
      caption: 'Sunset clip',
      photo: { url: PHOTO_DATA_URL, proxyUrl: 'data:image/jpeg;base64,proxy' },
      video: { videoUrl, posterUrl: POSTER_DATA_URL, durationSec: 9 },
      voiceMemo: { audioUrl: voiceUrl, durationSec: 4, bars: [10, 50, 90], note: 'Ended early' },
    });

    expect(idb.allRecords()).toHaveLength(1);
    expect(hasPostDraft('user_a')).toBe(true);

    // Simulate fresh reload where old object URLs are gone
    blobs.clear();
    const restored = await loadPostDraft('user_a');
    expect(restored).not.toBeNull();
    expect(restored!.mode).toBe('video');
    expect(restored!.text).toBe('Talk thought');
    expect(restored!.caption).toBe('Sunset clip');

    expect(restored!.photo).not.toBeNull();
    expect(restored!.photo!.proxyUrl).toBe('data:image/jpeg;base64,proxy');
    expect(await blobText(blobs.get(restored!.photo!.url)!)).toBe('fake-jpeg-bytes-123');
    expect(blobs.get(restored!.photo!.url)!.type).toBe('image/jpeg');

    expect(restored!.video).not.toBeNull();
    expect(restored!.video!.durationSec).toBe(9);
    expect(await blobText(blobs.get(restored!.video!.videoUrl)!)).toBe('mp4-clip-payload');
    expect(blobs.get(restored!.video!.videoUrl)!.type).toBe('video/mp4');
    expect(await blobText(blobs.get(restored!.video!.posterUrl!)!)).toBe('fake-poster-bytes');

    expect(restored!.voiceMemo).not.toBeNull();
    expect(restored!.voiceMemo!.durationSec).toBe(4);
    expect(restored!.voiceMemo!.bars).toEqual([10, 50, 90]);
    expect(restored!.voiceMemo!.note).toBe('Ended early');
    expect(await blobText(blobs.get(restored!.voiceMemo!.audioUrl)!)).toBe('aac-voice-payload');
    expect(blobs.get(restored!.voiceMemo!.audioUrl)!.type).toBe('audio/mp4');
  });

  it('isolates Account A vs Account B drafts strictly and supports per-account clearing', async () => {
    await savePostDraft('alice', {
      mode: 'discussion',
      text: 'Alice secret thought',
      caption: '',
      photo: { url: PHOTO_DATA_URL },
      video: null,
      voiceMemo: null,
    });
    await savePostDraft('bob', {
      mode: 'photo',
      text: '',
      caption: 'Bob beach pic',
      photo: null,
      video: null,
      voiceMemo: null,
    });

    const alice = await loadPostDraft('alice');
    const bob = await loadPostDraft('bob');
    const carol = await loadPostDraft('carol');

    expect(alice?.text).toBe('Alice secret thought');
    expect(alice?.photo).not.toBeNull();
    expect(bob?.caption).toBe('Bob beach pic');
    expect(bob?.text).toBe('');
    expect(bob?.photo).toBeNull();
    expect(carol).toBeNull();

    await clearPostDraftsForAccount('alice');
    expect(await loadPostDraft('alice')).toBeNull();
    expect((await loadPostDraft('bob'))?.caption).toBe('Bob beach pic');
  });

  it('enforces 24-hour TTL: restores before 24h and auto-cleans & ignores at >= 24h', async () => {
    const start = 1_700_000_000_000;
    await savePostDraft(
      'alice',
      {
        mode: 'discussion',
        text: 'Before expiry',
        caption: '',
        photo: { url: PHOTO_DATA_URL },
        video: null,
        voiceMemo: null,
      },
      { now: start }
    );

    // 23h 59m later -> still valid
    const stillFresh = await loadPostDraft('alice', { now: start + POST_DRAFT_TTL_MS - 60_000 });
    expect(stillFresh?.text).toBe('Before expiry');
    expect(stillFresh?.photo).not.toBeNull();

    // Exactly 24h later -> expired, ignored, and auto-cleaned from IndexedDB
    const expired = await loadPostDraft('alice', { now: start + POST_DRAFT_TTL_MS });
    expect(expired).toBeNull();
    expect(idb.allRecords()).toHaveLength(0);
    expect(hasPostDraft('alice')).toBe(false);
  });

  it('pruneExpiredPostDrafts deletes expired records while keeping fresh ones', async () => {
    const t0 = 1_700_000_000_000;
    await savePostDraft(
      'alice',
      { mode: 'discussion', text: 'Old draft', caption: '', photo: null, video: null, voiceMemo: null },
      { now: t0 }
    );
    await savePostDraft(
      'bob',
      { mode: 'discussion', text: 'Fresh draft', caption: '', photo: null, video: null, voiceMemo: null },
      { now: t0 + POST_DRAFT_TTL_MS - 10_000 }
    );

    await pruneExpiredPostDrafts(t0 + POST_DRAFT_TTL_MS + 1000);
    expect(await loadPostDraft('alice', { now: t0 + POST_DRAFT_TTL_MS + 1000 })).toBeNull();
    expect((await loadPostDraft('bob', { now: t0 + POST_DRAFT_TTL_MS + 1000 }))?.text).toBe('Fresh draft');
  });

  it('openPostDrafts removes expired drafts and any other account drafts unread', async () => {
    await savePostDraft('alice', {
      mode: 'discussion',
      text: 'Left by Alice',
      caption: '',
      photo: { url: PHOTO_DATA_URL },
      video: null,
      voiceMemo: null,
    });
    await openPostDrafts('bob');
    expect(idb.allRecords()).toHaveLength(0);
    expect(await loadPostDraft('alice')).toBeNull();
    expect(await loadPostDraft('bob')).toBeNull();
    expect(JSON.stringify(window.localStorage)).not.toContain('Left by Alice');
  });

  it('keeps separate slots for normal posts and video replies', async () => {
    const replySlot = postDraftSlot({ postId: 'post_99' });
    await savePostDraft('alice', {
      mode: 'discussion',
      text: 'Main talk',
      caption: '',
      photo: null,
      video: null,
      voiceMemo: null,
    });
    await savePostDraft(
      'alice',
      {
        mode: 'video-reply',
        text: '',
        caption: 'Reply caption',
        photo: null,
        video: null,
        voiceMemo: null,
      },
      { slot: replySlot }
    );

    expect((await loadPostDraft('alice'))?.text).toBe('Main talk');
    expect((await loadPostDraft('alice', { slot: replySlot }))?.caption).toBe('Reply caption');

    await clearPostDraft('alice', replySlot);
    expect(await loadPostDraft('alice', { slot: replySlot })).toBeNull();
    expect((await loadPostDraft('alice'))?.text).toBe('Main talk');
  });

  it('prevents a slow in-flight save from resurrecting a draft cleared before it finishes', async () => {
    let releaseFetch!: (blob: Blob) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise((resolve) => {
            releaseFetch = (b) => resolve({ ok: true, blob: async () => b });
          })
      )
    );

    // Start saving a blob URL whose fetch is still pending
    const slowSave = savePostDraft('alice', {
      mode: 'video',
      text: '',
      caption: 'Slow clip',
      photo: null,
      video: { videoUrl: 'blob:http://localhost/pending-video', durationSec: 5 },
      voiceMemo: null,
    });

    // User immediately posts or discards before the async blob fetch finishes
    await clearPostDraft('alice');
    releaseFetch(new Blob(['late-bytes'], { type: 'video/mp4' }));
    await slowSave;

    expect(await loadPostDraft('alice')).toBeNull();
    expect(idb.allRecords()).toHaveLength(0);
  });

  it('falls back gracefully without throwing when IndexedDB is unavailable or blocked', async () => {
    vi.stubGlobal('indexedDB', undefined);
    await expect(
      savePostDraft('alice', {
        mode: 'discussion',
        text: 'Words without IDB',
        caption: '',
        photo: { url: PHOTO_DATA_URL },
        video: null,
        voiceMemo: null,
      })
    ).resolves.toBeUndefined();

    // Words still survive via localStorage fallback
    const restored = await loadPostDraft('alice');
    expect(restored?.text).toBe('Words without IDB');
    expect(restored?.photo).toBeNull();

    // And if indexedDB.open throws SecurityError AND localStorage throws, it gracefully no-ops
    vi.stubGlobal('indexedDB', {
      open: () => {
        throw new DOMException('Blocked', 'SecurityError');
      },
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Denied', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Denied', 'SecurityError');
    });
    await expect(
      savePostDraft('alice', {
        mode: 'discussion',
        text: 'No storage anywhere',
        caption: '',
        photo: null,
        video: null,
        voiceMemo: null,
      })
    ).resolves.toBeUndefined();
    await expect(loadPostDraft('alice')).resolves.toBeNull();
    await expect(clearPostDraft('alice')).resolves.toBeUndefined();
    await expect(clearAllPostDrafts()).resolves.toBeUndefined();
  });
});

describe('ComposeSheet + App post draft persistence across app drops', () => {
  let idb: ReturnType<typeof createFakeIndexedDB>;
  let blobs: Map<string, Blob>;
  let mic: ReturnType<typeof installFakeMicrophone>;
  let uploadSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.useFakeTimers();
    MotionGlobalConfig.skipAnimations = true;
    idb = createFakeIndexedDB();
    blobs = installBlobRegistry();
    vi.stubGlobal('indexedDB', idb.factory);
    window.localStorage.clear();
    clearDrafts();
    await clearAllPostDrafts();

    mic = installFakeMicrophone();
    installServer();
    const appFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (String(url).startsWith('blob:')) {
        const b = blobs.get(String(url)) ?? new Blob(['fallback'], { type: 'application/octet-stream' });
        return new Response(b, { status: 200, headers: { 'Content-Type': b.type } });
      }
      return appFetch(url, init);
    });
    uploadSpy = vi.spyOn(bitsApi, 'uploadMedia').mockImplementation(
      async (media) => ({ mediaKey: `key-${media.kind}`, mediaUrl: `/media/${media.kind}`, sizeBytes: 10 }) as never
    );
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  });

  afterEach(async () => {
    cleanup();
    mic.restore();
    await clearAllPostDrafts();
    clearDrafts();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    MotionGlobalConfig.skipAnimations = false;
  });

  const startApp = async () => {
    const view = render(<App />);
    await wait(3000);
    return view;
  };
  const tap = async (name: string | RegExp) => {
    fireEvent.click(screen.getAllByRole('button', { name }).at(-1)!);
    await wait(400);
  };
  const flushAsync = async () => {
    await act(async () => {
      for (let i = 0; i < 8; i++) await Promise.resolve();
    });
    await wait(50);
  };
  const untilPosts = (count: number) =>
    vi.waitFor(async () => {
      await wait(50);
      expect(server.calls.filter((c) => c === 'POST /api/posts')).toHaveLength(count);
    });

  it('persists Talk text + voice memo across an app drop, NEVER auto-posts, and clears immediately after posting', async () => {
    const first = await startApp();
    await tap('Share a new Bit');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Unfinished thought' } });
    await tap(/Record Voice Memo/);
    mic.advance(4000);
    await tap(/Tap to stop/);
    expect(screen.getByRole('button', { name: 'Remove voice memo' })).toBeInTheDocument();
    await flushAsync();

    // App drops without posting or discarding!
    first.unmount();
    blobs.clear();

    // Reopen app: NEVER auto-posted
    await startApp();
    await wait(5000);
    expect(server.calls.filter((c) => c === 'POST /api/posts')).toHaveLength(0);
    expect(uploadSpy).not.toHaveBeenCalled();

    // User opens Compose -> text and voice memo are restored cleanly
    await tap('Share a new Bit');
    await flushAsync();
    expect(screen.getByRole('textbox')).toHaveValue('Unfinished thought');
    expect(screen.getByRole('button', { name: 'Remove voice memo' })).toBeInTheDocument();
    expect(server.calls.filter((c) => c === 'POST /api/posts')).toHaveLength(0);

    // User explicitly taps Post -> uploads & posts, then clears draft immediately
    await tap('Post');
    await untilPosts(1);
    await flushAsync();
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(server.sent['/api/posts']).toMatchObject({
      type: 'discussion',
      text: 'Unfinished thought',
      voiceMemo: { audioKey: 'key-audio', durationSec: 4 },
    });
    expect(idb.allRecords()).toHaveLength(0);

    // Reopening Compose starts completely empty
    await tap('Share a new Bit');
    await flushAsync();
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Remove voice memo' })).toBeNull();
  });

  it('persists a captured photo + caption across an app drop, never auto-posts, and clears on post', async () => {
    const first = await startApp();
    await tap('Share a new Bit');
    await tap('Photo');
    await tap('take photo');
    fireEvent.change(screen.getByRole('textbox', { name: 'Caption' }), { target: { value: 'Golden hour' } });
    await flushAsync();

    // App drops!
    first.unmount();
    blobs.clear();

    // Reopen app: nothing auto-posted
    await startApp();
    expect(server.calls.filter((c) => c === 'POST /api/posts')).toHaveLength(0);

    // Reopen Compose -> restored right on Photo tab with photo and caption
    await tap('Share a new Bit');
    await flushAsync();
    expect(screen.getByAltText('Your photo')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Caption' })).toHaveValue('Golden hour');
    expect(server.calls.filter((c) => c === 'POST /api/posts')).toHaveLength(0);

    // Explicit Post clears the draft
    await tap('Post');
    await untilPosts(1);
    await flushAsync();
    expect(idb.allRecords()).toHaveLength(0);

    await tap('Share a new Bit');
    await flushAsync();
    expect(screen.queryByAltText('Your photo')).toBeNull();
  });

  it('persists a captured video + caption across an app drop and restores cleanly into Compose', async () => {
    const first = await startApp();
    await tap('Share a new Bit');
    await tap('Video');
    await tap('take video');
    fireEvent.change(screen.getByRole('textbox', { name: 'Caption' }), { target: { value: 'Ocean waves' } });
    await flushAsync();

    // App drops!
    first.unmount();
    blobs.clear();

    await startApp();
    expect(server.calls.filter((c) => c === 'POST /api/posts')).toHaveLength(0);

    await tap('Share a new Bit');
    await flushAsync();
    expect(screen.getByRole('textbox', { name: 'Caption' })).toHaveValue('Ocean waves');
    expect(screen.getByRole('button', { name: /Edit in Video Studio/i })).toBeInTheDocument();

    await tap('Post');
    await untilPosts(1);
    await flushAsync();
    expect(uploadSpy).toHaveBeenCalledTimes(2); // poster + video
    expect(idb.allRecords()).toHaveLength(0);
  });

  it('clears the draft immediately on explicit Discard', async () => {
    await startApp();
    await tap('Share a new Bit');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Throw me away' } });
    await flushAsync();
    expect(idb.allRecords()).toHaveLength(1);

    await tap('Cancel');
    await tap('Discard');
    await flushAsync();
    expect(idb.allRecords()).toHaveLength(0);

    await tap('Share a new Bit');
    await flushAsync();
    expect(screen.getByRole('textbox')).toHaveValue('');
  });

  it('keeps the draft when posting fails so an app drop afterward still preserves it', async () => {
    const first = await startApp();
    await tap('Share a new Bit');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Try later' } });
    await flushAsync();

    server.instead['/api/posts'] = { status: 500, body: { error: 'Server error' } };
    await tap('Post');
    await flushAsync();
    expect(idb.allRecords()).toHaveLength(1);

    // App drops while error is shown
    first.unmount();
    delete server.instead['/api/posts'];

    await startApp();
    await tap('Share a new Bit');
    await flushAsync();
    expect(screen.getByRole('textbox')).toHaveValue('Try later');
  });

  it('clears unposted post drafts immediately on Sign Out and isolates Account A vs Account B', async () => {
    const first = await startApp();
    await tap('Share a new Bit');
    await tap('Photo');
    await tap('take photo');
    fireEvent.change(screen.getByRole('textbox', { name: 'Caption' }), { target: { value: 'Sam private pic' } });
    await flushAsync();
    expect(idb.allRecords()).toHaveLength(1);

    // App drops, then Sam reopens and signs out
    first.unmount();
    const second = await startApp();
    await tap('Profile');
    await tap('Preferences');
    await tap('Sign Out');
    // Warns about the unposted post draft before signing out
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent(/post.*isn't posted yet/i);
    await tap('Sign out');
    await flushAsync();

    expect(idb.allRecords()).toHaveLength(0);
    expect(JSON.stringify(window.localStorage)).not.toContain('Sam private pic');
    second.unmount();

    // Now test Account A drops -> Account B opens app without explicit sign-out
    server.signedIn = true;
    const third = await startApp();
    await tap('Share a new Bit');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Only for Sam' } });
    await flushAsync();
    third.unmount();

    server.me = person('lea', 'Lea');
    await startApp();
    await tap('Share a new Bit');
    await flushAsync();
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(idb.allRecords()).toHaveLength(0);
    expect(JSON.stringify(window.localStorage)).not.toContain('Only for Sam');
  });

  it('ignores and auto-cleans a post draft after 24 hours have passed', async () => {
    const first = await startApp();
    await tap('Share a new Bit');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Yesterday thought' } });
    await flushAsync();
    expect(idb.allRecords()).toHaveLength(1);
    first.unmount();

    // Advance 24 hours + 1 minute (mic spies on Date.now)
    mic.advance(POST_DRAFT_TTL_MS + 60_000);

    await startApp();
    await flushAsync();
    expect(idb.allRecords()).toHaveLength(0);

    await tap('Share a new Bit');
    await flushAsync();
    expect(screen.getByRole('textbox')).toHaveValue('');
  });

  it('keeps Video Reply drafts isolated from normal post drafts', async () => {
    const first = await startApp();
    await tap('Share a new Bit');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Normal talk draft' } });
    await flushAsync();
    first.unmount();

    // Reopen and start a Video Reply from a friend's post comments: must NOT show or overwrite the normal Talk draft
    await startApp();
    await tap('Comments');
    await flushAsync();
    await tap('Video Reply');
    await flushAsync();
    expect(screen.getByRole('dialog', { name: 'Video Reply' })).toBeInTheDocument();
    await tap('take video');
    fireEvent.change(screen.getByRole('textbox', { name: 'Caption' }), { target: { value: 'Reply clip' } });
    await flushAsync();
    await tap('Cancel');
    await tap('Discard');
    await flushAsync();

    // Opening normal Compose still restores the untouched Talk draft!
    await tap('Share a new Bit');
    await flushAsync();
    expect(screen.getByRole('textbox')).toHaveValue('Normal talk draft');
  });

  it('ComposeSheet restores a saved draft for its userId directly without auto-posting', async () => {
    await savePostDraft('direct_user', {
      mode: 'discussion',
      text: 'Direct restore',
      caption: '',
      photo: null,
      video: null,
      voiceMemo: null,
    });

    const onPublishDiscussion = vi.fn().mockResolvedValue(true);
    render(
      <ComposeSheet
        userId="direct_user"
        context={{ mode: 'discussion' }}
        onClose={vi.fn()}
        onPublishDiscussion={onPublishDiscussion}
        onPublishPhoto={vi.fn().mockResolvedValue(true)}
        onPublishVideoQuick={vi.fn().mockResolvedValue(true)}
        onOpenVideoStudio={vi.fn()}
        onShowToast={vi.fn()}
      />
    );
    await flushAsync();

    expect(screen.getByRole('textbox')).toHaveValue('Direct restore');
    expect(onPublishDiscussion).not.toHaveBeenCalled();
  });
});
