import { ToggleError } from './api.ts';

/** Times for scheduled changes and gradual rollouts. Anything without an offset is local time. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const UNITS: Record<string, number> = {
  m: MINUTE,
  min: MINUTE,
  mins: MINUTE,
  minute: MINUTE,
  minutes: MINUTE,
  h: HOUR,
  hr: HOUR,
  hrs: HOUR,
  hour: HOUR,
  hours: HOUR,
  d: DAY,
  day: DAY,
  days: DAY,
  w: 7 * DAY,
  wk: 7 * DAY,
  week: 7 * DAY,
  weeks: 7 * DAY,
};

export const TIME_FORMATS_HINT =
  'Use "now", "in 2h", "in 3 days", "tomorrow 09:00", "fri 09:00", "17:30", or an ISO time such as 2026-12-07T09:00 (local) or 2026-12-07T09:00Z.';

function invalidTime(input: string): ToggleError {
  return new ToggleError(`Couldn't read the time "${input}". ${TIME_FORMATS_HINT}`, 'invalid_argument', 2);
}

function weekdayIndex(word: string): number {
  const w = word.toLowerCase();
  if (w.length < 3) return -1;
  return WEEKDAYS.findIndex((d) => {
    const full = { sun: 'sunday', mon: 'monday', tue: 'tuesday', wed: 'wednesday', thu: 'thursday', fri: 'friday', sat: 'saturday' }[d]!;
    return full.startsWith(w) || (d === 'tue' && w === 'tues') || (d === 'thu' && (w === 'thur' || w === 'thurs'));
  });
}

/** "09:00", "9:30pm", "9am" → [hours, minutes], or null. */
function parseClock(text: string): [number, number] | null {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(text.trim());
  if (!m || (m[2] === undefined && m[3] === undefined)) return null;
  let h = Number(m[1]);
  const min = m[2] === undefined ? 0 : Number(m[2]);
  if (min > 59) return null;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0);
  } else if (h > 23) {
    return null;
  }
  return [h, min];
}

function atClock(base: Date, clock: [number, number] | null, now: Date): Date {
  const [h, m] = clock ?? [now.getHours(), now.getMinutes()];
  return new Date(base.getFullYear(), base.getMonth(), base.getDate(), h, m, clock ? 0 : now.getSeconds(), 0);
}

/** The same local time of day, `days` calendar days later (keeps 09:00 across a DST change). */
export function addDays(ms: number, days: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()).getTime();
}

/**
 * Reads a point in time. Accepts "now", relative times ("in 2h", "in 1h 30m", "+3d"), a day with an
 * optional clock time ("tomorrow 09:00", "fri 9am", "next mon 10:00"), a bare clock time (today, or
 * tomorrow if it has passed), ISO 8601 (local unless it has Z or an offset) and epoch milliseconds.
 */
