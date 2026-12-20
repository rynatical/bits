import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { WebPushManager } from './push.ts';
import type { MediaStorageManager } from './storage.ts';
import type { LiveEventBus } from './updates.ts';

export const CURATED_DAILY_PROMPTS: readonly string[] = [
  "What's sitting right in front of you?",
  'Show the view from where you are right now.',
  'What does your evening look like right this second?',
  'One ordinary thing that made today better.',
  'Show what you are drinking or eating right now.',
  'Look up from your screen — what do you see?',
  'Your current workspace, couch, or table.',
  'Step outside or near a window — what is the sky doing?',
  'Something within arm’s reach that you use every day.',
  'A quiet corner of your day right now.',
  'Who or what is keeping you company today?',
  'Show the shoes or floor beneath your feet.',
  'Something in motion around you right now.',
  'The light in the room you are sitting in.',
  'What does your afternoon look like unfiltered?',
  'Show the last thing you picked up before your phone.',
  'A detail from your day nobody else has seen yet.',
  'Show the nearest door, window, or street.',
  'What is playing, cooking, or happening nearby?',
  'Capture the exact vibe of this ten-minute window.',
];

export interface PromptScheduleRecord {
  dateKey: string; // YYYY-MM-DD in server local time
  scheduledAt: number;
  triggered: boolean;
  promptId?: string;
}

export interface PromptSchedulerPublicStatus {
  enabled: boolean;
  startHour: number;
  endHour: number;
  awakeHoursLabel: string;
  todayState: 'scheduled' | 'triggered' | 'awaiting-tomorrow';
}

function localDateKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatHourLabel(hour24: number): string {
  const normalized = ((hour24 % 24) + 24) % 24;
  const suffix = normalized >= 12 ? 'PM' : 'AM';
  const h12 = normalized % 12 === 0 ? 12 : normalized % 12;
  return `${h12} ${suffix}`;
}

/**
 * Automatic Random Awake-Hours Daily Prompt Scheduler:
 * - Picks one cryptographically random minute each day inside [startHour, endHour] (default 8 AM – 10 PM).
 * - Persists the daily slot in SQLite `settings_kv` so Docker/host restarts NEVER double-fire or skip a day.
 * - Never exposes the scheduled timestamp or upcoming question in advance!
 * - On trigger: deletes previous ephemeral visual replies (+ disk files), creates a fresh 10-minute prompt,
 *   fans out `"Time to share a bit of yourself — 10 minutes left"` Web Push in batches, and emits `prompt.triggered`.
 */
export class DailyPromptScheduler {
  private db: DatabaseSync;
  private push: WebPushManager;
  private storage: MediaStorageManager;
  private bus: LiveEventBus;
  private enabled: boolean;
  private startHour: number;
  private endHour: number;
  private timer: NodeJS.Timeout | null = null;
  private triggering = false;

  constructor(opts: {
    db: DatabaseSync;
    push: WebPushManager;
    storage: MediaStorageManager;
    bus: LiveEventBus;
    enabled?: boolean;
    startHour?: number;
    endHour?: number;
  }) {
    this.db = opts.db;
    this.push = opts.push;
    this.storage = opts.storage;
    this.bus = opts.bus;
    this.enabled = opts.enabled ?? process.env.BITS_PROMPT_ENABLED !== '0';

    const rawStart = opts.startHour ?? Number.parseInt(process.env.BITS_PROMPT_START_HOUR ?? '8', 10);
    const rawEnd = opts.endHour ?? Number.parseInt(process.env.BITS_PROMPT_END_HOUR ?? '22', 10);
    this.startHour = Number.isFinite(rawStart) ? Math.max(0, Math.min(22, rawStart)) : 8;
    this.endHour = Number.isFinite(rawEnd) ? Math.max(this.startHour + 1, Math.min(23, rawEnd)) : 22;
  }

