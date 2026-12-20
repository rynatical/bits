import type { ComposeMode } from '../types';
import type { CapturedPhoto, CapturedVideo } from './captureFile';
import type { VoiceRecording } from './useVoiceRecorder';

const DB_NAME = 'bits_post_drafts_v1';
const DB_VERSION = 1;
const STORE_NAME = 'drafts';
const WORDS_PREFIX = 'bits.postDraft:';

/** Unposted post drafts live for 24 hours at most before they are ignored and cleaned up. */
export const POST_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_POST_SLOT = 'post';

export const postDraftSlot = (replyingTo?: { postId: string }): string =>
  replyingTo ? `reply:${replyingTo.postId}` : DEFAULT_POST_SLOT;

export interface PostDraftPhoto {
  blob: Blob;
  proxyUrl?: string;
}

export interface PostDraftVideo {
  blob: Blob;
  posterBlob?: Blob | null;
  durationSec?: number;
}

export interface PostDraftVoiceMemo {
  blob: Blob;
  durationSec: number;
  bars: number[];
  note?: string;
}

export interface PostDraftRecord {
  id: string;
  userId: string;
  slot: string;
  savedAt: number;
  mode: ComposeMode;
  text: string;
  caption: string;
  photo: PostDraftPhoto | null;
  video: PostDraftVideo | null;
  voiceMemo: PostDraftVoiceMemo | null;
}

export interface PostDraftInput {
  mode: ComposeMode;
  text: string;
  caption: string;
  photo: CapturedPhoto | null;
  video: CapturedVideo | null;
  voiceMemo: VoiceRecording | null;
}

export interface RestoredPostDraft {
  mode: ComposeMode;
  text: string;
  caption: string;
  photo: CapturedPhoto | null;
  video: CapturedVideo | null;
  voiceMemo: VoiceRecording | null;
  savedAt: number;
}

export interface PostDraftWords {
  mode: ComposeMode;
  text: string;
  caption: string;
  savedAt: number;
  hasMedia?: boolean;
}

const VALID_MODES = new Set<ComposeMode>(['discussion', 'photo', 'video', 'video-reply']);

/** Keeps locally created Blob instances by their object URL so persisting never relies on fetch(blob:). */
const localBlobs = new Map<string, Blob>();
/** In-memory index of active draft ids (`${userId}:${slot}`) -> savedAt, used for synchronous sign-out checks. */
const knownDrafts = new Map<string, number>();

let globalEpoch = 0;
const keyEpochs = new Map<string, number>();

const keyEpoch = (id: string) => keyEpochs.get(id) ?? 0;
const bumpKeyEpoch = (id: string): number => {
  const next = keyEpoch(id) + 1;
  keyEpochs.set(id, next);
  return next;
};
const draftId = (userId: string, slot: string) => `${userId}:${slot}`;

export function rememberLocalBlob(url: string, blob: Blob) {
  if (!url) return;
  localBlobs.set(url, blob);
  // Keep memory bounded if many retakes occur in a long session
  if (localBlobs.size > 32) {
    const oldest = localBlobs.keys().next().value;
    if (oldest) localBlobs.delete(oldest);
  }
}

export function forgetLocalBlob(url: string | undefined) {
  if (url) localBlobs.delete(url);
}

export function isPostDraftExpired(savedAt: number, now = Date.now()): boolean {
  return !Number.isFinite(savedAt) || now - savedAt >= POST_DRAFT_TTL_MS;
}

export function isPostDraftEmpty(draft: PostDraftInput): boolean {
  return (
    draft.text.trim() === '' &&
    draft.caption.trim() === '' &&
    draft.photo === null &&
    draft.video === null &&
    draft.voiceMemo === null
  );
}

const withStorage = <T,>(run: (storage: Storage) => T, fallback: T): T => {
  try {
    return run(window.localStorage);
  } catch {
    return fallback;
  }
};

