import { exec, maybeOne, one, query } from './db.ts';
import { getPlan } from './entitlements.ts';

function utcDateKey(ms = Date.now()): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function monthPrefix(ms = Date.now()): string {
  return new Date(ms).toISOString().slice(0, 7);
}

/**
 * Records aggregated evaluation counts (flagKey + variationKey + count).
 * Strictly zero user keys or attributes are accepted or stored.
 */
export async function recordTelemetryBatch(
  orgId: string,
  environmentId: string,
  counts: Array<{ flagKey: string; variationKey: string; count: number }>,
): Promise<void> {
  if (counts.length === 0) return;
  const dateKey = utcDateKey();

  for (const entry of counts.slice(0, 500)) {
    if (!entry.flagKey || !entry.variationKey || entry.count <= 0) continue;
    const count = Math.min(Math.floor(entry.count), 10_000_000);
    await exec(
      `INSERT INTO toggle.evaluation_rollups (org_id, environment_id, flag_key, variation_key, bucket_date, eval_count)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (environment_id, flag_key, variation_key, bucket_date)
       DO UPDATE SET eval_count = toggle.evaluation_rollups.eval_count + EXCLUDED.eval_count`,
      [orgId, environmentId, entry.flagKey.slice(0, 64), entry.variationKey.slice(0, 64), dateKey, count],
    );
  }
}

export async function getMonthlyEvaluationUsage(orgId: string, planId: string) {
  const prefix = `${monthPrefix()}-%`;
  const totalRow = await one<{ total: number }>(
    `SELECT coalesce(sum(eval_count), 0)::bigint AS total
       FROM toggle.evaluation_rollups
      WHERE org_id = $1 AND bucket_date LIKE $2`,
    [orgId, prefix],
  );
  const byFlag = await query<{ flag_key: string; eval_count: number }>(
    `SELECT flag_key, sum(eval_count)::bigint AS eval_count
       FROM toggle.evaluation_rollups
      WHERE org_id = $1 AND bucket_date LIKE $2
      GROUP BY flag_key
      ORDER BY eval_count DESC
      LIMIT 25`,
    [orgId, prefix],
  );

  const plan = getPlan(planId);
  const limit = plan.limits.monthlyEvaluations;
  return {
    month: monthPrefix(),
    evaluations: totalRow.total,
    limit,
    // Plans that bill usage above the allowance have no soft limit to exceed.
    softExceeded: limit !== null && plan.overage === null && totalRow.total >= limit,
    byFlag,
  };
}

export async function getFlagUsage7d(environmentId: string, flagKey: string) {
  const cutoff = utcDateKey(Date.now() - 7 * 86_400_000);
  return query<{ variation_key: string; bucket_date: string; eval_count: number }>(
    `SELECT variation_key, bucket_date, eval_count
       FROM toggle.evaluation_rollups
      WHERE environment_id = $1 AND flag_key = $2 AND bucket_date >= $3
      ORDER BY bucket_date ASC`,
    [environmentId, flagKey, cutoff],
  );
}

// ---------------------------------------------------------------------------
// Reading usage back. Everything here works on the same counts-only rollups:
// flag key, variation key, UTC day and a number. No user data exists to read.
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;

/** Longest window the usage endpoints answer for. */
export const USAGE_MAX_DAYS = 90;

/** Where counts for variations that no longer exist on the flag are grouped. */
export const OTHER_VARIATION_BUCKET = 'other';

/** Which environments to read: one environment, or every environment in a project. */
export type UsageScope = { environmentId: string } | { projectId: string; orgId: string };

export interface UsageDay {
  date: string;
  total: number;
  byVariation: Record<string, number>;
}

export interface FlagUsage {
  days: UsageDay[];
  totals: { today: number; last7: number; lastN: number; byVariation: Record<string, number> };
  lastEvaluatedDate: string | null;
}

/** The last `days` UTC dates, oldest first, ending today. */
export function usageDates(days: number, now = Date.now()): string[] {
  const out: string[] = [];
  for (let i = days - 1; i >= 0; i--) out.push(utcDateKey(now - i * DAY_MS));
  return out;
}

function clampDays(days: number): number {
  return Math.min(Math.max(Math.trunc(days), 1), USAGE_MAX_DAYS);
}

/** SQL for a scope, appending its values to `params`. Rollups are aliased `r`. */
function scopeSql(scope: UsageScope, params: string[]): { join: string; where: string } {
  const add = (value: string) => {
    params.push(value);
    return `$${params.length}`;
  };
  if ('environmentId' in scope) return { join: '', where: `r.environment_id = ${add(scope.environmentId)}` };
  return {
    join: 'JOIN toggle.environments e ON e.id = r.environment_id',
    where: `e.project_id = ${add(scope.projectId)} AND r.org_id = ${add(scope.orgId)}`,
  };
}

/**
 * The key counts for removed variations are grouped under: `other`, or `(other)` when the flag
 * has a live variation actually called `other`, so its own counts are never mixed in.
 */
export function otherBucketKey(variationKeys: string[]): string {
  return variationKeys.includes(OTHER_VARIATION_BUCKET) ? `(${OTHER_VARIATION_BUCKET})` : OTHER_VARIATION_BUCKET;
}

/**
 * Daily evaluation counts for one flag over the last `days` UTC days (today included), zero-filled
 * and split by variation. Counts for variation keys the flag no longer has are grouped under `other`.
 */