  start() {
    if (!this.enabled || this.timer) return;
    // Ensure today's schedule row is planned immediately on boot
    this.ensureScheduleForDate(Date.now());
    this.timer = setInterval(() => {
      void this.tick();
    }, 30_000);
    this.timer.unref();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private readSchedule(): PromptScheduleRecord | null {
    const row = this.db
      .prepare('SELECT value FROM settings_kv WHERE key = ?')
      .get('daily_prompt_schedule_v1') as { value: string } | undefined;
    if (!row?.value) return null;
    try {
      return JSON.parse(row.value) as PromptScheduleRecord;
    } catch {
      return null;
    }
  }

  private saveSchedule(rec: PromptScheduleRecord) {
    this.db
      .prepare(
        `INSERT INTO settings_kv (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run('daily_prompt_schedule_v1', JSON.stringify(rec), Date.now());
  }

  /**
   * Plans today's single random trigger minute inside [startHour, endHour] if not already planned.
   * If a prompt was already created today (e.g. demo seed or manual admin trigger), marks today as triggered.
   */
  ensureScheduleForDate(nowMs = Date.now()): PromptScheduleRecord {
    const todayKey = localDateKey(nowMs);
    const existing = this.readSchedule();
    if (existing && existing.dateKey === todayKey) {
      return existing;
    }

    // Check if a prompt already fired today so restarts don't double-fire
    const dayStart = new Date(nowMs);
    dayStart.setHours(0, 0, 0, 0);
    const alreadyToday = this.db
      .prepare('SELECT id, triggered_at FROM daily_prompts WHERE triggered_at >= ? ORDER BY triggered_at DESC LIMIT 1')
      .get(dayStart.getTime()) as { id: string; triggered_at: number } | undefined;

    if (alreadyToday) {
      const rec: PromptScheduleRecord = {
        dateKey: todayKey,
        scheduledAt: alreadyToday.triggered_at,
        triggered: true,
        promptId: alreadyToday.id,
      };
      this.saveSchedule(rec);
      return rec;
    }

    const windowStart = new Date(nowMs);
    windowStart.setHours(this.startHour, 0, 0, 0);
    const windowEnd = new Date(nowMs);
    windowEnd.setHours(this.endHour, 0, 0, 0);

    // If booted mid-window, pick a random time between now + 2min and windowEnd
    const earliest = Math.max(windowStart.getTime(), nowMs + 2 * 60_000);
    const latest = windowEnd.getTime();

    let scheduledAt: number;
    let triggered = false;
    if (earliest >= latest) {
      // Past today's awake hours -> mark done for today; tomorrow's slot will be picked after midnight
      scheduledAt = latest;
      triggered = true;
    } else {
      const spanMin = Math.max(1, Math.floor((latest - earliest) / 60_000));
      const offsetMin = crypto.randomInt(0, spanMin);
      scheduledAt = earliest + offsetMin * 60_000;
    }

    const rec: PromptScheduleRecord = { dateKey: todayKey, scheduledAt, triggered };
    this.saveSchedule(rec);
    return rec;
  }

  private pickNextQuestion(): string {
    const recentRows = this.db
      .prepare('SELECT question FROM daily_prompts ORDER BY triggered_at DESC LIMIT 10')
      .all() as { question: string }[];
    const recentSet = new Set(recentRows.map((r) => r.question));
    const candidates = CURATED_DAILY_PROMPTS.filter((q) => !recentSet.has(q));
    const pool = candidates.length > 0 ? candidates : CURATED_DAILY_PROMPTS;
    return pool[crypto.randomInt(0, pool.length)];
  }

  /**
   * Triggers a fresh 10-minute Daily Prompt immediately, deletes previous ephemeral visual replies + media,
   * fans out the generic push notification (never revealing the question!), and emits `prompt.triggered`.
   */
  async triggerNow(nowMs = Date.now()): Promise<{ id: string; secondsRemaining: number; question: string }> {
    const oldReplyUrls = this.db
      .prepare('SELECT media_url, video_url FROM prompt_visual_replies')
      .all() as Array<{ media_url: string; video_url: string | null }>;
    this.db.prepare('DELETE FROM prompt_visual_replies').run();

    for (const r of oldReplyUrls) {
      for (const u of [r.media_url, r.video_url]) {
        if (u?.startsWith('/media/')) {
          const key = u.slice('/media/'.length);
          this.db.prepare('DELETE FROM media_objects WHERE media_key = ?').run(key);
          void this.storage.deleteMedia(key);
        }
      }
    }

    const question = this.pickNextQuestion();
    const id = `prompt_${crypto.randomBytes(6).toString('hex')}`;
    const expiresAt = nowMs + 10 * 60_000;

    this.db
      .prepare(
        'INSERT INTO daily_prompts (id, question, window_minutes, triggered_at, expires_at) VALUES (?, ?, 10, ?, ?)'
      )
      .run(id, question, nowMs, expiresAt);

    this.saveSchedule({
      dateKey: localDateKey(nowMs),
      scheduledAt: nowMs,
      triggered: true,
      promptId: id,
    });

    // Strictly NEVER reveal the prompt question in the push notification!
    const allUsers = this.db.prepare('SELECT id FROM users').all() as { id: string }[];
    for (let i = 0; i < allUsers.length; i += 8) {
      const batch = allUsers.slice(i, i + 8);
      await Promise.allSettled(
        batch.map((u) =>
          this.push.notifyUser({
            userId: u.id,
            kind: 'daily_prompt',
            title: 'bits',
            body: 'Time to share a bit of yourself — 10 minutes left',
            url: '/',
            urgent: true,
          })
        )
      );
    }

    this.bus.publish('prompt.triggered', { promptId: id });
    return { id, secondsRemaining: 600, question };
  }

  /**
   * Called every 30s by the background timer (and directly testable in TDD!).
   */
  async tick(nowMs = Date.now()): Promise<boolean> {
    if (!this.enabled || this.triggering) return false;
    const rec = this.ensureScheduleForDate(nowMs);
    if (rec.triggered || nowMs < rec.scheduledAt) return false;

    this.triggering = true;
    try {
      await this.triggerNow(nowMs);
      return true;
    } finally {
      this.triggering = false;
    }
  }

  getPublicStatus(nowMs = Date.now()): PromptSchedulerPublicStatus {
    const rec = this.ensureScheduleForDate(nowMs);
    const todayState = !rec.triggered
      ? 'scheduled'
      : rec.promptId
        ? 'triggered'
        : 'awaiting-tomorrow';
    return {
      enabled: this.enabled,
      startHour: this.startHour,
      endHour: this.endHour,
      awakeHoursLabel: `${formatHourLabel(this.startHour)} – ${formatHourLabel(this.endHour)}`,
      todayState,
    };
  }
}
