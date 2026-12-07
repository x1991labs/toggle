import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ToggleError } from '../src/api.ts';
import { addDays, describeTime, parseRampSteps, parseWhen, rampPreset, shortTime, validateRampSteps } from '../src/when.ts';

// Times are local, so pin a zone with a DST change and a non-zero offset.
const previousTz = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'Europe/Berlin';
});
afterAll(() => {
  if (previousTz === undefined) delete process.env.TZ;
  else process.env.TZ = previousTz;
});

const H = 3_600_000;
// Wednesday 2 December 2026, 10:30 in Berlin (UTC+1).
const NOW = Date.UTC(2026, 11, 2, 9, 30);
const berlin = (month: number, day: number, h: number, m = 0) => Date.UTC(2026, month - 1, day, h - 1, m);

function fails(fn: () => unknown, pattern: RegExp) {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ToggleError);
    expect((err as ToggleError).exitCode).toBe(2);
    expect((err as ToggleError).message).toMatch(pattern);
    return;
  }
  throw new Error('expected an error');
}

describe('parseWhen', () => {
  it('reads now, relative times and epoch milliseconds', () => {
    expect(parseWhen('now', NOW)).toBe(NOW);
    expect(parseWhen('in 2h', NOW)).toBe(NOW + 2 * H);
    expect(parseWhen('in 1h 30m', NOW)).toBe(NOW + 1.5 * H);
    expect(parseWhen('In 90 minutes', NOW)).toBe(NOW + 1.5 * H);
    expect(parseWhen('+3d', NOW)).toBe(NOW + 72 * H);
    expect(parseWhen('in 1 week', NOW)).toBe(NOW + 7 * 24 * H);
    expect(parseWhen(String(NOW + 5000), NOW)).toBe(NOW + 5000);
  });

  it('reads days and clock times in local time', () => {
    expect(parseWhen('tomorrow 09:00', NOW)).toBe(berlin(12, 3, 9));
    expect(parseWhen('tomorrow at 9am', NOW)).toBe(berlin(12, 3, 9));
    expect(parseWhen('tomorrow', NOW)).toBe(berlin(12, 3, 10, 30));
    expect(parseWhen('today 17:00', NOW)).toBe(berlin(12, 2, 17));
    expect(parseWhen('fri 09:00', NOW)).toBe(berlin(12, 4, 9));
    expect(parseWhen('Friday 9:15pm', NOW)).toBe(berlin(12, 4, 21, 15));
    expect(parseWhen('mon 09:00', NOW)).toBe(berlin(12, 7, 9));
    // Today's weekday: later today if still ahead, else next week.
    expect(parseWhen('wed 11:00', NOW)).toBe(berlin(12, 2, 11));
    expect(parseWhen('wed 09:00', NOW)).toBe(berlin(12, 9, 9));
    expect(parseWhen('next wed 11:00', NOW)).toBe(berlin(12, 9, 11));
    // A bare clock time: today if ahead, otherwise tomorrow.
    expect(parseWhen('17:30', NOW)).toBe(berlin(12, 2, 17, 30));
    expect(parseWhen('08:00', NOW)).toBe(berlin(12, 3, 8));
    expect(parseWhen('at 9pm', NOW)).toBe(berlin(12, 2, 21));
  });

  it('reads ISO times as local unless they carry an offset', () => {
    expect(parseWhen('2026-12-07T09:00', NOW)).toBe(berlin(12, 7, 9));
    expect(parseWhen('2026-12-07 09:00:30', NOW)).toBe(berlin(12, 7, 9) + 30_000);
    expect(parseWhen('2026-12-07T09:00Z', NOW)).toBe(Date.UTC(2026, 11, 7, 9));
    expect(parseWhen('2026-12-07T09:00:00+05:30', NOW)).toBe(Date.UTC(2026, 11, 7, 3, 30));
    expect(parseWhen('2026-12-07T09:00-0800', NOW)).toBe(Date.UTC(2026, 11, 7, 17));
    expect(parseWhen('2026-12-07', NOW)).toBe(berlin(12, 7, 0));
  });

  it('keeps the time of day across a DST change', () => {
    const before = Date.UTC(2027, 2, 27, 8); // Sat 27 March 2027, 09:00 CET
    expect(addDays(before, 1)).toBe(Date.UTC(2027, 2, 28, 7)); // Sun 09:00 CEST
    expect(parseWhen('in 1 day', before)).toBe(Date.UTC(2027, 2, 28, 7));
    expect(parseWhen('in 24h', before)).toBe(before + 24 * H);
  });

  it('rejects what it cannot read, with the accepted formats', () => {
    for (const bad of ['soon', '', 'in 0h', 'in 2 fortnights', 'today', 'tomorrow 9', '25:00', '13pm', '2026-02-30T09:00', '2026-12-07T24:00', 'next', 'fri 9 o clock']) {
      fails(() => parseWhen(bad, NOW), /Couldn't read the time .*tomorrow 09:00/);
    }
  });
});

describe('formatting', () => {
  it('shows local time and UTC', () => {
    expect(describeTime(Date.UTC(2026, 11, 7, 8))).toBe('Mon 2026-12-07 09:00 Europe/Berlin (2026-12-07 08:00 UTC)');
  });

  it('uses short labels in lists', () => {
    expect(shortTime(berlin(12, 2, 15), NOW)).toBe('today 15:00');
    expect(shortTime(berlin(12, 3, 9), NOW)).toBe('tomorrow 09:00');
    expect(shortTime(berlin(12, 4, 9), NOW)).toBe('Fri 09:00');
    expect(shortTime(berlin(12, 18, 9), NOW)).toBe('Fri 18 Dec 09:00');
    expect(shortTime(Date.UTC(2027, 0, 8, 8), NOW)).toBe('Fri 8 Jan 2027 09:00');
  });
});

describe('gradual rollout steps', () => {
  it('parses --steps', () => {
    expect(parseRampSteps('1%:now,10%:tomorrow 09:00,50%:fri 09:00,100%:mon 09:00', NOW)).toEqual([
      { percentage: 1, at: 'now' },
      { percentage: 10, at: berlin(12, 3, 9) },
      { percentage: 50, at: berlin(12, 4, 9) },
      { percentage: 100, at: berlin(12, 7, 9) },
    ]);
    expect(parseRampSteps(' 5 : in 1h , 25%@2026-12-10T12:00Z ', NOW)).toEqual([
      { percentage: 5, at: NOW + H },
      { percentage: 25, at: Date.UTC(2026, 11, 10, 12) },
    ]);
    expect(parseRampSteps('0.5%:now,2.25%:in 2h', NOW)[1]).toEqual({ percentage: 2.25, at: NOW + 2 * H });
  });

  it('rejects invalid steps with a reason and an example', () => {
    const cases: Array<[string, RegExp]> = [
      ['', /at least one step/],
      [',,', /at least one step/],
      ['10%', /Step 1 \("10%"\) should look like "10%:tomorrow 09:00"/],
      ['ten:now', /Step 1 \("ten:now"\)/],
      ['150%:now', /use a percentage from 0 to 100 \(got "150%"\)/],
      ['1.2345%:now', /three decimal places/],
      ['10%:now,5%:tomorrow 09:00', /Step 2: percentages can't go down \(5% after 10%\)/],
      ['10%:now,20%:in 10m', /Step 2: leave at least 15 minutes after step 1\./],
      ['10%:tomorrow 09:00,50%:now', /Step 2: only the first step can be "now"/],
      ['10%:fri 09:00,50%:tomorrow 09:00', /Step 2: each step must come after the one before/],
      ['10%:2020-01-01T00:00Z', /Step 1: .*has already passed/],
      ['10%:whenever', /Step 1: Couldn't read the time "whenever"\. Example: --steps/],
    ];
    for (const [spec, pattern] of cases) fails(() => parseRampSteps(spec, NOW), pattern);
    fails(() => validateRampSteps(Array.from({ length: 11 }, (_, i) => ({ percentage: i + 1, at: NOW + (i + 1) * H })), NOW), /at most 10 steps/);
    // Like the server: 0% is allowed, a percentage may repeat, steps 15 minutes apart are fine.
    expect(parseRampSteps('0%:now,0%:in 15m,50%:in 30m', NOW)).toEqual([
      { percentage: 0, at: 'now' },
      { percentage: 0, at: NOW + 15 * 60_000 },
      { percentage: 50, at: NOW + 30 * 60_000 },
    ]);
  });

  it('builds the presets at the current time of day', () => {
    expect(rampPreset('week', NOW)).toEqual([
      { percentage: 1, at: 'now' },
      { percentage: 10, at: berlin(12, 3, 10, 30) },
      { percentage: 50, at: berlin(12, 5, 10, 30) },
      { percentage: 100, at: berlin(12, 9, 10, 30) },
    ]);
    expect(rampPreset('3days', NOW)).toEqual([
      { percentage: 10, at: 'now' },
      { percentage: 50, at: berlin(12, 3, 10, 30) },
      { percentage: 100, at: berlin(12, 5, 10, 30) },
    ]);
    fails(() => rampPreset('month', NOW), /Unknown preset "month"\. Presets: week, 3days\./);
  });
});
