import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createBitsServer } from '../../server/app.ts';
import { pickPromptTime, type PromptTimingRules } from '../../server/promptTiming.ts';
import { CURATED_DAILY_PROMPTS } from '../../server/promptScheduler.ts';

const RULES: PromptTimingRules = {
  startHour: 8,
  endHour: 22,
  weekendStartHour: 10,
  workStartHour: 9,
  workEndHour: 17,
};
const DAY = 24 * 60 * 60_000;

/** Repeatable randomness, so these tests can never be flaky. */
function seeded(seed: number) {
  let a = seed;
  return (max: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * max);
  };
}

const at = (day: number, hour: number, minute = 0) => new Date(2027, 0, day, hour, minute).getTime();
const isWeekend = (ms: number) => [0, 6].includes(new Date(ms).getDay());
const hourOf = (ms: number) => new Date(ms).getHours() + new Date(ms).getMinutes() / 60;
const duringWork = (ms: number) => {
  const h = hourOf(ms);
  return !isWeekend(ms) && h >= 9 && h < 17 && !(h >= 12 && h < 13);
};

/** Plays out many days in a row, each one knowing the times that came before it. */
function simulate(days: number, seed = 7) {
  const random = seeded(seed);
  const times: number[] = [];
  for (let d = 1; d <= days; d++) {
    times.push(pickPromptTime({ nowMs: at(d, 0, 1), rules: RULES, recent: times.slice(-7), random })!);
  }
  return times;
}

describe('when the Daily Prompt goes off', () => {
  it('stays inside the active hours, starting later on weekends', () => {
    for (const t of simulate(2000)) {
      expect(hourOf(t)).toBeGreaterThanOrEqual(isWeekend(t) ? 10 : 8);
      expect(hourOf(t)).toBeLessThan(22);
    }
  });

  it('catches people at work sometimes, but never twice within a week', () => {
    const work = simulate(2000).filter(duringWork);

    expect(work.length).toBeGreaterThan(50);
    for (let i = 1; i < work.length; i++) {
      const daysApart = Math.round((new Date(work[i]).setHours(0, 0) - new Date(work[i - 1]).setHours(0, 0)) / DAY);
      expect(daysApart).toBeGreaterThanOrEqual(7);
    }
  });

  it('rarely lands near the time it went off the day before', () => {
    const times = simulate(2000);
    const close = times.filter((t, i) => i > 0 && Math.abs(hourOf(t) - hourOf(times[i - 1])) < 2);

    // Picking with no memory of yesterday lands this close about 27% of the time.
    expect(close.length / times.length).toBeLessThan(0.15);
  });

  it('stays unpredictable: no single hour takes more than a fifth of the days', () => {
    const perHour = new Map<number, number>();
    const times = simulate(2000);
    for (const t of times) perHour.set(Math.floor(hourOf(t)), (perHour.get(Math.floor(hourOf(t))) ?? 0) + 1);

    expect(perHour.size).toBe(14);
    expect(Math.max(...perHour.values()) / times.length).toBeLessThan(0.2);
  });

  it('only picks from what is left of the day, and gives up once active hours are over', () => {
    const random = seeded(3);
    for (let i = 0; i < 200; i++) {
      expect(pickPromptTime({ nowMs: at(5, 20, 30), rules: RULES, recent: [], random })!).toBeGreaterThan(at(5, 20, 30));
    }
    expect(pickPromptTime({ nowMs: at(5, 22, 5), rules: RULES, recent: [], random })).toBeNull();
  });

  it('still works when the host sets active hours entirely inside work hours', () => {
    const rules = { ...RULES, startHour: 10, endHour: 12 };

    const t = pickPromptTime({ nowMs: at(5, 0, 1), rules, recent: [at(4, 11)], random: seeded(1) });

    expect(hourOf(t!)).toBeGreaterThanOrEqual(10);
    expect(hourOf(t!)).toBeLessThan(12);
  });
});

