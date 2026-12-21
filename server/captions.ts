import type { DatabaseSync } from 'node:sqlite';
import { kindOf } from './errorLog.ts';
import type { MediaStorageManager } from './storage.ts';
import { startOf } from './textLimits.ts';
import type { LiveEventBus } from './updates.ts';

const RETRY_MS = 60_000;
const MAX_ATTEMPTS = 5;
const MAX_AGE_MS = 7 * 24 * 60 * 60_000;
/** A minute of speech takes ~1s on NVIDIA GPU or ~20s on CPU. */
const REQUEST_TIMEOUT_MS = 180_000;
/** More than anybody says in the minute a recording can last. */
const MAX_CAPTION_LENGTH = 2000;
/** Max characters in a single 1–2 line subtitle cue on a phone screen. */
const MAX_CUE_CHARS = 76;
const MAX_SUBTITLE_CUES = 120;
const MAX_SUBTITLE_TOTAL_CHARS = 4000;
/** Wait until the server has been quiet before starting background video transcription. */
const DEFAULT_VIDEO_IDLE_DELAY_MS = 4_000;
/** Short pause between consecutive video subtitle jobs so resources stay open for live traffic. */
const DEFAULT_VIDEO_GAP_MS = 1_500;

export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

interface PendingVoicePost {
  kind: 'voice';
  id: string;
  author_id: string;
  audio_url: string;
}

interface PendingVideoPost {
  kind: 'video';
  id: string;
  author_id: string;
  video_url: string;
  duration_sec: number | null;
}

type PendingJob = PendingVoicePost | PendingVideoPost;

/** Keeps the words. Drops sound notes such as "[BLANK_AUDIO]" or "(wind blowing)". */
export function cleanTranscript(raw: string): string {
  const text = raw
    .replace(/\[[^\]]*\]|\([^)]*\)|[♪♫*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return /[\p{L}\p{N}]/u.test(text) ? startOf(text, MAX_CAPTION_LENGTH) : '';
}

function roundTime(sec: number): number {
  return Math.max(0, Math.round(sec * 100) / 100);
}