function readWordsRaw(id: string, now: number): PostDraftWords | null {
  const raw = withStorage((s) => s.getItem(WORDS_PREFIX + id), null);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PostDraftWords>;
    if (typeof parsed.savedAt !== 'number' || isPostDraftExpired(parsed.savedAt, now)) {
      withStorage((s) => s.removeItem(WORDS_PREFIX + id), undefined);
      knownDrafts.delete(id);
      return null;
    }
    const mode: ComposeMode = VALID_MODES.has(parsed.mode as ComposeMode)
      ? (parsed.mode as ComposeMode)
      : 'discussion';
    return {
      mode,
      text: typeof parsed.text === 'string' ? parsed.text : '',
      caption: typeof parsed.caption === 'string' ? parsed.caption : '',
      savedAt: parsed.savedAt,
      hasMedia: parsed.hasMedia === true,
    };
  } catch {
    withStorage((s) => s.removeItem(WORDS_PREFIX + id), undefined);
    knownDrafts.delete(id);
    return null;
  }
}

function writeWordsRaw(id: string, words: PostDraftWords) {
  withStorage((s) => s.setItem(WORDS_PREFIX + id, JSON.stringify(words)), undefined);
}

function deleteWordsRaw(id: string) {
  withStorage((s) => s.removeItem(WORDS_PREFIX + id), undefined);
}

export function readPostDraftWordsSync(
  userId: string,
  slot = DEFAULT_POST_SLOT,
  now = Date.now()
): PostDraftWords | null {
  if (!userId) return null;
  const id = draftId(userId, slot);
  const words = readWordsRaw(id, now);
  if (words) knownDrafts.set(id, words.savedAt);
  return words;
}

/** Synchronously checks whether this account has any non-expired unposted post draft. */
export function hasPostDraft(userId?: string, now = Date.now()): boolean {
  if (!userId) return false;
  const prefix = `${userId}:`;
  for (const [id, savedAt] of knownDrafts) {
    if (!id.startsWith(prefix)) continue;
    if (isPostDraftExpired(savedAt, now)) knownDrafts.delete(id);
    else return true;
  }
  return withStorage((storage) => {
    const lsPrefix = WORDS_PREFIX + prefix;
    for (const key of Object.keys(storage)) {
      if (!key.startsWith(lsPrefix)) continue;
      const id = key.slice(WORDS_PREFIX.length);
      if (readWordsRaw(id, now)) return true;
    }
    return false;
  }, false);
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  const comma = dataUrl.indexOf(',');
  if (comma === -1) return null;
  const header = dataUrl.slice(5, comma);
  const mime = header.split(';')[0] || 'application/octet-stream';
  const payload = dataUrl.slice(comma + 1);
  if (header.includes(';base64')) {
    try {
      const padded = payload + '='.repeat((4 - (payload.length % 4)) % 4);
      const bin = atob(padded);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    } catch {
      return new Blob([new TextEncoder().encode(payload)], { type: mime });
    }
  }
  try {
    return new Blob([decodeURIComponent(payload)], { type: mime });
  } catch {
    return new Blob([payload], { type: mime });
  }
}

async function urlToBlob(url: string | undefined): Promise<Blob | null> {
  if (!url) return null;
  const cached = localBlobs.get(url);
  if (cached) return cached;
  if (url.startsWith('data:')) return dataUrlToBlob(url);
  if (url.startsWith('blob:')) {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const blob = await res.blob();
      rememberLocalBlob(url, blob);
      return blob;
    } catch {
      return null;
    }
  }
  return null;
}

