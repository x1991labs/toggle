import {
  validateFlagConfig,
  type Prerequisite,
  type ServeSpec,
  type TargetingRule,
  type Variation,
} from '@x1991/toggle-engine';
import { twoWayRollout } from '../lib/flag-describe.ts';
import type { Role } from '../lib/api-types.ts';
import type { AuthContext, EnvironmentAccess, EnvironmentRow, FlagAccess, FlagRow, ProjectRow } from './access.ts';
import { recordAudit } from './audit.ts';
import { jsonb, maybeOne, one, query } from './db.ts';
import { PRODUCT, config } from './env.ts';
import { HttpError, badRequest, conflict, forbidden, notFound } from './errors.ts';
import { loadReviewRequirement } from './environments.ts';
import { updateFlagEnvironmentConfig } from './flags.ts';
import { newId } from './ids.ts';
import type { OrgRow } from './platform.ts';
import { runDueRolloutSteps, type RolloutRunResult } from './rollout-plans.ts';

/** The targeting a person was editing, published as-is when the time comes. */
export interface DraftChange {
  enabled?: boolean;
  offVariation?: string;
  defaultServe?: ServeSpec;
  targets?: Record<string, string[]>;
  rules?: TargetingRule[];
  prerequisites?: Prerequisite[];
}

export type ScheduledChange =
  | { kind: 'draft'; draft: DraftChange }
  | { kind: 'turn_on' }
  | { kind: 'turn_off' }
  | { kind: 'rollout'; percentage: number };

export type ScheduleStatus = 'pending' | 'running' | 'applied' | 'cancelled' | 'failed';

interface ScheduleRow {
  id: string;
  org_id: string;
  project_id: string;
  environment_id: string;
  flag_id: string;
  kind: ScheduledChange['kind'];
  payload: ScheduledChange;
  summary: string;
  run_at: number;
  status: ScheduleStatus;
  created_by: string;
  created_by_email: string;
  created_role: Role;
  created_at: number;
  claimed_at: number | null;
  applied_at: number | null;
  cancelled_by: string | null;
  cancelled_at: number | null;
  error: string | null;
}

export interface ScheduleDto {
  id: string;
  envKey: string;
  envName: string;
  kind: ScheduledChange['kind'];
  summary: string;
  runAt: number;
  status: ScheduleStatus;
  createdByEmail: string;
  createdAt: number;
  appliedAt: number | null;
  error: string | null;
  change: ScheduledChange;
}

/** Actor recorded on changes the scheduler publishes. */
export const SCHEDULER_ACTOR_ID = 'system:scheduler';
export const MAX_PENDING_PER_FLAG_ENV = 20;
const MAX_AHEAD_MS = 366 * 24 * 60 * 60 * 1000;
const PAST_GRACE_MS = 60_000;
/** A claim older than this was interrupted (the isolate died mid-apply); it is marked failed, never re-run. */
const STALE_CLAIM_MS = 10 * 60_000;
const SDK_THROTTLE_MS = 15_000;

export function summarizeChange(change: ScheduledChange): string {
  switch (change.kind) {
    case 'turn_on':
      return 'Turn on';
    case 'turn_off':
      return 'Turn off';
    case 'rollout':
      return `Set rollout to ${change.percentage}%`;
    case 'draft':
      return 'Publish edited targeting';
  }
}

/** The partial config update a change stands for, against the flag's variations right now. */
export function resolveChange(change: ScheduledChange, variations: Variation[]): DraftChange {
  switch (change.kind) {
    case 'turn_on':
      return { enabled: true };
    case 'turn_off':
      return { enabled: false };
    case 'rollout':
      if (variations.length < 2) throw badRequest('A percentage rollout needs at least two variations');
      return { defaultServe: twoWayRollout(variations, change.percentage) };
    case 'draft':
      return change.draft;
  }
}

