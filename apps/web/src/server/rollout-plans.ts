/**
 * Gradual rollouts: a plan moves one flag's "everyone else" setting in one
 * environment through a ramp of percentages on a schedule.
 *
 * Steps apply like scheduled changes. Workers has no long-running process, so
 * due steps are claimed lazily by the same triggers (SDK requests, page loads,
 * the cron and POST /api/internal/schedules/run all call runDueSchedules, which
 * calls runDueRolloutSteps). A step is claimed with a single
 * UPDATE ... SET status = 'running' WHERE status = 'pending', so it applies
 * exactly once however many callers race for it.
 *
 * Rules (see docs/gradual-rollouts.md):
 * - Steps of one plan apply strictly in order, at most one per run, and never
 *   within MIN_STEP_GAP_MS of the previous step. A plan resumed after its
 *   step times have passed therefore climbs one step at a time instead of
 *   jumping straight to the last percentage.
 * - The plan remembers the default serve it last wrote. If flag_configs holds
 *   anything else, someone changed it outside the plan and the plan pauses.
 * - At most one running or paused plan per flag and environment.
 */
import { z } from 'zod';
import type { ServeSpec, Variation } from '@x1991/toggle-engine';
import { ROLLOUT_SCALE, formatStepPercent, rolloutStepServe } from '../lib/flag-describe.ts';
import type { Role } from '../lib/api-types.ts';
import type { AuthContext, EnvironmentAccess, EnvironmentRow, FlagAccess, FlagRow, ProjectRow } from './access.ts';
import { recordAudit } from './audit.ts';
import { isUniqueViolation, jsonb, maybeOne, query } from './db.ts';
import { PRODUCT, config } from './env.ts';
import { HttpError, badRequest, conflict, forbidden, notFound } from './errors.ts';
import { loadReviewRequirement } from './environments.ts';
import { updateFlagEnvironmentConfig } from './flags.ts';
import { newId } from './ids.ts';
import type { OrgRow } from './platform.ts';

/** Actor recorded on changes a rollout plan publishes. */
export const ROLLOUT_ACTOR_ID = 'system:rollout-plan';
export const MAX_PLAN_STEPS = 10;
/** Shortest time between two steps of one plan, planned or applied. Matches the cron interval. */
export const MIN_STEP_GAP_MS = 15 * 60_000;
const MAX_AHEAD_MS = 366 * 24 * 60 * 60 * 1000;
const PAST_GRACE_MS = 60_000;
/** A claim older than this was interrupted mid-apply; it is marked failed and the plan pauses. */
const STALE_CLAIM_MS = 10 * 60_000;
const LIST_LIMIT = 20;

export type PlanStatus = 'running' | 'paused' | 'completed' | 'cancelled';
export type PlanStepStatus = 'pending' | 'applied' | 'skipped' | 'failed';

export interface PlanStepDto {
  percentage: number;
  at: number;
  status: PlanStepStatus;
  appliedAt: number | null;
  error: string | null;
}