// =============================================================================
// Safe IndexedDB wrapper (gracefully no-ops in restricted environments)
// =============================================================================
let cachedFactory: IDBFactory | null = null;
let cachedDbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  let factory: IDBFactory | undefined;
  try {
    factory = globalThis.indexedDB;
  } catch {
    return Promise.resolve(null);
  }
  if (!factory || typeof factory.open !== 'function') {
    cachedFactory = null;
    cachedDbPromise = null;
    return Promise.resolve(null);
  }
  if (cachedFactory === factory && cachedDbPromise) return cachedDbPromise;

  cachedFactory = factory;
  let failed = false;
  let promise!: Promise<IDBDatabase | null>;
  promise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = factory!.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          }
        } catch {
          // handled by onerror
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        if (typeof db.addEventListener === 'function') {
          db.addEventListener('close', () => {
            if (cachedDbPromise === promise) cachedDbPromise = null;
          });
          db.addEventListener('versionchange', () => {
            try {
              db.close();
            } catch {
              // ignore
            }
            if (cachedDbPromise === promise) cachedDbPromise = null;
          });
        }
        resolve(db);
      };
      req.onerror = () => {
        if (cachedDbPromise === promise) cachedDbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        if (cachedDbPromise === promise) cachedDbPromise = null;
        resolve(null);
      };
    } catch {
      failed = true;
      resolve(null);
    }
  });
  cachedDbPromise = failed ? null : promise;
  return promise;
}

function idbRun<T, F = T>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  op: (store: IDBObjectStore) => IDBRequest<T>,
  fallback: F
): Promise<T | F> {
  return new Promise<T | F>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, mode);
      const req = op(tx.objectStore(STORE_NAME));
      let result: T | F = fallback;
      let hasResult = false;
      req.onsuccess = () => {
        result = req.result;
        hasResult = true;
      };
      req.onerror = () => resolve(fallback);
      tx.oncomplete = () => resolve(hasResult ? result : fallback);
      tx.onerror = () => resolve(fallback);
      tx.onabort = () => resolve(fallback);
    } catch {
      resolve(fallback);
    }
  });
}

function idbDeleteOne(db: IDBDatabase, id: string): Promise<void> {
  return idbRun(db, 'readwrite', (store) => store.delete(id), undefined).then(() => {});
}

// =============================================================================
// Public API
// =============================================================================

/**
 * Persists an unposted post draft (words + photo/video/voice memo blobs) scoped to `userId` and `slot`.
 * If the draft is empty, clears it instead. Never throws if IndexedDB / localStorage is unavailable.
 */
export async function savePostDraft(
  userId: string,
  draft: PostDraftInput,
  opts: { slot?: string; now?: number } = {}
): Promise<void> {
  if (!userId) return;
  const slot = opts.slot ?? DEFAULT_POST_SLOT;
  const id = draftId(userId, slot);
  if (isPostDraftEmpty(draft)) {
    await clearPostDraft(userId, slot);
    return;
  }

  const now = opts.now ?? Date.now();
  const myGlobal = globalEpoch;
  const myKey = bumpKeyEpoch(id);
  const hasMedia = Boolean(draft.photo || draft.video || draft.voiceMemo);

  knownDrafts.set(id, now);
  writeWordsRaw(id, {
    mode: draft.mode,
    text: draft.text,
    caption: draft.caption,
    savedAt: now,
    hasMedia,
  });

  const [photoBlob, videoBlob, posterBlob, voiceBlob] = await Promise.all([
    urlToBlob(draft.photo?.url),
    urlToBlob(draft.video?.videoUrl),
    urlToBlob(draft.video?.posterUrl),
    urlToBlob(draft.voiceMemo?.audioUrl),
  ]);

  if (myGlobal !== globalEpoch || keyEpoch(id) !== myKey) return;

  const db = await openDb();
  if (!db) return;
  if (myGlobal !== globalEpoch || keyEpoch(id) !== myKey) return;

  const record: PostDraftRecord = {
    id,
    userId,
    slot,
    savedAt: now,
    mode: draft.mode,
    text: draft.text,
    caption: draft.caption,
    photo: photoBlob && draft.photo ? { blob: photoBlob, proxyUrl: draft.photo.proxyUrl } : null,
    video:
      videoBlob && draft.video
        ? { blob: videoBlob, posterBlob: posterBlob ?? null, durationSec: draft.video.durationSec }
        : null,
    voiceMemo:
      voiceBlob && draft.voiceMemo
        ? {
            blob: voiceBlob,
            durationSec: draft.voiceMemo.durationSec,
            bars: [...draft.voiceMemo.bars],
            ...(draft.voiceMemo.note ? { note: draft.voiceMemo.note } : {}),
          }
        : null,
  };

  await idbRun(db, 'readwrite', (store) => store.put(record), undefined);

  // If cleared while the put transaction was in flight, ensure the stale record is removed.
  if (myGlobal !== globalEpoch || keyEpoch(id) !== myKey) {
    await idbDeleteOne(db, id);
  }
}