/** Splits an overly long subtitle line into compact 1–2 line pieces at natural boundaries. */
function splitLongCueText(text: string, maxChars = MAX_CUE_CHARS): string[] {
  if (text.length <= maxChars) return [text];
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > maxChars) {
    const slice = rest.slice(0, maxChars + 1);
    // Prefer a sentence or clause pause in the second half of the line
    let cut = -1;
    const minBreak = Math.floor(maxChars * 0.42);
    for (const sep of ['. ', '? ', '! ', '; ', ', ']) {
      const idx = slice.lastIndexOf(sep);
      if (idx >= minBreak) {
        cut = Math.max(cut, idx + 1);
      }
    }
    if (cut < 0) {
      const spaceIdx = slice.lastIndexOf(' ');
      cut = spaceIdx >= Math.floor(maxChars * 0.3) ? spaceIdx : maxChars;
    }
    const head = rest.slice(0, cut).trim();
    if (head) parts.push(head);
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

function extractTimeBounds(seg: Record<string, unknown>): { start: number; end: number } | null {
  if (typeof seg.start === 'number' && typeof seg.end === 'number' && Number.isFinite(seg.start) && Number.isFinite(seg.end)) {
    return { start: Math.max(0, seg.start), end: Math.max(0, seg.end) };
  }
  if (typeof seg.t0 === 'number' && typeof seg.t1 === 'number' && Number.isFinite(seg.t0) && Number.isFinite(seg.t1)) {
    return { start: Math.max(0, seg.t0 / 100), end: Math.max(0, seg.t1 / 100) };
  }
  const offsets = seg.offsets as { from?: unknown; to?: unknown } | undefined;
  if (offsets && typeof offsets.from === 'number' && typeof offsets.to === 'number') {
    return { start: Math.max(0, offsets.from / 1000), end: Math.max(0, offsets.to / 1000) };
  }
  return null;
}

/**
 * Turns a whisper-server `verbose_json` (or fallback `json`) payload into compact,
 * phone-sized, monotonically ordered subtitle cues.
 */
export function parseVideoSubtitles(payload: unknown, fallbackDurationSec?: number | null): SubtitleCue[] {
  if (!payload || typeof payload !== 'object') return [];
  const data = payload as Record<string, unknown>;
  const rawSegments = Array.isArray(data.segments)
    ? data.segments
    : Array.isArray(data.transcription)
      ? data.transcription
      : null;

  const rawCues: SubtitleCue[] = [];

  if (rawSegments && rawSegments.length > 0) {
    for (const item of rawSegments) {
      if (!item || typeof item !== 'object') continue;
      const seg = item as Record<string, unknown>;
      if (typeof seg.text !== 'string') continue;
      const cleaned = cleanTranscript(seg.text);
      if (!cleaned) continue;

      const bounds = extractTimeBounds(seg);
      const start = bounds ? bounds.start : rawCues.length > 0 ? rawCues[rawCues.length - 1].end : 0;
      const minDur = Math.max(0.8, cleaned.length / 16);
      const end = bounds && bounds.end > start ? bounds.end : start + minDur;
      const chunks = splitLongCueText(cleaned);

      if (chunks.length === 1) {
        rawCues.push({ start, end, text: chunks[0] });
      } else {
        const totalChars = chunks.reduce((sum, c) => sum + c.length, 0) || 1;
        const span = Math.max(end - start, chunks.length * 0.6);
        let cursor = start;
        for (let i = 0; i < chunks.length; i++) {
          const share = (chunks[i].length / totalChars) * span;
          const next = i === chunks.length - 1 ? Math.max(end, cursor + 0.4) : cursor + share;
          rawCues.push({ start: cursor, end: next, text: chunks[i] });
          cursor = next;
        }
      }
    }
  } else if (typeof data.text === 'string') {
    const cleaned = cleanTranscript(data.text);
    if (cleaned) {
      const chunks = splitLongCueText(cleaned);
      const totalDur =
        typeof fallbackDurationSec === 'number' && fallbackDurationSec > 0
          ? fallbackDurationSec
          : Math.max(2, cleaned.length / 14);
      const totalChars = chunks.reduce((sum, c) => sum + c.length, 0) || 1;
      let cursor = 0;
      for (let i = 0; i < chunks.length; i++) {
        const share = (chunks[i].length / totalChars) * totalDur;
        const next = i === chunks.length - 1 ? totalDur : cursor + share;
        rawCues.push({ start: cursor, end: next, text: chunks[i] });
        cursor = next;
      }
    }
  }

  rawCues.sort((a, b) => a.start - b.start);

  const normalized: SubtitleCue[] = [];
  let charBudget = 0;
  for (const cue of rawCues) {
    if (normalized.length >= MAX_SUBTITLE_CUES) break;
    if (charBudget + cue.text.length > MAX_SUBTITLE_TOTAL_CHARS) break;
    const prevEnd = normalized.length > 0 ? normalized[normalized.length - 1].end : 0;
    const start = roundTime(Math.max(cue.start, prevEnd));
    const end = roundTime(Math.max(cue.end, start + 0.35));
    normalized.push({ start, end, text: cue.text });
    charBudget += cue.text.length;
  }

  return normalized;
}

export interface CaptionWriterOptions {
  db: DatabaseSync;
  storage: MediaStorageManager;
  bus: LiveEventBus;
  url?: string;
  /** True while uploads or interactive requests are active; video jobs wait for calm windows. */
  isBusy?: () => boolean;
  /** Quiet window (ms) required before starting a background video subtitle job. */
  videoIdleDelayMs?: number;
  /** Pause (ms) between consecutive video subtitle jobs so resources stay fluid. */
  videoGapMs?: number;
}

/**
 * Generates speech-to-text captions for voice-only Talk posts and faint timed subtitles for videos,
 * using a local whisper.cpp server on the same host (docker/captions.sh; CUDA GPU supported via
 * docker-compose.gpu.yml). Posts publish immediately; voice captions run promptly and video subtitles
 * process lazily in the background as resources open up.
 *
 * The database is the durable to-do list:
 * - Voice-only Talks with `voice_memo_json.$.caption IS NULL` are waiting (`""` = nobody spoke).
 * - Videos / video replies with `subtitles_json IS NULL` are waiting (`"[]"` = nobody spoke).
 */
export class CaptionWriter {
  private readonly db: DatabaseSync;
  private readonly storage: MediaStorageManager;
  private readonly bus: LiveEventBus;
  private readonly url?: string;
  private readonly isBusy: () => boolean;
  private readonly videoIdleDelayMs: number;
  private readonly videoGapMs: number;
  private readonly attempts = new Map<string, number>();
  private readonly abort = new AbortController();
  private running: Promise<void> | null = null;
  private again = false;
  private retryTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private lastActivityAt = 0;

  constructor(opts: CaptionWriterOptions) {
    this.db = opts.db;
    this.storage = opts.storage;
    this.bus = opts.bus;
    this.url = opts.url?.trim().replace(/\/+$/, '') || undefined;
    this.isBusy = opts.isBusy ?? (() => false);
    this.videoIdleDelayMs = opts.videoIdleDelayMs ?? (process.env.VITEST ? 0 : DEFAULT_VIDEO_IDLE_DELAY_MS);
    this.videoGapMs = opts.videoGapMs ?? (process.env.VITEST ? 0 : DEFAULT_VIDEO_GAP_MS);
  }

  /** Whether there is a speech service at all. It may still be down for a while. */
  get isSetUp(): boolean {
    return this.url !== undefined;
  }

  /** Notes interactive server traffic so background video jobs defer until resources open up. */
  noteActivity() {
    if (!this.url || this.abort.signal.aborted) return;
    this.lastActivityAt = Date.now();
    // If a video job was waiting for idle, push its timer gently forward
    if (this.idleTimer && this.videoIdleDelayMs > 0) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
      this.scheduleIdleCheck(this.videoIdleDelayMs);
    }
  }

  /** Captions waiting voice posts promptly and video posts lazily when the server is calm. */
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

  /** Resolves once the currently active background pass finishes. */
  async idle() {
    while (this.running) await this.running;
  }

  async stop() {
    this.abort.abort();
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    await this.idle();
  }

  private scheduleIdleCheck(delayMs: number) {
    if (this.abort.signal.aborted) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      this.sweep();
    }, Math.max(25, delayMs));
    this.idleTimer.unref();
  }

  private videoWaitRemainingMs(): number {
    if (this.videoIdleDelayMs <= 0 && !this.isBusy()) return 0;
    if (this.isBusy()) return Math.max(50, this.videoIdleDelayMs || 250);
    if (this.lastActivityAt <= 0) return 0;
    const elapsed = Date.now() - this.lastActivityAt;
    return elapsed >= this.videoIdleDelayMs ? 0 : this.videoIdleDelayMs - elapsed;
  }

  private async run() {
    let deferredVideoMs = 0;

    do {
      this.again = false;
      deferredVideoMs = 0;

      // 1. Voice-only Talk posts go first (tiny audio files, quick turnaround)
      for (const job of this.waitingVoice()) {
        if (this.abort.signal.aborted) return;
        await this.processJob(job);
      }

      // 2. Videos process lazily in the background when the server has breathing room
      const pendingVideos = this.waitingVideos();
      for (let i = 0; i < pendingVideos.length; i++) {
        if (this.abort.signal.aborted) return;
        // If a new voice memo arrived mid-queue, prioritize it first
        if (this.waitingVoice().length > 0) {
          this.again = true;
          break;
        }
        const waitMs = this.videoWaitRemainingMs();
        if (waitMs > 0) {
          deferredVideoMs = waitMs;
          break;
        }
        await this.processJob(pendingVideos[i]);

        // Breathe briefly between consecutive videos so live requests always take priority
        if (i < pendingVideos.length - 1 && this.videoGapMs > 0 && !this.abort.signal.aborted) {
          deferredVideoMs = this.videoGapMs;
          break;
        }
      }
    } while (this.again);

    if (this.abort.signal.aborted) return;

    if (deferredVideoMs > 0) {
      this.scheduleIdleCheck(deferredVideoMs);
      return;
    }

    if (this.waitingVoice().length > 0 || this.waitingVideos().length > 0) {
      if (this.retryTimer) clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.sweep();
      }, RETRY_MS);
      this.retryTimer.unref();
    }
  }

  private async processJob(job: PendingJob) {
    try {
      if (job.kind === 'voice') {
        const caption = await this.transcribeVoice(job.audio_url);
        this.saveVoiceCaption(job, caption);
      } else {
        const cues = await this.transcribeVideo(job.video_url, job.duration_sec);
        this.saveVideoSubtitles(job, cues);
      }
      this.attempts.delete(job.id);
    } catch (err) {
      if (this.abort.signal.aborted) return;
      this.attempts.set(job.id, (this.attempts.get(job.id) ?? 0) + 1);
      console.warn(`[captions] ${job.id}: ${kindOf(err)}`);
    }
  }

  private waitingVoice(): PendingVoicePost[] {
    const rows = this.db
      .prepare(
        `SELECT id, author_id, json_extract(voice_memo_json, '$.audioUrl') AS audio_url
         FROM posts
         WHERE voice_memo_json IS NOT NULL AND COALESCE(text, '') = '' AND created_at > ?
           AND json_extract(voice_memo_json, '$.caption') IS NULL
           AND json_extract(voice_memo_json, '$.audioUrl') LIKE '/media/%'
         ORDER BY created_at`
      )
      .all(Date.now() - MAX_AGE_MS) as Array<{ id: string; author_id: string; audio_url: string }>;
    return rows
      .filter((p) => (this.attempts.get(p.id) ?? 0) < MAX_ATTEMPTS)
      .map((p) => ({ kind: 'voice' as const, ...p }));
  }

  private waitingVideos(): PendingVideoPost[] {
    const rows = this.db
      .prepare(
        `SELECT id, author_id, video_url, duration_sec
         FROM posts
         WHERE type IN ('video', 'video-reply')
           AND video_url LIKE '/media/%'
           AND subtitles_json IS NULL
           AND created_at > ?
         ORDER BY created_at DESC`
      )
      .all(Date.now() - MAX_AGE_MS) as Array<{
        id: string;
        author_id: string;
        video_url: string;
        duration_sec: number | null;
      }>;
    return rows
      .filter((p) => (this.attempts.get(p.id) ?? 0) < MAX_ATTEMPTS)
      .map((p) => ({ kind: 'video' as const, ...p }));
  }

  private async callWhisper(mediaUrl: string, responseFormat: 'json' | 'verbose_json'): Promise<unknown> {
    const key = mediaUrl.slice('/media/'.length);
    const { buffer, mimeType } = await this.storage.readMedia(key);
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(buffer)], { type: mimeType }), key);
    form.set('response_format', responseFormat);
    form.set('temperature', '0');
    const res = await fetch(`${this.url}/inference`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
    if (!res.ok) throw Object.assign(new Error('The speech service could not do it'), { code: `answered ${res.status}` });
    return res.json();
  }

  private async transcribeVoice(audioUrl: string): Promise<string> {
    const body = (await this.callWhisper(audioUrl, 'json')) as { text?: unknown };
    if (typeof body?.text !== 'string') {
      throw Object.assign(new Error('The speech service sent no text'), { code: 'answered without text' });
    }
    return cleanTranscript(body.text);
  }

  private async transcribeVideo(videoUrl: string, durationSec: number | null): Promise<SubtitleCue[]> {
    const body = await this.callWhisper(videoUrl, 'verbose_json');
    if (!body || typeof body !== 'object') {
      throw Object.assign(new Error('The speech service sent no subtitles'), { code: 'answered without subtitles' });
    }
    const obj = body as Record<string, unknown>;
    if (!Array.isArray(obj.segments) && !Array.isArray(obj.transcription) && typeof obj.text !== 'string') {
      throw Object.assign(new Error('The speech service sent no text'), { code: 'answered without text' });
    }
    return parseVideoSubtitles(body, durationSec);
  }

  private saveVoiceCaption(post: PendingVoicePost, caption: string) {
    const { changes } = this.db
      .prepare(`UPDATE posts SET voice_memo_json = json_set(voice_memo_json, '$.caption', ?) WHERE id = ?`)
      .run(caption, post.id);
    if (caption && changes > 0) {
      this.bus.publish('post.updated', { postId: post.id, authorId: post.author_id });
    }
  }

  private saveVideoSubtitles(post: PendingVideoPost, cues: SubtitleCue[]) {
    const { changes } = this.db
      .prepare('UPDATE posts SET subtitles_json = ? WHERE id = ?')
      .run(JSON.stringify(cues), post.id);
    if (cues.length > 0 && changes > 0) {
      this.bus.publish('post.updated', { postId: post.id, authorId: post.author_id });
    }
  }
}