export async function getFlagUsage(input: {
  scope: UsageScope;
  flagKey: string;
  variationKeys: string[];
  days: number;
  now?: number;
}): Promise<FlagUsage> {
  const now = input.now ?? Date.now();
  const days = clampDays(input.days);
  // Always read at least a week, so `last7` is right whatever window was asked for.
  const window = usageDates(Math.max(days, 7), now);
  const today = window[window.length - 1]!;

  const params: string[] = [];
  const { join, where } = scopeSql(input.scope, params);
  params.push(input.flagKey, window[0]!, today);
  const n = params.length;
  const rows = await query<{ bucket_date: string; variation_key: string; total: number | string }>(
    `SELECT r.bucket_date, r.variation_key, sum(r.eval_count)::bigint AS total
       FROM toggle.evaluation_rollups r ${join}
      WHERE ${where} AND r.flag_key = $${n - 2} AND r.bucket_date >= $${n - 1} AND r.bucket_date <= $${n}
      GROUP BY r.bucket_date, r.variation_key`,
    params,
  );

  const lastParams: string[] = [];
  const last = scopeSql(input.scope, lastParams);
  lastParams.push(input.flagKey, today);
  const m = lastParams.length;
  const lastRow = await maybeOne<{ last: string | null }>(
    `SELECT max(r.bucket_date) AS last
       FROM toggle.evaluation_rollups r ${last.join}
      WHERE ${last.where} AND r.flag_key = $${m - 1} AND r.bucket_date <= $${m} AND r.eval_count > 0`,
    lastParams,
  );

  const live = new Set(input.variationKeys);
  const other = otherBucketKey(input.variationKeys);
  const byDate = new Map<string, Record<string, number>>();
  for (const row of rows) {
    const count = Number(row.total);
    if (!(count > 0)) continue;
    const key = live.has(row.variation_key) ? row.variation_key : other;
    const day = byDate.get(row.bucket_date) ?? {};
    day[key] = (day[key] ?? 0) + count;
    byDate.set(row.bucket_date, day);
  }

  const zeros = (): Record<string, number> => Object.fromEntries(input.variationKeys.map((k) => [k, 0]));
  const all: UsageDay[] = window.map((date) => {
    const byVariation = { ...zeros(), ...byDate.get(date) };
    return { date, total: Object.values(byVariation).reduce((a, b) => a + b, 0), byVariation };
  });
  const shown = all.slice(-days);
  const byVariation = zeros();
  for (const day of shown) {
    for (const [k, v] of Object.entries(day.byVariation)) byVariation[k] = (byVariation[k] ?? 0) + v;
  }
  const sum = (list: UsageDay[]) => list.reduce((a, d) => a + d.total, 0);

  return {
    days: shown,
    totals: { today: all[all.length - 1]!.total, last7: sum(all.slice(-7)), lastN: sum(shown), byVariation },
    lastEvaluatedDate: lastRow?.last ?? null,
  };
}

/**
 * Evaluations per flag over the last `days` UTC days for a list of flags: a daily series for a
 * sparkline (oldest first) and the last-7-days total. Flags with no counts get zeros; keys not in
 * `flagKeys` are left out.
 */
export async function getProjectFlagUsage(input: {
  scope: UsageScope;
  flagKeys: string[];
  days: number;
  now?: number;
}): Promise<Record<string, { last7: number; sparkline: number[] }>> {
  const now = input.now ?? Date.now();
  const days = clampDays(input.days);
  const window = usageDates(Math.max(days, 7), now);
  const index = new Map(window.map((d, i) => [d, i]));

  const params: string[] = [];
  const { join, where } = scopeSql(input.scope, params);
  params.push(window[0]!, window[window.length - 1]!);
  const n = params.length;
  const rows = await query<{ flag_key: string; bucket_date: string; total: number | string }>(
    `SELECT r.flag_key, r.bucket_date, sum(r.eval_count)::bigint AS total
       FROM toggle.evaluation_rollups r ${join}
      WHERE ${where} AND r.bucket_date >= $${n - 1} AND r.bucket_date <= $${n}
      GROUP BY r.flag_key, r.bucket_date`,
    params,
  );

  const series = new Map<string, number[]>(input.flagKeys.map((k) => [k, window.map(() => 0)]));
  for (const row of rows) {
    const list = series.get(row.flag_key);
    const i = index.get(row.bucket_date);
    if (!list || i === undefined) continue;
    list[i] = (list[i] ?? 0) + Number(row.total);
  }

  const out: Record<string, { last7: number; sparkline: number[] }> = {};
  for (const [key, list] of series) {
    out[key] = { last7: list.slice(-7).reduce((a, b) => a + b, 0), sparkline: list.slice(-days) };
  }
  return out;
}

/**
 * The most recent UTC day each flag in the scope was evaluated on. Flags never evaluated are absent.
 * For cleanup, "not evaluated in 30 days" is `!last || last < usageDates(30, now)[0]`.
 */
export async function getLastEvaluatedDates(scope: UsageScope, now = Date.now()): Promise<Map<string, string>> {
  const params: string[] = [];
  const { join, where } = scopeSql(scope, params);
  params.push(utcDateKey(now));
  const rows = await query<{ flag_key: string; last: string }>(
    `SELECT r.flag_key, max(r.bucket_date) AS last
       FROM toggle.evaluation_rollups r ${join}
      WHERE ${where} AND r.bucket_date <= $${params.length} AND r.eval_count > 0
      GROUP BY r.flag_key`,
    params,
  );
  return new Map(rows.map((r) => [r.flag_key, r.last]));
}