/**
 * Restores a non-expired unposted post draft for `userId` and `slot` (or `null` if none / expired).
 * Expired drafts (>= 24h) are automatically deleted from IndexedDB and localStorage.
 */
export async function loadPostDraft(
  userId: string,
  opts: { slot?: string; now?: number } = {}
): Promise<RestoredPostDraft | null> {
  if (!userId) return null;
  const slot = opts.slot ?? DEFAULT_POST_SLOT;
  const id = draftId(userId, slot);
  const now = opts.now ?? Date.now();

  const db = await openDb();
  if (db) {
    const rec = await idbRun<PostDraftRecord | undefined>(db, 'readonly', (store) => store.get(id), undefined);
    if (rec) {
      if (rec.userId !== userId || isPostDraftExpired(rec.savedAt, now)) {
        knownDrafts.delete(id);
        deleteWordsRaw(id);
        await idbDeleteOne(db, id);
        return null;
      }
      knownDrafts.set(id, rec.savedAt);
      const photo: CapturedPhoto | null = rec.photo?.blob
        ? (() => {
            const url = URL.createObjectURL(rec.photo.blob);
            rememberLocalBlob(url, rec.photo.blob);
            return { url, proxyUrl: rec.photo.proxyUrl };
          })()
        : null;
      const video: CapturedVideo | null = rec.video?.blob
        ? (() => {
            const videoUrl = URL.createObjectURL(rec.video.blob);
            rememberLocalBlob(videoUrl, rec.video.blob);
            let posterUrl: string | undefined;
            if (rec.video.posterBlob) {
              posterUrl = URL.createObjectURL(rec.video.posterBlob);
              rememberLocalBlob(posterUrl, rec.video.posterBlob);
            }
            return { videoUrl, posterUrl, durationSec: rec.video.durationSec };
          })()
        : null;
      const voiceMemo: VoiceRecording | null = rec.voiceMemo?.blob
        ? (() => {
            const audioUrl = URL.createObjectURL(rec.voiceMemo.blob);
            rememberLocalBlob(audioUrl, rec.voiceMemo.blob);
            return {
              audioUrl,
              durationSec: rec.voiceMemo.durationSec,
              bars: [...rec.voiceMemo.bars],
              ...(rec.voiceMemo.note ? { note: rec.voiceMemo.note } : {}),
            };
          })()
        : null;

      return {
        mode: VALID_MODES.has(rec.mode) ? rec.mode : 'discussion',
        text: typeof rec.text === 'string' ? rec.text : '',
        caption: typeof rec.caption === 'string' ? rec.caption : '',
        photo,
        video,
        voiceMemo,
        savedAt: rec.savedAt,
      };
    }
  }

  // Fallback to localStorage words when IndexedDB is unavailable or has no entry yet
  const words = readWordsRaw(id, now);
  if (!words || (words.text.trim() === '' && words.caption.trim() === '')) return null;
  knownDrafts.set(id, words.savedAt);
  return {
    mode: words.mode,
    text: words.text,
    caption: words.caption,
    photo: null,
    video: null,
    voiceMemo: null,
    savedAt: words.savedAt,
  };
}

/** Immediately removes one draft slot for an account (on successful post or explicit discard). */
export async function clearPostDraft(userId: string, slot = DEFAULT_POST_SLOT): Promise<void> {
  if (!userId) return;
  const id = draftId(userId, slot);
  bumpKeyEpoch(id);
  knownDrafts.delete(id);
  deleteWordsRaw(id);
  const db = await openDb();
  if (db) await idbDeleteOne(db, id);
}