export function parseWhen(input: string, now: number): number {
  const text = input.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!text) throw invalidTime(input);
  if (text === 'now') return now;

  if (/^\d{12,}$/.test(text)) return Number(text);

  // Relative: "in 2h", "in 1h 30m", "+90m", "in 3 days".
  const rel = /^(?:in |\+ ?)(.+)$/.exec(text);
  if (rel) {
    const parts = rel[1]!.replace(/ and /g, ' ').match(/\d+(?:\.\d+)?\s*[a-z]+/g);
    if (!parts || parts.join('').replace(/\s/g, '') !== rel[1]!.replace(/ and /g, '').replace(/\s/g, '')) throw invalidTime(input);
    let total = 0;
    for (const part of parts) {
      const m = /^(\d+(?:\.\d+)?)\s*([a-z]+)$/.exec(part)!;
      const unit = UNITS[m[2]!];
      if (!unit) throw invalidTime(input);
      // Whole days and weeks keep the time of day across a DST change.
      if (unit >= DAY && Number.isInteger(Number(m[1]))) total += addDays(now, (Number(m[1]) * unit) / DAY) - now;
      else total += Number(m[1]) * unit;
    }
    if (total <= 0) throw invalidTime(input);
    return now + total;
  }

  // ISO 8601: 2026-12-07, 2026-12-07T09:00, 2026-12-07 09:00:30, 2026-12-07T09:00Z, ...+01:00
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[t ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(z|[+-]\d{2}:?\d{2})?$/.exec(text);
  if (iso) {
    const [, y, mo, d, h = '0', mi = '0', s = '0', zone] = iso;
    const parts = [Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)] as const;
    if (parts[3] > 23 || parts[4] > 59 || parts[5] > 59) throw invalidTime(input);
    let ms: number;
    if (zone) {
      const offset = zone === 'z' ? 0 : (zone[0] === '-' ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2))) * MINUTE;
      ms = Date.UTC(...parts) - offset;
      const check = new Date(Date.UTC(...parts));
      if (check.getUTCMonth() !== parts[1] || check.getUTCDate() !== parts[2]) throw invalidTime(input);
    } else {
      const local = new Date(...parts);
      if (local.getMonth() !== parts[1] || local.getDate() !== parts[2]) throw invalidTime(input);
      ms = local.getTime();
    }
    return ms;
  }

  const nowDate = new Date(now);
  const words = text.replace(/ at /g, ' ').replace(/^at /, '').split(' ');

  // "today 17:00", "tomorrow", "tomorrow 9am"
  if (words[0] === 'today' || words[0] === 'tomorrow') {
    const clock = words.length > 1 ? parseClock(words.slice(1).join(' ')) : null;
    if (words.length > 1 && !clock) throw invalidTime(input);
    if (words[0] === 'today' && !clock) throw invalidTime(input);
    const base = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() + (words[0] === 'tomorrow' ? 1 : 0));
    return atClock(base, clock, nowDate).getTime();
  }

  // "fri 09:00", "friday", "next mon 10:00"
  const next = words[0] === 'next';
  const dayWords = next ? words.slice(1) : words;
  const weekday = dayWords[0] ? weekdayIndex(dayWords[0]) : -1;
  if (weekday >= 0) {
    const clock = dayWords.length > 1 ? parseClock(dayWords.slice(1).join(' ')) : null;
    if (dayWords.length > 1 && !clock) throw invalidTime(input);
    for (let ahead = next ? 1 : 0; ahead <= 7; ahead++) {
      const base = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() + ahead);
      if (base.getDay() !== weekday) continue;
      const at = atClock(base, clock, nowDate).getTime();
      if (at > now) return at;
    }
    throw invalidTime(input);
  }

  // A bare clock time: today if it is still ahead, otherwise tomorrow.
  const clock = parseClock(words.join(' '));
  if (clock) {
    const today = atClock(nowDate, clock, nowDate).getTime();
    return today > now ? today : atClock(new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() + 1), clock, nowDate).getTime();
  }

  throw invalidTime(input);
}

const pad = (n: number) => String(n).padStart(2, '0');

/** The local time zone name, e.g. "Europe/Berlin". */
export function localZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'local time';
}

function isUtcZone(zone: string): boolean {
  return zone === 'UTC' || zone === 'Etc/UTC' || zone === 'Etc/GMT' || zone === 'GMT';
}