describe('the running scheduler', () => {
  let dir: string;
  let srv: ReturnType<typeof createBitsServer>;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bits-prompt-'));
    srv = createBitsServer({ dataDir: dir, pushOffline: true, enablePromptScheduler: true });
    srv.promptScheduler.stop();
    srv.db.prepare('DELETE FROM settings_kv').run();
  });
  afterEach(async () => {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const firedAt = () =>
    (srv.db.prepare('SELECT triggered_at AS t FROM daily_prompts ORDER BY triggered_at').all() as { t: number }[]).map((r) => r.t);
  const addPrompt = (ms: number, question = 'Earlier question') =>
    srv.db
      .prepare('INSERT INTO daily_prompts (id, question, window_minutes, triggered_at, expires_at) VALUES (?, ?, 10, ?, ?)')
      .run(`p${ms}`, question, ms, ms + 600_000);

  it('remembers that a recent prompt landed in work hours', () => {
    addPrompt(at(5, 14)); // Tuesday, 2 PM
    for (let i = 0; i < 150; i++) {
      srv.db.prepare('DELETE FROM settings_kv').run();
      expect(duringWork(srv.promptScheduler.ensureScheduleForDate(at(6, 0, 1)).scheduledAt)).toBe(false);
    }
  });

  it('does not wake anyone when the server was off at prompt time and comes back at night', async () => {
    srv.promptScheduler.ensureScheduleForDate(at(5, 0, 1));

    expect(await srv.promptScheduler.tick(at(5, 23, 30))).toBe(false);
    expect(firedAt()).toEqual([]);
    expect(srv.promptScheduler.getPublicStatus(at(5, 23, 31)).todayState).toBe('awaiting-tomorrow');
  });

  it('picks a new time when the server was off at prompt time and comes back during active hours', async () => {
    const missed = { dateKey: '2027-01-05', scheduledAt: at(5, 8, 30), triggered: false };
    srv.promptScheduler.ensureScheduleForDate(at(5, 0, 1));
    srv.db.prepare("UPDATE settings_kv SET value = ? WHERE key LIKE 'daily_prompt_schedule%'").run(JSON.stringify(missed));

    expect(await srv.promptScheduler.tick(at(5, 13, 15))).toBe(false);
    const again = srv.promptScheduler.ensureScheduleForDate(at(5, 13, 15));
    expect(again.scheduledAt).toBeGreaterThan(at(5, 13, 15));
    expect(await srv.promptScheduler.tick(again.scheduledAt + 1000)).toBe(true);
    expect(firedAt()).toHaveLength(1);
  });

  it("still sends the day's own prompt after an admin tried one out", async () => {
    const planned = srv.promptScheduler.ensureScheduleForDate(at(5, 0, 1)).scheduledAt;
    await srv.promptScheduler.triggerNow(at(5, 0, 45), { test: true });

    expect(srv.promptScheduler.ensureScheduleForDate(at(5, 0, 46))).toMatchObject({ scheduledAt: planned, triggered: false });
    expect(await srv.promptScheduler.tick(planned + 1000)).toBe(true);
    expect(firedAt()).toEqual([at(5, 0, 45), planned + 1000]);
    expect(await srv.promptScheduler.tick(planned + 60_000)).toBe(false);
  });

  it("still sends the day's own prompt when the test came before the day was planned", async () => {
    await srv.promptScheduler.triggerNow(at(5, 0, 0), { test: true });

    const plan = srv.promptScheduler.ensureScheduleForDate(at(5, 0, 1));
    expect(plan.triggered).toBe(false);
    expect(await srv.promptScheduler.tick(plan.scheduledAt + 1000)).toBe(true);
  });

  it('counts the test button as a test', async () => {
    const admin = await request(srv.app)
      .post('/api/auth/register')
      .send({ handle: 'host', displayName: 'Host', password: 'a-long-password' })
      .expect(201);
    const before = srv.promptScheduler.ensureScheduleForDate(Date.now());

    await request(srv.app).post('/api/prompt/trigger').set('Cookie', admin.headers['set-cookie']).expect(201);

    expect(firedAt()).toHaveLength(1);
    expect(srv.promptScheduler.ensureScheduleForDate(Date.now())).toEqual(before);
  });

  it('asks questions about the start or end of the day only then', async () => {
    const asked = async (hour: number) => {
      const questions = new Set<string>();
      for (let i = 0; i < 600; i++) {
        srv.db.prepare('DELETE FROM daily_prompts').run();
        questions.add((await srv.promptScheduler.triggerNow(at(5, hour))).question);
      }
      return [...questions].join(' ');
    };

    expect(await asked(9)).toMatch(/nervous about today/);
    expect(await asked(9)).not.toMatch(/tonight/);
    expect(await asked(14)).not.toMatch(/nervous about today|tonight/);
    expect(await asked(19)).toMatch(/tonight/);
    expect(await asked(19)).not.toMatch(/nervous about today/);
  });

  it('does not repeat a question for 30 days', async () => {
    const asked: string[] = [];
    for (let day = 0; day < 90; day++) {
      const { question } = await srv.promptScheduler.triggerNow(at(5, 19) + day * 24 * 3_600_000);
      expect(asked.slice(-30)).not.toContain(question);
      asked.push(question);
    }
  });
});

describe('the Daily Prompt questions', () => {
  it('are fifty different ones', () => {
    expect(CURATED_DAILY_PROMPTS).toHaveLength(50);
    expect(new Set(CURATED_DAILY_PROMPTS.map((q) => q.toLowerCase())).size).toBe(50);
  });

  it.each([...CURATED_DAILY_PROMPTS])('"%s" is one short question without a dash', (q) => {
    expect(q).toMatch(/^[^.?!:;]+\?$/);
    expect(q).not.toMatch(/[\u2012-\u2015]| - |--/);
    expect(q.length).toBeLessThanOrEqual(42);
  });

  it.each([...CURATED_DAILY_PROMPTS])('"%s" leaves out what the ten minutes already imply', (q) => {
    expect(q).not.toMatch(/\b(show|you doing|up to)\b/i);
  });

  it.each([...CURATED_DAILY_PROMPTS])('"%s" is about the present, so a photo can answer it too', (q) => {
    expect(q).not.toMatch(/\b(did|didn't|last|was|were|been|got|made|had|have you|lately|ago|yesterday)\b/i);
  });
});