/** Removes all post drafts belonging to one account (leaving other accounts isolated). */
export async function clearPostDraftsForAccount(userId: string): Promise<void> {
  if (!userId) return;
  const prefix = `${userId}:`;
  for (const id of [...knownDrafts.keys()]) {
    if (id.startsWith(prefix)) {
      bumpKeyEpoch(id);
      knownDrafts.delete(id);
    }
  }
  withStorage((storage) => {
    const lsPrefix = WORDS_PREFIX + prefix;
    for (const key of Object.keys(storage)) {
      if (key.startsWith(lsPrefix)) {
        bumpKeyEpoch(key.slice(WORDS_PREFIX.length));
        storage.removeItem(key);
      }
    }
  }, undefined);

  const db = await openDb();
  if (!db) return;
  const all = await idbRun<PostDraftRecord[]>(db, 'readonly', (store) => store.getAll(), []);
  for (const rec of all) {
    if (rec.userId === userId) {
      bumpKeyEpoch(rec.id);
      await idbDeleteOne(db, rec.id);
    }
  }
}

/** Removes every post draft on this device (called on sign-out and session teardown). */
export async function clearAllPostDrafts(): Promise<void> {
  globalEpoch += 1;
  keyEpochs.clear();
  knownDrafts.clear();
  localBlobs.clear();
  withStorage((storage) => {
    for (const key of Object.keys(storage)) {
      if (key.startsWith(WORDS_PREFIX)) storage.removeItem(key);
    }
  }, undefined);
  const db = await openDb();
  if (db) await idbRun(db, 'readwrite', (store) => store.clear(), undefined);
}

/** Deletes all expired (>= 24h) drafts across IndexedDB and localStorage. */
export async function pruneExpiredPostDrafts(now = Date.now()): Promise<void> {
  for (const [id, savedAt] of [...knownDrafts.entries()]) {
    if (isPostDraftExpired(savedAt, now)) knownDrafts.delete(id);
  }
  withStorage((storage) => {
    for (const key of Object.keys(storage)) {
      if (!key.startsWith(WORDS_PREFIX)) continue;
      readWordsRaw(key.slice(WORDS_PREFIX.length), now);
    }
  }, undefined);
  const db = await openDb();
  if (!db) return;
  const all = await idbRun<PostDraftRecord[]>(db, 'readonly', (store) => store.getAll(), []);
  for (const rec of all) {
    if (isPostDraftExpired(rec.savedAt, now)) {
      knownDrafts.delete(rec.id);
      deleteWordsRaw(rec.id);
      await idbDeleteOne(db, rec.id);
    }
  }
}

/**
 * Called on sign-in / app start for `userId`: drops expired drafts and removes any drafts
 * left behind by another account unread, while indexing this account's surviving drafts.
 */
export async function openPostDrafts(userId: string, now = Date.now()): Promise<void> {
  const minePrefix = `${userId}:`;
  knownDrafts.clear();
  withStorage((storage) => {
    for (const key of Object.keys(storage)) {
      if (!key.startsWith(WORDS_PREFIX)) continue;
      const id = key.slice(WORDS_PREFIX.length);
      if (!id.startsWith(minePrefix)) {
        bumpKeyEpoch(id);
        storage.removeItem(key);
        continue;
      }
      const words = readWordsRaw(id, now);
      if (words) knownDrafts.set(id, words.savedAt);
    }
  }, undefined);

  const db = await openDb();
  if (!db) return;
  const all = await idbRun<PostDraftRecord[]>(db, 'readonly', (store) => store.getAll(), []);
  for (const rec of all) {
    if (rec.userId !== userId || isPostDraftExpired(rec.savedAt, now)) {
      bumpKeyEpoch(rec.id);
      knownDrafts.delete(rec.id);
      deleteWordsRaw(rec.id);
      await idbDeleteOne(db, rec.id);
    } else {
      knownDrafts.set(rec.id, rec.savedAt);
    }
  }
}
