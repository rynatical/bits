import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { WebPushManager } from './push.ts';
import { deleteWithMedia, mediaOf } from './deletion.ts';
import type { MediaStorageManager } from './storage.ts';
import type { LiveEventBus } from './updates.ts';
import { activeStartHour, pickPromptTime, type PromptTimingRules } from './promptTiming.ts';

/** Questions that only make sense at one time of day: first hour, and the hour they stop. */
const QUESTION_HOURS: Readonly<Record<string, readonly [number, number]>> = {
  'What are you nervous about today?': [0, 12],
  "What's keeping you up tonight?": [17, 24],
};

/** A question comes back after this many other prompts at the earliest. */
const PROMPTS_BEFORE_REPEAT = 30;

/**
 * Short, and about the present, so that a photo can answer them as well as a video. They don't say
 * "show what you are doing": the ten minutes already imply that.
 */
export const CURATED_DAILY_PROMPTS: readonly string[] = [
  // Honest
  'How are you, really?',
  'What are you avoiding?',
  'What are you pretending is fine?',
  'Who do you miss?',
  'What do you need right now?',
  'What feels heavy today?',
  'What are you proud of?',
  'Who should you text back?',
  'What are you scared of?',
  'What feels like home?',
  'What are you overthinking?',
  'What do people get wrong about you?',
  'What are you holding on to?',
  'What do you keep putting off?',
  'Are you actually happy?',
  'What do you wish someone asked you?',
  'What do you want more than you admit?',
  'Do you feel like yourself today?',
  'Where would you rather be?',
  "What's quietly making you happy?",
  'What are you tired of?',
  'What are you afraid to start?',
  'What calms you down?',
  'Who makes you feel safe?',
  'What would you never post?',
  "What can't you stop thinking about?",
  'What are you looking forward to?',
  'What are you still waiting for?',
  'Who do you want to make proud?',
  'What are you nervous about today?',
  "What's keeping you up tonight?",
  // To talk about
  'How does this weather make you feel?',
  'What is the sky doing to your mood?',
  'What song feels like you right now?',
  "What's your hot take today?",
  "What's overrated right now?",
  'What deserves more hype?',
  'What are you obsessed with right now?',
  'What could you talk about for an hour?',
  'What small thing makes life better?',
  "What's beautiful around you?",
  "What's oddly interesting near you?",
  'What makes no sense to you?',
  'What would you change about the world?',
  'What does a good life look like?',
  'Is your phone good for you?',
  "What do you believe that others don't?",
  'What are you curious about right now?',
  'Does money make people happy?',
  'Can you be too honest?',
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

export interface PromptRow {
  id: string;
  question: string;
  window_minutes: number;
  triggered_at: number;
  expires_at: number;
}

/** The latest prompt. Only this one has answers: those of earlier ones went when it started. */
export function currentPrompt(db: DatabaseSync): PromptRow | undefined {
  return db.prepare('SELECT * FROM daily_prompts ORDER BY triggered_at DESC, rowid DESC LIMIT 1').get() as
    | PromptRow
    | undefined;
}

/** While the 10 minutes run, what friends answered is only for people who have answered themselves. */
export function isPromptLockedFor(db: DatabaseSync, userId: string): boolean {
  const prompt = currentPrompt(db);
  if (!prompt || Date.now() >= prompt.expires_at) return false;
  return !db.prepare('SELECT 1 FROM prompt_responses WHERE prompt_id = ? AND author_id = ?').get(prompt.id, userId);
}

/** Whether this file is in a prompt answer or a reply to one, and not in something else its owner shared. */
export function isOnlyInPrompt(db: DatabaseSync, mediaKey: string, ownerId: string): boolean {
  const isIn = (table: Parameters<typeof mediaOf>[1]) => mediaOf(db, table, 'author_id = ?', ownerId).includes(mediaKey);
  return (isIn('prompt_responses') || isIn('prompt_visual_replies')) && !isIn('posts') && !isIn('comments');
}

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
 * - On trigger: creates a fresh 10-minute prompt, deletes the answers to the earlier ones with their replies and files,
 *   emits `prompt.triggered`, and fans out `"Time to share a bit of yourself."` Web Push in batches (TTL = window left).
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
   * If a prompt was already created today (e.g. demo seed), marks today as triggered.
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
      .prepare('SELECT question FROM daily_prompts ORDER BY triggered_at DESC LIMIT ?')
      .all(PROMPTS_BEFORE_REPEAT) as { question: string }[];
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
   * Keeps the promise "Deleted when the next prompt drops": the answers to every other prompt go, with
   * the replies to them and their files. `alongWith` happens in the same step, or neither does.
   */
  private async deleteAnswersExcept(promptId: string, alongWith: () => void = () => {}) {
    const files = [
      ...mediaOf(this.db, 'prompt_responses', 'prompt_id <> ?', promptId),
      ...mediaOf(
        this.db,
        'prompt_visual_replies',
        'response_id IN (SELECT id FROM prompt_responses WHERE prompt_id <> ?)',
        promptId
      ),
    ];
    await deleteWithMedia(this.db, this.storage, files, () => {
      alongWith();
      this.db.prepare('DELETE FROM prompt_responses WHERE prompt_id <> ?').run(promptId); // the replies go with them
    });
  }

  /** Earlier versions kept the answers to earlier prompts. */
  async deleteEarlierAnswers() {
    const current = currentPrompt(this.db);
    if (current) await this.deleteAnswersExcept(current.id);
  }

  /**
   * Triggers a fresh 10-minute Daily Prompt immediately, deletes the answers to the earlier ones, emits
   * `prompt.triggered`, and fans out the generic push notification (never revealing the question!).
   * A test leaves the day's own prompt as planned.
   */
  async triggerNow(
    nowMs = Date.now(),
    opts: { test?: boolean } = {}
  ): Promise<{ id: string; secondsRemaining: number; question: string }> {
    if (opts.test) this.ensureScheduleForDate(nowMs);

    const question = this.pickNextQuestion(nowMs);
    const id = `prompt_${crypto.randomBytes(6).toString('hex')}`;
    const expiresAt = nowMs + 10 * 60_000;
    await this.deleteAnswersExcept(id, () => {
      this.db
        .prepare(
          'INSERT INTO daily_prompts (id, question, window_minutes, triggered_at, expires_at) VALUES (?, ?, 10, ?, ?)'
        )
        .run(id, question, nowMs, expiresAt);
      if (!opts.test) {
        this.saveSchedule({ dateKey: localDateKey(nowMs), scheduledAt: nowMs, triggered: true, promptId: id });
      }
    });
    this.bus.publish('prompt.triggered', { promptId: id }); // the 10 minutes run: do not wait for the phones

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
            body: 'Time to share a bit of yourself.',
            url: '/',
            urgent: true,
            until: expiresAt,
          })
        )
      );
    }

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
