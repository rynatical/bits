import type { DatabaseSync } from 'node:sqlite';
import { kindOf } from './errorLog.ts';
import type { MediaStorageManager } from './storage.ts';
import { startOf } from './textLimits.ts';
import type { LiveEventBus } from './updates.ts';

const RETRY_MS = 60_000;
const MAX_ATTEMPTS = 5;
const MAX_AGE_MS = 7 * 24 * 60 * 60_000;
/** A minute of speech takes about 20 seconds on the host's processor. */
const REQUEST_TIMEOUT_MS = 180_000;
/** More than anybody says in the minute a recording can last. */
const MAX_CAPTION_LENGTH = 2000;

interface PendingPost {
  id: string;
  author_id: string;
  audio_url: string;
}

/** Keeps the words. Drops sound notes such as "[BLANK_AUDIO]" or "(wind blowing)". */
function cleanTranscript(raw: string): string {
  const text = raw
    .replace(/\[[^\]]*\]|\([^)]*\)|[♪♫*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return /[\p{L}\p{N}]/u.test(text) ? startOf(text, MAX_CAPTION_LENGTH) : '';
}

/**
 * Captions voice-only Talk posts with what was really said, using a whisper.cpp server on the same
 * host (docker/captions.sh). Posts go out at once; the caption follows a few seconds later.
 * The database is the to-do list: a voice-only post without a `caption` in its memo is still
 * waiting, so nothing is lost across restarts. An empty caption means nobody spoke.
 */
export class CaptionWriter {
  private readonly db: DatabaseSync;
  private readonly storage: MediaStorageManager;
  private readonly bus: LiveEventBus;
  private readonly url?: string;
  private readonly attempts = new Map<string, number>();
  private readonly abort = new AbortController();
  private running: Promise<void> | null = null;
  private again = false;
  private retryTimer: NodeJS.Timeout | null = null;

  constructor(opts: { db: DatabaseSync; storage: MediaStorageManager; bus: LiveEventBus; url?: string }) {
    this.db = opts.db;
    this.storage = opts.storage;
    this.bus = opts.bus;
    this.url = opts.url?.trim().replace(/\/+$/, '') || undefined;
  }

  /** Whether there is a speech service at all. It may still be down for a while. */
  get isSetUp(): boolean {
    return this.url !== undefined;
  }

  /** Captions every waiting post, one at a time. Safe to call at any moment. */
  sweep() {
    if (!this.url || this.abort.signal.aborted) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = this.run().finally(() => {
      this.running = null;
    });
  }

  /** Resolves once no captioning is going on. */
  async idle() {
    while (this.running) await this.running;
  }

  async stop() {
    this.abort.abort();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    await this.idle();
  }

  private async run() {
    do {
      this.again = false;
      for (const post of this.waiting()) {
        if (this.abort.signal.aborted) return;
        try {
          this.save(post, await this.transcribe(post.audio_url));
        } catch (err) {
          if (this.abort.signal.aborted) return;
          this.attempts.set(post.id, (this.attempts.get(post.id) ?? 0) + 1);
          console.warn(`[captions] ${post.id}: ${kindOf(err)}`);
        }
      }
    } while (this.again);

    if (this.waiting().length > 0 && !this.abort.signal.aborted) {
      if (this.retryTimer) clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => this.sweep(), RETRY_MS);
      this.retryTimer.unref();
    }
  }

  private waiting(): PendingPost[] {
    const rows = this.db
      .prepare(
        `SELECT id, author_id, json_extract(voice_memo_json, '$.audioUrl') AS audio_url
         FROM posts
         WHERE voice_memo_json IS NOT NULL AND COALESCE(text, '') = '' AND created_at > ?
           AND json_extract(voice_memo_json, '$.caption') IS NULL
           AND json_extract(voice_memo_json, '$.audioUrl') LIKE '/media/%'
         ORDER BY created_at`
      )
      .all(Date.now() - MAX_AGE_MS) as unknown as PendingPost[];
    return rows.filter((p) => (this.attempts.get(p.id) ?? 0) < MAX_ATTEMPTS);
  }

  private async transcribe(audioUrl: string): Promise<string> {
    const key = audioUrl.slice('/media/'.length);
    const { buffer, mimeType } = await this.storage.readMedia(key);
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(buffer)], { type: mimeType }), key);
    form.set('response_format', 'json');
    form.set('temperature', '0');
    const res = await fetch(`${this.url}/inference`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
    if (!res.ok) throw Object.assign(new Error('The speech service could not do it'), { code: `answered ${res.status}` });
    const { text } = (await res.json()) as { text?: unknown };
    if (typeof text !== 'string') throw Object.assign(new Error('The speech service sent no text'), { code: 'answered without text' });
    return cleanTranscript(text);
  }

  private save(post: PendingPost, caption: string) {
    const { changes } = this.db
      .prepare(`UPDATE posts SET voice_memo_json = json_set(voice_memo_json, '$.caption', ?) WHERE id = ?`)
      .run(caption, post.id);
    if (caption && changes > 0) {
      this.bus.publish('post.updated', { postId: post.id, authorId: post.author_id });
    }
  }
}