function toDto(row: ScheduleRow & { env_key: string; env_name: string }): ScheduleDto {
  return {
    id: row.id,
    envKey: row.env_key,
    envName: row.env_name,
    kind: row.kind,
    summary: row.summary,
    runAt: Number(row.run_at),
    status: row.status,
    createdByEmail: row.created_by_email,
    createdAt: Number(row.created_at),
    appliedAt: row.applied_at === null ? null : Number(row.applied_at),
    error: row.error,
    change: row.payload,
  };
}

function envLabel(env: Pick<EnvironmentRow, 'name'>): string {
  return env.name;
}

async function currentConfig(flagId: string, environmentId: string) {
  const row = await maybeOne<{
    enabled: boolean;
    off_variation: string;
    default_serve: ServeSpec;
    targets: Record<string, string[]>;
    rules: TargetingRule[];
    prerequisites: Prerequisite[];
  }>('SELECT * FROM toggle.flag_configs WHERE flag_id = $1 AND environment_id = $2', [flagId, environmentId]);
  if (!row) throw notFound('Flag configuration not found');
  return row;
}

/** Checks a change would publish cleanly today, so mistakes show up when scheduling, not at run time. */
async function validateChange(flag: FlagRow, env: EnvironmentRow, change: DraftChange): Promise<void> {
  const current = await currentConfig(flag.id, env.id);
  const segments = await query<{ key: string }>('SELECT key FROM toggle.segments WHERE environment_id = $1', [env.id]);
  const issues = validateFlagConfig(
    {
      key: flag.key,
      valueType: flag.value_type,
      variations: flag.variations as Variation[],
      offVariation: change.offVariation ?? current.off_variation,
      defaultServe: change.defaultServe ?? current.default_serve,
      targets: change.targets ?? current.targets,
      rules: change.rules ?? current.rules,
      prerequisites: change.prerequisites ?? current.prerequisites,
    },
    new Set(segments.map((s) => s.key)),
  );
  if (issues.length > 0) throw badRequest(issues[0]!.message, { issues });
}

export function assertCanChangeEnvironment(role: Role, env: Pick<EnvironmentRow, 'is_protected' | 'name'>): void {
  if (role === 'viewer') throw forbidden('Viewers can’t change targeting. Ask an admin for member access.');
  if (env.is_protected && role !== 'admin') throw forbidden(`Only admins can change ${envLabel(env)}`);
}

