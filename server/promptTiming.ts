import crypto from 'node:crypto';

export interface PromptTimingRules {
  /** Active hours, server local time. A prompt never goes off outside them. */
  startHour: number;
  endHour: number;
  /** Saturdays and Sundays start at this hour instead. */
  weekendStartHour: number;
  /** Monday to Friday work hours. Set both to the same hour to switch this off. */
  workStartHour: number;
  workEndHour: number;
}

const MINUTE = 60_000;
const LUNCH_HOUR = 12;
/** At most one prompt during work hours in any seven days. */
const WORK_REST_DAYS = 7;

/** How likely a minute is compared with a normal one (100). */
const NORMAL = 100;
const BEFORE_WORK = 50;
const AT_WORK = 15;
const NEAR_YESTERDAY = 0.1;
const NEAR_DAY_BEFORE = 0.4;
const NEAR_MINUTES = 120;

const minuteOfDay = (d: Date) => d.getHours() * 60 + d.getMinutes();
const isWeekend = (d: Date) => d.getDay() === 0 || d.getDay() === 6;

function daysBetween(earlier: number, later: number): number {
  const a = new Date(earlier).setHours(0, 0, 0, 0);
  const b = new Date(later).setHours(0, 0, 0, 0);
  return Math.round((b - a) / (24 * 60 * MINUTE));
}

export function activeStartHour(ms: number, rules: PromptTimingRules): number {
  return isWeekend(new Date(ms)) ? rules.weekendStartHour : rules.startHour;
}

function isWorkTime(d: Date, rules: PromptTimingRules): boolean {
  const hour = d.getHours();
  return !isWeekend(d) && hour >= rules.workStartHour && hour < rules.workEndHour && hour !== LUNCH_HOUR;
}

/**
 * Picks when the next Daily Prompt goes off: a weighted random draw over every minute left in
 * today's active hours. Evenings, lunch and weekends are likely, work hours are rare and happen at
 * most once in seven days, and times close to the last two days' prompts are unlikely.
 * Returns null once today's active hours are over.
 */
export function pickPromptTime(opts: {
  nowMs: number;
  rules: PromptTimingRules;
  /** When earlier prompts went off, in any order. */
  recent: number[];
  /** Returns a whole number from 0 up to, not including, max. */
  random?: (max: number) => number;
}): number | null {
  const { nowMs, rules, recent } = opts;
  const random = opts.random ?? ((max: number) => crypto.randomInt(max));

  const start = new Date(nowMs).setHours(activeStartHour(nowMs, rules), 0, 0, 0);
  const end = new Date(nowMs).setHours(rules.endHour, 0, 0, 0);
  const minutes: Date[] = [];
  for (let t = Math.max(start, nowMs + 2 * MINUTE); t < end; t += MINUTE) minutes.push(new Date(t));
  if (minutes.length === 0) return null;

  const earlier = recent.map((ms) => ({ at: new Date(ms), daysAgo: daysBetween(ms, nowMs) }));
  const workedRecently = earlier.some((r) => r.daysAgo < WORK_REST_DAYS && isWorkTime(r.at, rules));

  const weights = minutes.map((d) => {
    let weight = NORMAL;
    if (isWorkTime(d, rules)) weight = workedRecently ? 0 : AT_WORK;
    else if (!isWeekend(d) && d.getHours() < rules.workStartHour) weight = BEFORE_WORK;

    for (const r of earlier) {
      if (Math.abs(minuteOfDay(d) - minuteOfDay(r.at)) >= NEAR_MINUTES) continue;
      if (r.daysAgo === 1) weight *= NEAR_YESTERDAY;
      else if (r.daysAgo === 2) weight *= NEAR_DAY_BEFORE;
    }
    return Math.round(weight);
  });

  const total = weights.reduce((sum, w) => sum + w, 0);
  // Every minute ruled out, for example when active hours sit inside work hours: any minute will do.
  if (total === 0) return minutes[random(minutes.length)].getTime();

  let draw = random(total);
  for (let i = 0; i < minutes.length; i++) {
    draw -= weights[i];
    if (draw < 0) return minutes[i].getTime();
  }
  return minutes[minutes.length - 1].getTime();
}