export function localDateTime(ms: number): string {
  const d = new Date(ms);
  return `${WEEKDAY_NAMES[d.getDay()]} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function utcDateTime(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** "Mon 2026-12-07 09:00 Europe/Berlin (2026-12-07 08:00 UTC)". */
export function describeTime(ms: number): string {
  const zone = localZone();
  if (isUtcZone(zone)) return `${localDateTime(ms)} UTC`;
  return `${localDateTime(ms)} ${zone} (${utcDateTime(ms)})`;
}

/** Compact local label for lists: "today 15:00", "tomorrow 09:00", "Fri 09:00", "Fri 18 Dec 09:00". */
export function shortTime(ms: number, now: number): string {
  const d = new Date(ms);
  const n = new Date(now);
  const clock = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const dayStart = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((dayStart(d) - dayStart(n)) / DAY);
  if (days === 0) return `today ${clock}`;
  if (days === 1) return `tomorrow ${clock}`;
  if (days > 1 && days < 7) return `${WEEKDAY_NAMES[d.getDay()]} ${clock}`;
  return `${WEEKDAY_NAMES[d.getDay()]} ${d.getDate()} ${MONTH_NAMES[d.getMonth()]}${d.getFullYear() !== n.getFullYear() ? ` ${d.getFullYear()}` : ''} ${clock}`;
}

// ---- gradual rollout steps ------------------------------------------------------

export interface RampStepInput {
  percentage: number;
  /** Epoch milliseconds, or "now" for a first step that applies straight away. */
  at: number | 'now';
}

export const RAMP_PRESETS = {
  /** 1% now, 10% in 1 day, 50% in 3 days, 100% in 7 days, at the current time of day. */
  week: [
    [1, 0],
    [10, 1],
    [50, 3],
    [100, 7],
  ],
  /** 10% now, 50% in 1 day, 100% in 3 days. */
  '3days': [
    [10, 0],
    [50, 1],
    [100, 3],
  ],
} as const satisfies Record<string, ReadonlyArray<readonly [number, number]>>;

export type RampPreset = keyof typeof RAMP_PRESETS;
export const RAMP_PRESET_NAMES = Object.keys(RAMP_PRESETS) as RampPreset[];
export const MAX_RAMP_STEPS = 10;
/** The server needs steps at least 15 minutes apart. */
export const MIN_RAMP_STEP_GAP_MS = 15 * MINUTE;

export function rampPreset(name: string, now: number): RampStepInput[] {
  const preset = RAMP_PRESETS[name as RampPreset];
  if (!preset) {
    throw new ToggleError(`Unknown preset "${name}". Presets: ${RAMP_PRESET_NAMES.join(', ')}.`, 'invalid_argument', 2);
  }
  return preset.map(([percentage, days]) => ({ percentage, at: days === 0 ? 'now' : addDays(now, days) }));
}

function invalidSteps(message: string): ToggleError {
  return new ToggleError(`${message} Example: --steps "1%:now,10%:tomorrow 09:00,50%:fri 09:00,100%:mon 09:00"`, 'invalid_argument', 2);
}

function parseStepPercent(raw: string, index: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw invalidSteps(`Step ${index + 1}: use a percentage from 0 to 100 (got "${raw}%").`);
  if (Math.abs(Math.round(n * 1000) / 1000 - n) > 1e-9) throw invalidSteps(`Step ${index + 1}: use at most three decimal places.`);
  return n;
}

/**
 * Checks steps the way the server does: percentages stay the same or go up, times go forward at
 * least 15 minutes apart, only the first step is "now", and at most 10 steps.
 */
export function validateRampSteps(steps: RampStepInput[], now: number): RampStepInput[] {
  if (steps.length === 0) throw invalidSteps('Give at least one step.');
  if (steps.length > MAX_RAMP_STEPS) throw invalidSteps(`Use at most ${MAX_RAMP_STEPS} steps.`);
  let lastPct = 0;
  let lastAt = -Infinity;
  steps.forEach((step, i) => {
    parseStepPercent(String(step.percentage), i);
    if (step.percentage < lastPct) throw invalidSteps(`Step ${i + 1}: percentages can't go down (${step.percentage}% after ${lastPct}%).`);
    if (step.at === 'now') {
      if (i !== 0) throw invalidSteps(`Step ${i + 1}: only the first step can be "now".`);
      lastAt = now;
    } else {
      if (!Number.isFinite(step.at)) throw invalidSteps(`Step ${i + 1}: the time is not valid.`);
      if (step.at <= now) throw invalidSteps(`Step ${i + 1}: ${describeTime(step.at)} has already passed. Use "now" for the first step, or a later time.`);
      if (step.at <= lastAt) throw invalidSteps(`Step ${i + 1}: each step must come after the one before.`);
      if (step.at - lastAt < MIN_RAMP_STEP_GAP_MS) throw invalidSteps(`Step ${i + 1}: leave at least 15 minutes after step ${i}.`);
      lastAt = step.at;
    }
    lastPct = step.percentage;
  });
  return steps;
}

/** Parses --steps "1%:now,10%:tomorrow 09:00,50%:fri 09:00,100%:mon 09:00". */
export function parseRampSteps(spec: string, now: number): RampStepInput[] {
  const entries = spec
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (entries.length === 0) throw invalidSteps('Give at least one step.');
  const steps = entries.map((entry, i): RampStepInput => {
    const m = /^(\d+(?:\.\d+)?)\s*%?\s*(?::|@)\s*(.+)$/.exec(entry);
    if (!m) throw invalidSteps(`Step ${i + 1} ("${entry}") should look like "10%:tomorrow 09:00".`);
    const percentage = parseStepPercent(m[1]!, i);
    const when = m[2]!.trim();
    if (when.toLowerCase() === 'now') return { percentage, at: 'now' };
    try {
      return { percentage, at: parseWhen(when, now) };
    } catch (err) {
      if (err instanceof ToggleError) throw invalidSteps(`Step ${i + 1}: ${err.message.replace(/ Use "now".*$/, '')}`);
      throw err;
    }
  });
  return validateRampSteps(steps, now);
}