export async function createSchedule(
  auth: AuthContext,
  flagAccess: FlagAccess,
  envAccess: EnvironmentAccess,
  input: { runAt: number; change: ScheduledChange },
  now = Date.now(),
): Promise<ScheduleDto> {
  const env = envAccess.environment;
  assertCanChangeEnvironment(flagAccess.role, env);
  // A scheduled change skips review when it runs, so in a reviewed environment only
  // admins may schedule one. Turning the flag off never needs review.
  if (input.change.kind !== 'turn_off' && flagAccess.role !== 'admin') {
    const review = await loadReviewRequirement(env.id, flagAccess.org.plan);
    if (review.enforced) {
      throw forbidden(
        `Changes in ${env.name} need review, so only admins can schedule them. Submit the change for review instead.`,
      );
    }
  }

  if (!Number.isFinite(input.runAt)) throw badRequest('Pick a date and time for the change');
  if (input.runAt < now - PAST_GRACE_MS) throw badRequest('That time has already passed. Pick a time in the future.');
  if (input.runAt > now + MAX_AHEAD_MS) throw badRequest('Changes can be scheduled up to a year ahead');

  const pending = await one<{ count: number }>(
    `SELECT count(*)::int AS count FROM toggle.scheduled_flag_changes
      WHERE flag_id = $1 AND environment_id = $2 AND status = 'pending'`,
    [flagAccess.flag.id, env.id],
  );
  if (pending.count >= MAX_PENDING_PER_FLAG_ENV) {
    throw conflict(
      `This flag already has ${MAX_PENDING_PER_FLAG_ENV} changes waiting in ${env.name}. Cancel one before adding another.`,
    );
  }

  const resolved = resolveChange(input.change, flagAccess.flag.variations as Variation[]);
  await validateChange(flagAccess.flag, env, resolved);

  const id = newId('sch');
  const summary = summarizeChange(input.change);
  const row = await one<ScheduleRow>(
    `INSERT INTO toggle.scheduled_flag_changes
       (id, org_id, project_id, environment_id, flag_id, kind, payload, summary, run_at, status, created_by, created_by_email, created_role, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, 'pending', $10, $11, $12, $13)
     RETURNING *`,
    [
      id,
      flagAccess.org.id,
      flagAccess.project.id,
      env.id,
      flagAccess.flag.id,
      input.change.kind,
      jsonb(input.change),
      summary,
      Math.round(input.runAt),
      auth.user.id,
      auth.user.email ?? '',
      flagAccess.role,
      now,
    ],
  );

  await recordAudit({
    orgId: flagAccess.org.id,
    projectId: flagAccess.project.id,
    environmentId: env.id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'flag_schedule.created',
    resourceType: 'flag_config',
    resourceId: `${flagAccess.flag.id}:${env.id}`,
    summary: `Scheduled "${summary}" for "${flagAccess.flag.key}" in ${env.key}, due ${new Date(Number(row.run_at)).toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    after: { scheduleId: id, runAt: Number(row.run_at), change: input.change },
  });

  return toDto({ ...row, env_key: env.key, env_name: env.name });
}

export async function listSchedules(flagId: string, orgId: string, now = Date.now()): Promise<ScheduleDto[]> {
  const rows = await query<ScheduleRow & { env_key: string; env_name: string }>(
    `SELECT s.*, e.key AS env_key, e.name AS env_name
       FROM toggle.scheduled_flag_changes s
       JOIN toggle.environments e ON e.id = s.environment_id
      WHERE s.flag_id = $1 AND s.org_id = $2
        AND (s.status IN ('pending', 'running') OR (s.status = 'failed' AND s.run_at > $3))
      ORDER BY s.run_at ASC, s.created_at ASC
      LIMIT 100`,
    [flagId, orgId, now - 14 * 24 * 60 * 60 * 1000],
  );
  return rows.map(toDto);
}

export async function cancelSchedule(auth: AuthContext, flagAccess: FlagAccess, scheduleId: string): Promise<ScheduleDto> {
  const existing = await maybeOne<ScheduleRow & { env_key: string; env_name: string; is_protected: boolean }>(
    `SELECT s.*, e.key AS env_key, e.name AS env_name, e.is_protected
       FROM toggle.scheduled_flag_changes s
       JOIN toggle.environments e ON e.id = s.environment_id
      WHERE s.id = $1 AND s.flag_id = $2 AND s.org_id = $3`,
    [scheduleId, flagAccess.flag.id, flagAccess.org.id],
  );
  if (!existing) throw notFound('Scheduled change not found');
  assertCanChangeEnvironment(flagAccess.role, { is_protected: existing.is_protected, name: existing.env_name });

  const now = Date.now();
  const row = await maybeOne<ScheduleRow>(
    `UPDATE toggle.scheduled_flag_changes
        SET status = 'cancelled', cancelled_by = $2, cancelled_at = $3
      WHERE id = $1 AND status = 'pending'
      RETURNING *`,
    [scheduleId, auth.user.id, now],
  );
  if (!row) {
    const why =
      existing.status === 'cancelled'
        ? 'This change was already cancelled'
        : existing.status === 'failed'
          ? 'This change already ran and failed, so there is nothing to cancel'
          : 'This change has already run';
    throw conflict(why, { status: existing.status });
  }

  await recordAudit({
    orgId: flagAccess.org.id,
    projectId: flagAccess.project.id,
    environmentId: row.environment_id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'flag_schedule.cancelled',
    resourceType: 'flag_config',
    resourceId: `${flagAccess.flag.id}:${row.environment_id}`,
    summary: `Cancelled scheduled "${row.summary}" for "${flagAccess.flag.key}" in ${existing.env_key}`,
  });

  return toDto({ ...row, env_key: existing.env_key, env_name: existing.env_name });
}

// ---- applying due changes ----------------------------------------------------

export interface RunResult {
  claimed: number;
  applied: number;
  failed: number;
  /** Gradual rollout steps, which run on the same triggers (see rollout-plans.ts). */
  rollouts?: RolloutRunResult;
}

function errorMessage(err: unknown): string {
  if (err instanceof HttpError) return err.message;
  return 'Something went wrong while publishing this change. Check the flag and schedule it again.';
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

async function finish(row: ScheduleRow, status: 'applied' | 'failed', error: string | null, now: number): Promise<boolean> {
  const updated = await maybeOne<{ id: string }>(
    `UPDATE toggle.scheduled_flag_changes
        SET status = $2, applied_at = $3, error = $4
      WHERE id = $1 AND status = 'running'
      RETURNING id`,
    [row.id, status, now, error],
  );
  return Boolean(updated);
}

async function applyOne(row: ScheduleRow): Promise<'applied' | 'failed'> {
  const loaded = await maybeOne<{ flag: FlagRow; environment: EnvironmentRow; project: ProjectRow }>(
    `SELECT to_jsonb(f) AS flag, to_jsonb(e) - 'signing_private_key_enc' AS environment, to_jsonb(p) AS project
       FROM toggle.flags f
       JOIN toggle.environments e ON e.id = $2
       JOIN toggle.projects p ON p.id = f.project_id
      WHERE f.id = $1 AND f.org_id = $3`,
    [row.flag_id, row.environment_id, row.org_id],
  );
  const org = await loadOrg(row.org_id);
  const by = row.created_by_email || 'a teammate';

  let error: string | null = null;
  let envName = loaded?.environment.name ?? 'this environment';
  let envKey = loaded?.environment.key ?? row.environment_id;
  try {
    if (!loaded || !org) throw notFound('The flag or environment no longer exists');
    if (loaded.flag.archived_at) throw badRequest('The flag was archived before this change was due');
    if (loaded.project.archived_at) throw badRequest('The project was archived before this change was due');
    envName = loaded.environment.name;
    envKey = loaded.environment.key;

    const auth: AuthContext = {
      mode: config.authMode,
      user: { id: SCHEDULER_ACTOR_ID, email: row.created_by_email, name: 'Scheduled change' },
      org,
      providerRole: null,
      role: row.created_role,
    };
    const flagAccess: FlagAccess = { org, role: row.created_role, project: loaded.project, flag: loaded.flag };
    const envAccess: EnvironmentAccess = {
      org,
      role: row.created_role,
      project: loaded.project,
      environment: loaded.environment,
    };
    const input = resolveChange(row.payload, loaded.flag.variations as Variation[]);
    await updateFlagEnvironmentConfig(auth, flagAccess, envAccess, input, {
      // Only admins can schedule into a reviewed environment (see createSchedule).
      reviewed: row.created_role === 'admin',
      audit: {
        action: 'flag_schedule.applied',
        summary: `Scheduler published "${row.summary}" for "${loaded.flag.key}" in ${envKey} (scheduled by ${by})`,
        after: { scheduleId: row.id, runAt: Number(row.run_at), envName },
      },
    });
  } catch (err) {
    error = errorMessage(err);
    if (!(err instanceof HttpError)) console.error('[toggle] scheduled change failed:', err instanceof Error ? err.message : err);
  }

  const now = Date.now();
  const status = error ? 'failed' : 'applied';
  await finish(row, status, error, now);

  // A successful run is recorded by updateFlagEnvironmentConfig itself, as one entry.
  if (!error) return status;
  const flagKey = loaded?.flag.key ?? row.flag_id;
  await recordAudit({
    orgId: row.org_id,
    projectId: row.project_id,
    environmentId: row.environment_id,
    actorId: SCHEDULER_ACTOR_ID,
    actorEmail: row.created_by_email,
    action: 'flag_schedule.failed',
    resourceType: 'flag_config',
    resourceId: `${row.flag_id}:${row.environment_id}`,
    summary: `Scheduled "${row.summary}" for "${flagKey}" in ${envKey} failed: ${error} (scheduled by ${by})`,
    after: { scheduleId: row.id, runAt: Number(row.run_at), envName },
  }).catch(() => {});
  return status;
}

/**
 * Applies every change that is due, each exactly once. Rows are claimed with a
 * single UPDATE ... WHERE status = 'pending' AND run_at <= now RETURNING, so two
 * callers racing (SDK polls, dashboard reads, cron) never claim the same row.
 */
export async function runDueSchedules(
  options: { environmentId?: string; flagId?: string; now?: number; limit?: number } = {},
): Promise<RunResult> {
  const now = options.now ?? Date.now();
  const limit = Math.max(1, Math.min(options.limit ?? 25, 100));

  // Optional narrowing, numbered after the two fixed parameters ($1 = now, $2 = limit or stale cutoff).
  const scope: string[] = [];
  const scopeParams: string[] = [];
  if (options.environmentId) {
    scopeParams.push(options.environmentId);
    scope.push(`AND environment_id = $${scopeParams.length + 2}`);
  }
  if (options.flagId) {
    scopeParams.push(options.flagId);
    scope.push(`AND flag_id = $${scopeParams.length + 2}`);
  }

  // Claims left behind by an interrupted run: whether they published is unknown, so never re-run them.
  await query(
    `UPDATE toggle.scheduled_flag_changes
        SET status = 'failed', applied_at = $1,
            error = 'This change was interrupted while publishing. Check the flag, then schedule it again if needed.'
      WHERE status = 'running' AND claimed_at < $2 ${scope.join(' ')}`,
    [now, now - STALE_CLAIM_MS, ...scopeParams],
  );

  const claimed = await query<ScheduleRow>(
    `UPDATE toggle.scheduled_flag_changes
        SET status = 'running', claimed_at = $1
      WHERE id IN (
              SELECT id FROM toggle.scheduled_flag_changes
               WHERE status = 'pending' AND run_at <= $1 ${scope.join(' ')}
               ORDER BY run_at ASC, created_at ASC
               LIMIT $2
               FOR UPDATE SKIP LOCKED
            )
        AND status = 'pending'
      RETURNING *`,
    [now, limit, ...scopeParams],
  );

  const result: RunResult = { claimed: claimed.length, applied: 0, failed: 0 };
  claimed.sort((a, b) => Number(a.run_at) - Number(b.run_at) || Number(a.created_at) - Number(b.created_at));
  for (const row of claimed) {
    const status = await applyOne(row);
    result[status === 'applied' ? 'applied' : 'failed']++;
  }

  // Rollout plan steps go after scheduled changes, so a scheduled edit to "everyone else" pauses the plan first.
  try {
    result.rollouts = await runDueRolloutSteps({
      environmentId: options.environmentId,
      flagId: options.flagId,
      now,
      limit,
    });
  } catch (err) {
    console.error('[toggle] rollout steps check failed:', err instanceof Error ? err.message : 'unknown');
  }
  return result;
}

const lastEnvironmentRun = new Map<string, number>();

/**
 * Cheap enough for every SDK request: at most one check per environment per
 * isolate every 15 seconds, and never throws into the caller.
 */
export async function runDueSchedulesForSdk(environmentId: string, now = Date.now()): Promise<RunResult | null> {
  const last = lastEnvironmentRun.get(environmentId);
  if (last !== undefined && now - last < SDK_THROTTLE_MS) return null;
  if (lastEnvironmentRun.size > 10_000) lastEnvironmentRun.clear();
  lastEnvironmentRun.set(environmentId, now);
  try {
    return await runDueSchedules({ environmentId, now });
  } catch (err) {
    console.error('[toggle] scheduled changes check failed:', err instanceof Error ? err.message : 'unknown');
    return null;
  }
}

export function resetScheduleThrottleForTests(): void {
  lastEnvironmentRun.clear();
}
