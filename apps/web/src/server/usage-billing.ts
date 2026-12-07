/**
 * Team usage billing: seats plus evaluations above a monthly allowance.
 *
 * Evaluations are the counts SDKs already send for usage charts
 * (toggle.evaluation_rollups, one row per environment, flag, variation and UTC
 * day). Once a UTC day has closed, the cron job sends that day's total for each
 * Team workspace to a Stripe billing meter. The metered price is tiered: the
 * allowance is free, everything above it costs the per-million rate. Stripe adds
 * the days up per billing period, so the allowance follows the subscription's
 * own period, not the calendar month.
 *
 * - A day is sent once: a row in toggle.usage_reports records it, and Stripe
 *   drops a repeated event identifier if a run dies between the two.
 * - The first report for a workspace is the last closed day only. History from
 *   before Team is never sent, and Stripe ignores usage dated before a
 *   subscription's current period anyway.
 */
import { billingStatus, getStripe } from './adapters/billing/index.ts';
import { exec, maybeOne, one, query } from './db.ts';
import { getPlan } from './entitlements.ts';
import { config, PRODUCT } from './env.ts';

const DAY_MS = 86_400_000;

/** A day is reported once it has been closed this long, so late SDK batches are counted. */
export const REPORT_DELAY_MS = 2 * 3_600_000;

/** How far back a missed day is still sent. Stripe refuses meter events older than 35 days. */
export const MAX_CATCH_UP_DAYS = 7;

export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The most recent UTC day that has been closed for at least REPORT_DELAY_MS. */
export function lastClosedDay(now = Date.now()): string {
  return utcDay(now - REPORT_DELAY_MS - DAY_MS);
}

function nextDay(day: string): string {
  return utcDay(Date.parse(`${day}T00:00:00Z`) + DAY_MS);
}

/**
 * The billing period containing `now`: one calendar month ending at the
 * subscription's period end (the day clamped like Stripe does, so 31 March
 * starts on 28 or 29 February). Without a period end, the calendar month.
 */
export function billingPeriod(periodEndMs: number | null, now = Date.now()): { start: number; end: number } {
  if (!periodEndMs || periodEndMs <= now) {
    const d = new Date(now);
    return {
      start: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1),
      end: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1),
    };
  }
  const end = new Date(periodEndMs);
  const year = end.getUTCFullYear();
  const month = end.getUTCMonth() - 1;
  const daysInPrevious = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const start = Date.UTC(
    year,
    month,
    Math.min(end.getUTCDate(), daysInPrevious),
    end.getUTCHours(),
    end.getUTCMinutes(),
    end.getUTCSeconds(),
  );
  return { start, end: periodEndMs };
}

/** Cents for `extra` evaluations at `centsPerMillion`, as Stripe's per-unit decimal price works it out. */
export function overageCents(extra: number, centsPerMillion: number): number {
  return Math.round((Math.max(0, extra) * centsPerMillion) / 1_000_000);
}

export interface UsageBilling {
  periodStart: number;
  periodEnd: number;
  evaluations: number;
  includedEvaluations: number;
  overageEvaluations: number;
  centsPerMillion: number;
  /** Rounded to whole cents. Counts are per UTC day, so a period that starts mid-day is approximate. */
  overageCents: number;
}

/** Usage so far in the current billing period, for plans that bill evaluations. Null for the others. */
export async function getUsageBilling(orgId: string, planId: string, now = Date.now()): Promise<UsageBilling | null> {
  const overage = getPlan(planId).overage;
  if (!overage) return null;
  const sub = await maybeOne<{ current_period_end: number | null }>(
    'SELECT current_period_end FROM x1991.subscriptions WHERE org_id = $1 AND product = $2',
    [orgId, PRODUCT],
  );
  const period = billingPeriod(sub?.current_period_end ? Number(sub.current_period_end) : null, now);
  const row = await one<{ total: number }>(
    `SELECT coalesce(sum(eval_count), 0)::bigint AS total
       FROM toggle.evaluation_rollups
      WHERE org_id = $1 AND bucket_date >= $2 AND bucket_date <= $3`,
    [orgId, utcDay(period.start), utcDay(now)],
  );
  const evaluations = Number(row.total);
  const extra = Math.max(0, evaluations - overage.includedEvaluations);
  return {
    periodStart: period.start,
    periodEnd: period.end,
    evaluations,
    includedEvaluations: overage.includedEvaluations,
    overageEvaluations: extra,
    centsPerMillion: overage.centsPerMillion,
    overageCents: overageCents(extra, overage.centsPerMillion),
  };
}

export interface UsageReportResult {
  /** Why nothing was sent, when usage billing is off on this deployment. */
  skipped?: 'not_configured';
  /** Days recorded, including days with no evaluations (nothing is sent for those). */
  days: number;
  /** Meter events sent to Stripe. */
  events: number;
  /** Workspaces whose report failed; they are retried on the next run. */
  failed: number;
}

/** Sends every closed, unreported day for each Team workspace on Stripe. Called by the cron job. */
export async function reportUsageToStripe(now = Date.now()): Promise<UsageReportResult> {
  const status = billingStatus();
  const meteredPrice = config.stripe.priceTeamEvaluations;
  if (status.provider !== 'stripe' || !status.configured || !meteredPrice) {
    return { skipped: 'not_configured', days: 0, events: 0, failed: 0 };
  }

  const workspaces = await query<{ org_id: string; customer: string }>(
    `SELECT s.org_id, c.provider_customer_id AS customer
       FROM x1991.subscriptions s
       JOIN x1991.billing_customers c ON c.org_id = s.org_id AND c.provider = 'stripe'
      WHERE s.product = $1 AND s.plan = 'team' AND s.provider = 'stripe'
        AND s.status IN ('active', 'trialing', 'past_due')`,
    [PRODUCT],
  );

  const lastDay = lastClosedDay(now);
  const earliest = utcDay(Date.parse(`${lastDay}T00:00:00Z`) - (MAX_CATCH_UP_DAYS - 1) * DAY_MS);
  const result: UsageReportResult = { days: 0, events: 0, failed: 0 };
  const stripe = getStripe();

  for (const ws of workspaces) {
    try {
      const last = await maybeOne<{ day: string | null }>(
        'SELECT max(day) AS day FROM toggle.usage_reports WHERE org_id = $1',
        [ws.org_id],
      );
      let day = last?.day ? nextDay(last.day) : lastDay;
      if (day < earliest) day = earliest;
      for (; day <= lastDay; day = nextDay(day)) {
        const row = await one<{ total: number }>(
          `SELECT coalesce(sum(eval_count), 0)::bigint AS total
             FROM toggle.evaluation_rollups
            WHERE org_id = $1 AND bucket_date = $2`,
          [ws.org_id, day],
        );
        const evaluations = Number(row.total);
        if (evaluations > 0) {
          await stripe.createMeterEvent({
            eventName: config.stripe.meterEventName,
            customer: ws.customer,
            value: evaluations,
            identifier: `toggle-${ws.org_id}-${day}`,
            // Late in the day it describes, so it lands in the period that day belongs to.
            timestamp: Math.floor(Date.parse(`${day}T23:59:00Z`) / 1000),
          });
          result.events++;
        }
        await exec(
          `INSERT INTO toggle.usage_reports (org_id, day, evaluations, reported_at)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (org_id, day) DO NOTHING`,
          [ws.org_id, day, evaluations, now],
        );
        result.days++;
      }
    } catch (err) {
      result.failed++;
      console.error('[toggle] usage report failed:', err instanceof Error ? err.message : err);
    }
  }
  return result;
}