export interface PlanDto {
  id: string;
  flagKey: string;
  environment: { key: string; name: string };
  variation: string;
  otherVariation: string;
  status: PlanStatus;
  pausedReason: string | null;
  steps: PlanStepDto[];
  /** Percentage of the last applied step, or null before the first one. */
  currentPercentage: number | null;
  /** When the next step will apply, for a running plan: its planned time, pushed back by the 15-minute gap if needed. */
  nextStepAt: number | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

interface PlanRow {
  id: string;
  org_id: string;
  project_id: string;
  environment_id: string;
  flag_id: string;
  variation: string;
  other_variation: string;
  bucket_by: string;
  status: PlanStatus;
  paused_reason: string | null;
  expected_serve: ServeSpec;
  last_step_at: number | null;
  created_by: string;
  created_by_email: string;
  created_role: Role;
  created_at: number;
  updated_at: number;
  finished_at: number | null;
}

interface StepRow {
  plan_id: string;
  position: number;
  weight: number;
  run_at: number;
  status: 'pending' | 'running' | 'applied' | 'skipped' | 'failed';
  claimed_at: number | null;
  applied_at: number | null;
  config_version: number | null;
  error: string | null;
}

type PlanWithSteps = PlanRow & { env_key: string; env_name: string; flag_key: string; steps: StepRow[] | null };

export const rolloutPlanCreateSchema = z.object({
  environment: z.string().trim().min(1).max(128),
  variation: z.string().trim().min(1).max(64).optional(),
  otherVariation: z.string().trim().min(1).max(64).optional(),
  // The step count itself is checked by validatePlanSteps, for a clearer message.
  steps: z
    .array(
      z.object({
        percentage: z.number().finite(),
        at: z.union([z.literal('now'), z.number().finite()]),
      }),
    )
    .max(50),
});
export type RolloutPlanInput = z.infer<typeof rolloutPlanCreateSchema>;

// ---- helpers -------------------------------------------------------------------

const n = (v: unknown): number => Number(v);
const nOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function weightToPercent(weight: number): number {
  return Number(((n(weight) / ROLLOUT_SCALE) * 100).toFixed(3));
}

function utc(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** JSON with sorted keys, so two serves compare equal regardless of key order. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

function actorLabel(auth: AuthContext): string {
  return auth.user.email || auth.user.name || 'a teammate';
}

export function assertCanManagePlan(
  role: Role,
  env: { is_protected: boolean; name: string; requires_review?: boolean },
  action: 'create' | 'change',
): void {
  if (role === 'viewer') throw forbidden('Viewers can’t plan or change rollouts. Ask an admin for member access.');
  if (env.is_protected && role !== 'admin') throw forbidden(`Only admins can change ${env.name}`);
  if (action === 'create' && env.requires_review && role !== 'admin') {
    throw forbidden(`Changes in ${env.name} need review, so only admins can plan rollouts there`);
  }
}

/**
 * Checks and normalises the steps of a new plan. Percentages may stay the same
 * or go up, never down; times must be in the future, increasing and at least
 * 15 minutes apart. Only the first step may be "now".
 */
export function validatePlanSteps(
  steps: Array<{ percentage: number; at: number | 'now' }>,
  now = Date.now(),
): Array<{ weight: number; runAt: number }> {
  if (steps.length === 0) throw badRequest('Add at least one step');
  if (steps.length > MAX_PLAN_STEPS) {
    throw badRequest(`A rollout plan can have at most ${MAX_PLAN_STEPS} steps. Merge some steps or plan the rest later.`);
  }
  const out: Array<{ weight: number; runAt: number }> = [];
  steps.forEach((step, i) => {
    const label = `Step ${i + 1}`;
    const pct = step.percentage;
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw badRequest(`${label}: use a percentage from 0 to 100`);
    const weight = Math.round(pct * (ROLLOUT_SCALE / 100));
    if (Math.abs(weight / (ROLLOUT_SCALE / 100) - pct) > 1e-9) {
      throw badRequest(`${label}: use at most three decimal places, like 0.5 or 12.5`);
    }

    let runAt: number;
    if (step.at === 'now') {
      if (i > 0) throw badRequest(`${label}: only the first step can start now`);
      runAt = now;
    } else {
      runAt = Math.round(step.at);
      if (runAt < now - PAST_GRACE_MS) throw badRequest(`${label}: that time has already passed. Pick a time in the future.`);
      if (i === 0 && runAt < now) runAt = now;
      if (runAt > now + MAX_AHEAD_MS) throw badRequest(`${label}: plans can run up to a year ahead`);
    }

    const prev = out[i - 1];
    if (prev) {
      if (weight < prev.weight) {
        throw badRequest(
          `${label} goes down from ${formatStepPercent(weightToPercent(prev.weight))} to ${formatStepPercent(pct)}. Percentages in a plan can only stay the same or go up.`,
        );
      }
      if (runAt <= prev.runAt) throw badRequest(`${label} must come after step ${i}`);
      if (runAt - prev.runAt < MIN_STEP_GAP_MS) {
        throw badRequest(`${label}: leave at least 15 minutes after step ${i}`);
      }
    }
    out.push({ weight, runAt });
  });
  return out;
}

function toDto(row: PlanWithSteps): PlanDto {
  const steps = [...(row.steps ?? [])].sort((a, b) => n(a.position) - n(b.position));
  const applied = steps.filter((s) => s.status === 'applied');
  const next = steps.find((s) => s.status === 'pending' || s.status === 'running');
  const lastAt = nOrNull(row.last_step_at);
  return {
    id: row.id,
    flagKey: row.flag_key,
    environment: { key: row.env_key, name: row.env_name },
    variation: row.variation,
    otherVariation: row.other_variation,
    status: row.status,
    pausedReason: row.paused_reason,
    steps: steps.map((s) => ({
      percentage: weightToPercent(s.weight),
      at: n(s.run_at),
      status: s.status === 'running' ? 'pending' : s.status,
      appliedAt: nOrNull(s.applied_at),
      error: s.error,
    })),
    currentPercentage: applied.length > 0 ? weightToPercent(applied[applied.length - 1]!.weight) : null,
    nextStepAt:
      row.status === 'running' && next
        ? Math.max(n(next.run_at), lastAt === null ? 0 : lastAt + MIN_STEP_GAP_MS)
        : null,
    createdBy: row.created_by_email,
    createdAt: n(row.created_at),
    updatedAt: n(row.updated_at),
    finishedAt: nOrNull(row.finished_at),
  };
}

const PLAN_SELECT = `
  SELECT p.*, e.key AS env_key, e.name AS env_name, f.key AS flag_key,
         (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.position)
            FROM toggle.rollout_plan_steps s WHERE s.plan_id = p.id) AS steps
    FROM toggle.rollout_plans p
    JOIN toggle.environments e ON e.id = p.environment_id
    JOIN toggle.flags f ON f.id = p.flag_id`;

async function getPlan(planId: string): Promise<PlanDto> {
  const row = await maybeOne<PlanWithSteps>(`${PLAN_SELECT} WHERE p.id = $1`, [planId]);
  if (!row) throw notFound('Rollout plan not found');
  return toDto(row);
}

/** Newest first, finished ones included. */
export async function listRolloutPlans(flagId: string, orgId: string): Promise<PlanDto[]> {
  const rows = await query<PlanWithSteps>(
    `${PLAN_SELECT} WHERE p.flag_id = $1 AND p.org_id = $2 ORDER BY p.created_at DESC, p.id DESC LIMIT ${LIST_LIMIT}`,
    [flagId, orgId],
  );
  return rows.map(toDto);
}

/** Which variation is rolled out and which one the rest get. */
function resolveVariations(
  flag: FlagRow,
  offVariation: string,
  input: { variation?: string; otherVariation?: string },
): { variation: string; other: string } {
  const variations = flag.variations as Variation[];
  if (variations.length < 2) throw badRequest('A gradual rollout needs a flag with at least two variations');
  const has = (key: string) => variations.some((v) => v.key === key);

  let variation = input.variation;
  if (!variation) {
    if (flag.value_type !== 'boolean') {
      throw badRequest('Choose which variation to roll out, for example { "variation": "dark" }');
    }
    variation = variations.find((v) => v.value === true)?.key ?? variations[0]!.key;
  }
  if (!has(variation)) throw badRequest(`This flag has no variation "${variation}"`);

  let other = input.otherVariation;
  if (!other) {
    if (flag.value_type === 'boolean') other = variations.find((v) => v.key !== variation && v.value === false)?.key;
    if (!other && offVariation !== variation && has(offVariation)) other = offVariation;
    other ??= variations.find((v) => v.key !== variation)!.key;
  }
  if (!has(other)) throw badRequest(`This flag has no variation "${other}"`);
  if (other === variation) throw badRequest('The rest of everyone else need a different variation from the one being rolled out');
  return { variation, other };
}

// ---- create, pause, resume, cancel ---------------------------------------------

export async function createRolloutPlan(
  auth: AuthContext,
  flagAccess: FlagAccess,
  envAccess: EnvironmentAccess,
  input: RolloutPlanInput,
  now = Date.now(),
): Promise<PlanDto> {
  const env = envAccess.environment;
  // Enforced, not the raw setting: after a downgrade from Team, review no longer applies.
  const review = await loadReviewRequirement(env.id, flagAccess.org.plan);
  assertCanManagePlan(flagAccess.role, { ...env, requires_review: review.enforced }, 'create');

  const current = await maybeOne<{ off_variation: string; default_serve: ServeSpec }>(
    'SELECT off_variation, default_serve FROM toggle.flag_configs WHERE flag_id = $1 AND environment_id = $2',
    [flagAccess.flag.id, env.id],
  );
  if (!current) throw notFound('Flag configuration not found');

  const { variation, other } = resolveVariations(flagAccess.flag, current.off_variation, input);
  const steps = validatePlanSteps(input.steps, now);
  const bucketBy = current.default_serve.kind === 'rollout' && current.default_serve.bucketBy ? current.default_serve.bucketBy : 'key';

  const active = await maybeOne<{ id: string }>(
    `SELECT id FROM toggle.rollout_plans WHERE flag_id = $1 AND environment_id = $2 AND status IN ('running', 'paused')`,
    [flagAccess.flag.id, env.id],
  );
  const busy = () =>
    conflict(`This flag already has a rollout plan in ${env.name}. Cancel it before planning another.`, {
      planId: active?.id,
    });
  if (active) throw busy();

  const id = newId('rlp');
  try {
    await query(
      `WITH plan AS (
         INSERT INTO toggle.rollout_plans
           (id, org_id, project_id, environment_id, flag_id, variation, other_variation, bucket_by, status,
            expected_serve, created_by, created_by_email, created_role, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'running', $9::jsonb, $10, $11, $12, $13, $13)
         RETURNING id
       )
       INSERT INTO toggle.rollout_plan_steps (plan_id, position, weight, run_at)
       SELECT plan.id, s.position, s.weight, s.run_at
         FROM plan, jsonb_to_recordset($14::jsonb) AS s(position int, weight int, run_at bigint)`,
      [
        id,
        flagAccess.org.id,
        flagAccess.project.id,
        env.id,
        flagAccess.flag.id,
        variation,
        other,
        bucketBy,
        jsonb(current.default_serve),
        auth.user.id,
        auth.user.email ?? '',
        flagAccess.role,
        now,
        jsonb(steps.map((s, i) => ({ position: i, weight: s.weight, run_at: s.runAt }))),
      ],
    );
  } catch (err) {
    if (isUniqueViolation(err)) throw busy();
    throw err;
  }

  const ramp = steps
    .map((s, i) => `${formatStepPercent(weightToPercent(s.weight))} ${i === 0 && s.runAt <= now ? 'now' : `at ${utc(s.runAt)}`}`)
    .join(', ');
  await recordAudit({
    orgId: flagAccess.org.id,
    projectId: flagAccess.project.id,
    environmentId: env.id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'rollout_plan.created',
    resourceType: 'flag_config',
    resourceId: `${flagAccess.flag.id}:${env.id}`,
    summary: `Planned a gradual rollout of "${flagAccess.flag.key}" in ${env.key}: ${ramp}`,
    after: { planId: id, variation, otherVariation: other, steps: steps.map((s) => ({ weight: s.weight, runAt: s.runAt })) },
  });

  // A first step of "now" goes live in this request.
  if (steps[0]!.runAt <= now) await runDueRolloutSteps({ flagId: flagAccess.flag.id, now });
  return getPlan(id);
}

async function loadPlanForChange(flagAccess: FlagAccess, planId: string) {
  const row = await maybeOne<PlanRow & { env_key: string; env_name: string; is_protected: boolean }>(
    `SELECT p.*, e.key AS env_key, e.name AS env_name, e.is_protected
       FROM toggle.rollout_plans p
       JOIN toggle.environments e ON e.id = p.environment_id
      WHERE p.id = $1 AND p.flag_id = $2 AND p.org_id = $3`,
    [planId, flagAccess.flag.id, flagAccess.org.id],
  );
  if (!row) throw notFound('Rollout plan not found');
  assertCanManagePlan(flagAccess.role, { is_protected: row.is_protected, name: row.env_name }, 'change');
  return row;
}

function finishedConflict(status: PlanStatus): HttpError {
  if (status === 'completed') return conflict('This rollout has already finished', { status });
  if (status === 'cancelled') return conflict('This rollout was cancelled', { status });
  if (status === 'paused') return conflict('This rollout is already paused', { status });
  return conflict('This rollout is already running', { status });
}

async function auditPlan(
  plan: Pick<PlanRow, 'org_id' | 'project_id' | 'environment_id' | 'flag_id' | 'id'>,
  actor: { id: string; email?: string },
  action: string,
  summary: string,
  after?: Record<string, unknown>,
) {
  await recordAudit({
    orgId: plan.org_id,
    projectId: plan.project_id,
    environmentId: plan.environment_id,
    actorId: actor.id,
    actorEmail: actor.email,
    action,
    resourceType: 'flag_config',
    resourceId: `${plan.flag_id}:${plan.environment_id}`,
    summary,
    after: { planId: plan.id, ...after },
  });
}

export async function pauseRolloutPlan(auth: AuthContext, flagAccess: FlagAccess, planId: string): Promise<PlanDto> {
  const existing = await loadPlanForChange(flagAccess, planId);
  const now = Date.now();
  const row = await maybeOne<PlanRow>(
    `UPDATE toggle.rollout_plans SET status = 'paused', paused_reason = $2, updated_at = $3
      WHERE id = $1 AND status = 'running' RETURNING *`,
    [planId, `Paused by ${actorLabel(auth)}`, now],
  );
  if (!row) throw finishedConflict(existing.status);
  await auditPlan(
    row,
    { id: auth.user.id, email: auth.user.email },
    'rollout_plan.paused',
    `Paused the gradual rollout of "${flagAccess.flag.key}" in ${existing.env_key}`,
  );
  return getPlan(planId);
}

export async function resumeRolloutPlan(auth: AuthContext, flagAccess: FlagAccess, planId: string): Promise<PlanDto> {
  const existing = await loadPlanForChange(flagAccess, planId);
  const now = Date.now();
  // Whatever "everyone else" is now becomes the plan's baseline, so a change made
  // while it was paused doesn't pause it again; the next step replaces it.
  const row = await maybeOne<PlanRow>(
    `UPDATE toggle.rollout_plans p
        SET status = 'running', paused_reason = NULL, updated_at = $2, expected_serve = fc.default_serve
       FROM toggle.flag_configs fc
      WHERE p.id = $1 AND p.status = 'paused'
        AND fc.flag_id = p.flag_id AND fc.environment_id = p.environment_id
      RETURNING p.*`,
    [planId, now],
  );
  if (!row) throw finishedConflict(existing.status);
  await auditPlan(
    row,
    { id: auth.user.id, email: auth.user.email },
    'rollout_plan.resumed',
    `Resumed the gradual rollout of "${flagAccess.flag.key}" in ${existing.env_key}`,
  );

  // Nothing left to run (the remaining steps failed): the plan is done.
  const completed = await maybeOne<PlanRow>(
    `UPDATE toggle.rollout_plans p SET status = 'completed', finished_at = $2, updated_at = $2
      WHERE p.id = $1 AND p.status = 'running'
        AND NOT EXISTS (SELECT 1 FROM toggle.rollout_plan_steps s WHERE s.plan_id = p.id AND s.status IN ('pending', 'running'))
      RETURNING *`,
    [planId, now],
  );
  if (completed) {
    await auditPlan(
      completed,
      { id: ROLLOUT_ACTOR_ID, email: completed.created_by_email },
      'rollout_plan.completed',
      `Gradual rollout of "${flagAccess.flag.key}" in ${existing.env_key} finished`,
    );
  } else {
    // A step that came due while paused goes live now; later overdue ones follow 15 minutes apart.
    await runDueRolloutSteps({ flagId: flagAccess.flag.id, now });
  }
  return getPlan(planId);
}

export async function cancelRolloutPlan(auth: AuthContext, flagAccess: FlagAccess, planId: string): Promise<PlanDto> {
  const existing = await loadPlanForChange(flagAccess, planId);
  const now = Date.now();
  const row = await maybeOne<PlanRow>(
    `UPDATE toggle.rollout_plans
        SET status = 'cancelled', paused_reason = NULL, finished_at = $2, updated_at = $2
      WHERE id = $1 AND status IN ('running', 'paused') RETURNING *`,
    [planId, now],
  );
  if (!row) throw finishedConflict(existing.status);
  const skipped = await query<{ position: number }>(
    `UPDATE toggle.rollout_plan_steps SET status = 'skipped' WHERE plan_id = $1 AND status = 'pending' RETURNING position`,
    [planId],
  );
  await auditPlan(
    row,
    { id: auth.user.id, email: auth.user.email },
    'rollout_plan.cancelled',
    `Cancelled the gradual rollout of "${flagAccess.flag.key}" in ${existing.env_key}${
      skipped.length > 0 ? `; ${skipped.length} remaining ${skipped.length === 1 ? 'step' : 'steps'} won’t run` : ''
    }`,
  );
  return getPlan(planId);
}

// ---- applying due steps --------------------------------------------------------

export interface RolloutRunResult {
  claimed: number;
  applied: number;
  failed: number;
  /** Plans paused by this run because "everyone else" was changed outside them, or a step failed. */
  paused: number;
}

async function loadOrg(orgId: string): Promise<OrgRow | undefined> {
  return maybeOne<OrgRow>(
    `SELECT o.id, o.slug, o.name,
            coalesce(s.plan, 'free') AS plan,
            s.status AS subscription_status,
            s.seats,
            coalesce(s.cancel_at_period_end, false) AS cancel_at_period_end,
            s.current_period_end
       FROM x1991.organizations o
       LEFT JOIN x1991.subscriptions s ON s.org_id = o.id AND s.product = $2
      WHERE o.id = $1 AND o.deleted_at IS NULL`,
    [orgId, PRODUCT],
  );
}

function manualEditReason(envName: string): string {
  return `“Everyone else” in ${envName} was changed outside this plan, so it paused. Resume to carry on from the next step, which replaces that change.`;
}

function errorMessage(err: unknown): string {
  if (err instanceof HttpError) return err.message;
  return 'Something went wrong while publishing this step.';
}

/** Puts a claimed step back, untouched, for a later run. */
async function releaseStep(step: StepRow): Promise<void> {
  await query(
    `UPDATE toggle.rollout_plan_steps SET status = 'pending', claimed_at = NULL
      WHERE plan_id = $1 AND position = $2 AND status = 'running'`,
    [step.plan_id, step.position],
  );
}

async function pausePlanBySystem(planId: string, reason: string, now: number): Promise<PlanRow | undefined> {
  return maybeOne<PlanRow>(
    `UPDATE toggle.rollout_plans SET status = 'paused', paused_reason = $2, updated_at = $3
      WHERE id = $1 AND status = 'running' RETURNING *`,
    [planId, reason, now],
  );
}

async function applyStep(step: StepRow, runNow: number): Promise<'applied' | 'failed' | 'paused' | 'released'> {
  const loaded = await maybeOne<{
    plan: PlanRow;
    flag: FlagRow;
    environment: EnvironmentRow;
    project: ProjectRow;
    default_serve: ServeSpec | null;
    total: number;
  }>(
    `SELECT to_jsonb(p) AS plan, to_jsonb(f) AS flag, to_jsonb(e) - 'signing_private_key_enc' AS environment,
            to_jsonb(pr) AS project, fc.default_serve,
            (SELECT count(*)::int FROM toggle.rollout_plan_steps x WHERE x.plan_id = p.id) AS total
       FROM toggle.rollout_plans p
       JOIN toggle.flags f ON f.id = p.flag_id
       JOIN toggle.environments e ON e.id = p.environment_id
       JOIN toggle.projects pr ON pr.id = p.project_id
       LEFT JOIN toggle.flag_configs fc ON fc.flag_id = p.flag_id AND fc.environment_id = p.environment_id
      WHERE p.id = $1`,
    [step.plan_id],
  );
  if (!loaded) {
    await releaseStep(step);
    return 'released';
  }
  const { plan, flag, environment, project } = loaded;
  const label = `step ${n(step.position) + 1} of ${n(loaded.total)}`;
  const pct = weightToPercent(step.weight);
  // The run's clock, so spacing between steps is measured the same way it is checked.
  const now = () => Math.max(runNow, n(step.claimed_at ?? runNow));

  // Paused or cancelled after the claim: leave the step for later (cancel skips it).
  if (plan.status !== 'running') {
    await releaseStep(step);
    if (plan.status === 'cancelled') {
      await query(
        `UPDATE toggle.rollout_plan_steps SET status = 'skipped' WHERE plan_id = $1 AND position = $2 AND status = 'pending'`,
        [step.plan_id, step.position],
      );
    }
    return 'released';
  }

  // Someone changed "everyone else" since the plan last wrote it: pause instead of overwriting them.
  if (loaded.default_serve && canonical(loaded.default_serve) !== canonical(plan.expected_serve)) {
    await releaseStep(step);
    const paused = await pausePlanBySystem(plan.id, manualEditReason(environment.name), now());
    if (paused) {
      await auditPlan(
        paused,
        { id: ROLLOUT_ACTOR_ID, email: plan.created_by_email },
        'rollout_plan.paused',
        `Paused the gradual rollout of "${flag.key}" in ${environment.key}: “everyone else” was changed outside the plan`,
      );
    }
    return 'paused';
  }

  const serve = rolloutStepServe(plan.variation, plan.other_variation, pct, plan.bucket_by || 'key');
  const by = plan.created_by_email || 'a teammate';
  const what = flag.value_type === 'boolean' ? formatStepPercent(pct) : `${formatStepPercent(pct)} "${plan.variation}"`;

  let error: string | null = null;
  let version: number | null = null;
  try {
    const org = await loadOrg(plan.org_id);
    if (!org) throw notFound('The organisation no longer exists');
    if (flag.archived_at) throw badRequest('The flag was archived before this step was due');
    if (project.archived_at) throw badRequest('The project was archived before this step was due');
    const role = plan.created_role;
    const auth: AuthContext = {
      mode: config.authMode,
      user: { id: ROLLOUT_ACTOR_ID, email: plan.created_by_email, name: 'Rollout plan' },
      org,
      providerRole: null,
      role,
    };
    const flagAccess: FlagAccess = { org, role, project, flag };
    const envAccess: EnvironmentAccess = { org, role, project, environment };
    // reviewed: set by rollout plans. The plan was checked when it was created, so its steps skip review.
    const options = {
      audit: {
        action: 'rollout_plan.step_applied',
        summary: `Rollout plan moved "${flag.key}" to ${what} in ${environment.key} (${label}, planned by ${by})`,
        after: { planId: plan.id, step: n(step.position) + 1, percentage: pct, runAt: n(step.run_at), envName: environment.name },
      },
      reviewed: true,
    };
    const result = await updateFlagEnvironmentConfig(auth, flagAccess, envAccess, { defaultServe: serve }, options);
    version = n((result.config as { version?: unknown }).version);
  } catch (err) {
    error = errorMessage(err);
    if (!(err instanceof HttpError)) {
      console.error('[toggle] rollout step failed:', err instanceof Error ? err.message : 'unknown');
    }
  }

  const at = now();
  if (error === null) {
    const done = await maybeOne<{ status: PlanStatus; finished_at: number | null }>(
      `WITH s AS (
         UPDATE toggle.rollout_plan_steps SET status = 'applied', applied_at = $3, config_version = $4
          WHERE plan_id = $1 AND position = $2 AND status = 'running'
          RETURNING plan_id
       )
       UPDATE toggle.rollout_plans p
          SET expected_serve = $5::jsonb, last_step_at = $3, updated_at = $3,
              status = CASE WHEN p.status IN ('running', 'paused') AND NOT EXISTS (
                         SELECT 1 FROM toggle.rollout_plan_steps x
                          WHERE x.plan_id = p.id AND x.position <> $2 AND x.status IN ('pending', 'running'))
                       THEN 'completed' ELSE p.status END,
              finished_at = CASE WHEN p.status IN ('running', 'paused') AND NOT EXISTS (
                         SELECT 1 FROM toggle.rollout_plan_steps x
                          WHERE x.plan_id = p.id AND x.position <> $2 AND x.status IN ('pending', 'running'))
                       THEN $3 ELSE p.finished_at END
         FROM s
        WHERE p.id = s.plan_id
        RETURNING p.status, p.finished_at`,
      [step.plan_id, step.position, at, version, jsonb(serve)],
    );
    if (done?.status === 'completed' && n(done.finished_at) === at) {
      await auditPlan(
        plan,
        { id: ROLLOUT_ACTOR_ID, email: plan.created_by_email },
        'rollout_plan.completed',
        `Gradual rollout of "${flag.key}" in ${environment.key} finished at ${what} (planned by ${by})`,
      );
    }
    return 'applied';
  }

  await query(
    `UPDATE toggle.rollout_plan_steps SET status = 'failed', applied_at = $3, error = $4
      WHERE plan_id = $1 AND position = $2 AND status = 'running'`,
    [step.plan_id, step.position, at, error],
  );
  const reason = `Step ${n(step.position) + 1} (${formatStepPercent(pct)}) couldn’t be published: ${error.replace(/\.$/, '')}. Fix the flag, then resume to carry on from the next step.`;
  const paused = await pausePlanBySystem(plan.id, reason, at);
  await auditPlan(
    paused ?? plan,
    { id: ROLLOUT_ACTOR_ID, email: plan.created_by_email },
    'rollout_plan.step_failed',
    `Rollout plan couldn’t move "${flag.key}" to ${what} in ${environment.key} (${label}, planned by ${by}): ${error}`,
  ).catch(() => {});
  return 'failed';
}

/**
 * Applies every rollout step that is due, each exactly once, at most one per
 * plan per run. Also pauses running plans whose "everyone else" was changed
 * outside them, and fails steps whose claim was interrupted.
 */
export async function runDueRolloutSteps(
  options: { environmentId?: string; flagId?: string; now?: number; limit?: number } = {},
): Promise<RolloutRunResult> {
  const now = options.now ?? Date.now();
  const limit = Math.max(1, Math.min(options.limit ?? 25, 100));
  const result: RolloutRunResult = { claimed: 0, applied: 0, failed: 0, paused: 0 };

  // Optional narrowing on the plan, numbered after the fixed parameters.
  const scoped = (fixed: number) => {
    const clauses: string[] = [];
    const params: string[] = [];
    if (options.environmentId) {
      params.push(options.environmentId);
      clauses.push(`AND p.environment_id = $${fixed + params.length}`);
    }
    if (options.flagId) {
      params.push(options.flagId);
      clauses.push(`AND p.flag_id = $${fixed + params.length}`);
    }
    return { sql: clauses.join(' '), params };
  };

  // 1. Claims left behind by an interrupted run: whether they published is unknown, so never re-run them.
  {
    const s = scoped(2);
    const stale = await query<{ plan_id: string; position: number }>(
      `UPDATE toggle.rollout_plan_steps st
          SET status = 'failed', applied_at = $1,
              error = 'This step was interrupted while publishing.'
         FROM toggle.rollout_plans p
        WHERE p.id = st.plan_id AND st.status = 'running' AND st.claimed_at < $2 ${s.sql}
        RETURNING st.plan_id, st.position`,
      [now, now - STALE_CLAIM_MS, ...s.params],
    );
    for (const row of stale) {
      const paused = await pausePlanBySystem(
        row.plan_id,
        `Step ${n(row.position) + 1} was interrupted while publishing. Check “Everyone else”, then resume to carry on from the next step.`,
        now,
      );
      if (paused) result.paused++;
    }
  }

  // 2. Plans whose "everyone else" was changed outside them pause (skipping any mid-step).
  {
    const s = scoped(2);
    const edited = await query<PlanRow & { flag_key: string; env_key: string; env_name: string }>(
      `UPDATE toggle.rollout_plans p
          SET status = 'paused', updated_at = $1,
              paused_reason = replace($2, '%ENV%', e.name)
         FROM toggle.flag_configs fc, toggle.environments e, toggle.flags f
        WHERE fc.flag_id = p.flag_id AND fc.environment_id = p.environment_id
          AND e.id = p.environment_id AND f.id = p.flag_id
          AND p.status = 'running'
          AND fc.default_serve <> p.expected_serve
          AND NOT EXISTS (SELECT 1 FROM toggle.rollout_plan_steps x WHERE x.plan_id = p.id AND x.status = 'running')
          ${s.sql}
        RETURNING p.*, f.key AS flag_key, e.key AS env_key, e.name AS env_name`,
      [now, manualEditReason('%ENV%'), ...s.params],
    );
    for (const plan of edited) {
      result.paused++;
      await auditPlan(
        plan,
        { id: ROLLOUT_ACTOR_ID, email: plan.created_by_email },
        'rollout_plan.paused',
        `Paused the gradual rollout of "${plan.flag_key}" in ${plan.env_key}: “everyone else” was changed outside the plan`,
      ).catch(() => {});
    }
  }

  // 3. Claim the next due step of each running plan: earliest pending step only, 15 minutes after the last one.
  const s = scoped(3);
  const claimed = await query<StepRow>(
    `UPDATE toggle.rollout_plan_steps st
        SET status = 'running', claimed_at = $1
      WHERE (st.plan_id, st.position) IN (
              SELECT c.plan_id, c.position
                FROM toggle.rollout_plan_steps c
                JOIN toggle.rollout_plans p ON p.id = c.plan_id
               WHERE c.status = 'pending' AND c.run_at <= $1 AND p.status = 'running'
                 AND (p.last_step_at IS NULL OR p.last_step_at <= $1 - $3::bigint)
                 AND NOT EXISTS (
                       SELECT 1 FROM toggle.rollout_plan_steps e
                        WHERE e.plan_id = c.plan_id AND e.position < c.position AND e.status IN ('pending', 'running'))
                 ${s.sql}
               ORDER BY c.run_at ASC
               LIMIT $2
               FOR UPDATE OF c SKIP LOCKED
            )
        AND st.status = 'pending'
      RETURNING st.*`,
    [now, limit, MIN_STEP_GAP_MS, ...s.params],
  );
  result.claimed = claimed.length;
  claimed.sort((a, b) => n(a.run_at) - n(b.run_at));
  for (const step of claimed) {
    const outcome = await applyStep(step, now);
    if (outcome === 'applied') result.applied++;
    else if (outcome === 'failed') {
      result.failed++;
      result.paused++;
    } else if (outcome === 'paused') result.paused++;
  }
  return result;
}
