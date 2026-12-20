import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { WebPushManager } from './push.ts';
import type { MediaStorageManager } from './storage.ts';
import type { LiveEventBus } from './updates.ts';
import { activeStartHour, pickPromptTime, type PromptTimingRules } from './promptTiming.ts';

/** Questions that only make sense at one time of day: first hour, and the hour they stop. */
const QUESTION_HOURS: Readonly<Record<string, readonly [number, number]>> = {
  'What does your afternoon look like unfiltered?': [12, 17],
  'What does your evening look like right this second?': [17, 24],
};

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

/** A prompt this late means the server was off when it was due. */
const MISSED_AFTER_MS = 10 * 60_000;
const SCHEDULE_KEY = 'daily_prompt_schedule_v2';

function hourFrom(value: number | string | undefined, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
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
 * - Picks one random minute each day inside the active hours, weighted so it rarely lands in work hours
 *   or near the last two days' times (see promptTiming.ts).
 * - If the server was off when the prompt was due, picks a new time, or skips the day once active hours are over.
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
  private rules: PromptTimingRules;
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

    const startHour = hourFrom(opts.startHour ?? process.env.BITS_PROMPT_START_HOUR, 8, 0, 22);
    const endHour = hourFrom(opts.endHour ?? process.env.BITS_PROMPT_END_HOUR, 22, startHour + 1, 23);
    this.rules = {
      startHour,
      endHour,
      weekendStartHour: hourFrom(process.env.BITS_PROMPT_WEEKEND_START_HOUR, Math.max(10, startHour), 0, endHour - 1),
      workStartHour: hourFrom(process.env.BITS_PROMPT_WORK_START_HOUR, 9, 0, 24),
      workEndHour: hourFrom(process.env.BITS_PROMPT_WORK_END_HOUR, 17, 0, 24),
    };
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
      .get(SCHEDULE_KEY) as { value: string } | undefined;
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
      .run(SCHEDULE_KEY, JSON.stringify(rec), Date.now());
  }

  /**
   * Plans today's single trigger minute if not already planned, or again if the server was off when it was due.
   * If a prompt was already created today (e.g. demo seed or manual admin trigger), marks today as triggered.
   */
  ensureScheduleForDate(nowMs = Date.now()): PromptScheduleRecord {
    const todayKey = localDateKey(nowMs);
    const existing = this.readSchedule();
    if (existing?.dateKey === todayKey && (existing.triggered || nowMs - existing.scheduledAt < MISSED_AFTER_MS)) {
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

    const recent = this.db
      .prepare('SELECT triggered_at FROM daily_prompts WHERE triggered_at >= ?')
      .all(dayStart.getTime() - 8 * 24 * 60 * 60_000) as { triggered_at: number }[];
    const scheduledAt = pickPromptTime({ nowMs, rules: this.rules, recent: recent.map((r) => r.triggered_at) });

    // Active hours are over: done for today, tomorrow's time is picked after midnight
    const rec: PromptScheduleRecord = {
      dateKey: todayKey,
      scheduledAt: scheduledAt ?? nowMs,
      triggered: scheduledAt === null,
    };
    this.saveSchedule(rec);
    return rec;
  }

  private pickNextQuestion(nowMs: number): string {
    const recentRows = this.db
      .prepare('SELECT question FROM daily_prompts ORDER BY triggered_at DESC LIMIT 10')
      .all() as { question: string }[];
    const recentSet = new Set(recentRows.map((r) => r.question));
    const hour = new Date(nowMs).getHours();
    const fitting = CURATED_DAILY_PROMPTS.filter((q) => {
      const [from, until] = QUESTION_HOURS[q] ?? [0, 24];
      return hour >= from && hour < until;
    });
    const fresh = fitting.filter((q) => !recentSet.has(q));
    const pool = fresh.length > 0 ? fresh : fitting;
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

    const question = this.pickNextQuestion(nowMs);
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
    const startHour = activeStartHour(nowMs, this.rules);
    const { endHour } = this.rules;
    return {
      enabled: this.enabled,
      startHour,
      endHour,
      awakeHoursLabel: `${formatHourLabel(startHour)} – ${formatHourLabel(endHour)}`,
      todayState,
    };
  }
}
