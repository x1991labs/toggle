import { KEY_PATTERN } from '@x1991/toggle-engine';
import type { AuthContext, EnvironmentAccess, EnvironmentRow, ProjectAccess } from './access.ts';
import { getRulesetStore } from './adapters/ruleset-store/index.ts';
import { recordAudit } from './audit.ts';
import { compileAndPublishEnvironment } from './compiler.ts';
import { randomToken } from './crypto.ts';
import { exec, jsonb, maybeOne, one, query, tx } from './db.ts';
import { getPlan, hasCapability, requireCapability } from './entitlements.ts';
import { PRODUCT } from './env.ts';
import { badRequest, conflict, HttpError, quotaExceeded } from './errors.ts';
import { newId } from './ids.ts';

export interface EnvironmentDto {
  id: string;
  org_id: string;
  project_id: string;
  key: string;
  name: string;
  is_protected: boolean;
  /** "Changes need a review" is switched on for this environment (stored setting). */
  requires_review: boolean;
  /** Whether the review rule applies now: it is on and the org's plan includes change approvals. */
  reviewEnforced: boolean;
  sort_order: number;
  ruleset_version: number;
  /** Ed25519 public key SDKs use to verify signed rulesets; null until the environment has one. */
  signing_public_key: string | null;
  created_at: number;
  updated_at: number;
}

/*
 * Columns are listed rather than `*` so that secret columns (such as a signing
 * private key) can never reach the dashboard, the audit log or webhooks.
 * `signing_public_key` is read through to_jsonb so this works whether or not
 * the migration that adds it has run.
 */
const ENV_COLUMNS = `e.id, e.org_id, e.project_id, e.key, e.name, e.is_protected, e.requires_review, e.sort_order, e.ruleset_version,
  to_jsonb(e) ->> 'signing_public_key' AS signing_public_key, e.created_at, e.updated_at`;

// ---- change approvals ------------------------------------------------------------

/** The org's current Toggle plan id, read the same way sessions read it. */
export async function orgPlan(orgId: string): Promise<string> {
  const row = await maybeOne<{ plan: string }>(
    'SELECT plan FROM x1991.subscriptions WHERE org_id = $1 AND product = $2',
    [orgId, PRODUCT],
  );
  return row?.plan ?? 'free';
}

/** A stored "Changes need a review" setting only applies while the plan includes change approvals. */
export function isReviewEnforced(requiresReview: boolean | null | undefined, plan: string | null | undefined): boolean {
  return Boolean(requiresReview) && hasCapability(plan, 'change_approvals');
}

/** Reads the setting from the database, so callers can't pass a stale or hand-built row. */
export async function loadReviewRequirement(
  environmentId: string,
  plan: string | null | undefined,
): Promise<{ requiresReview: boolean; enforced: boolean }> {
  const row = await maybeOne<{ requires_review: boolean }>(
    'SELECT requires_review FROM toggle.environments WHERE id = $1',
    [environmentId],
  );
  const requiresReview = Boolean(row?.requires_review);
  return { requiresReview, enforced: isReviewEnforced(requiresReview, plan) };
}

export function reviewRequiredError(env: { key: string; name: string }): HttpError {
  return new HttpError(409, 'review_required', `Changes to ${env.name} need a review. Submit them as a change request.`, {
    reason: 'review_required',
    environment: env.key,
    environmentName: env.name,
  });
}

/** Strips anything but the public fields from an environment row (e.g. one loaded with to_jsonb). */
export function publicEnvironment(
  row: EnvironmentRow & { signing_public_key?: unknown; requires_review?: boolean },
  plan?: string | null,
): EnvironmentDto {
  return {
    id: row.id,
    org_id: row.org_id,
    project_id: row.project_id,
    key: row.key,
    name: row.name,
    is_protected: row.is_protected,
    requires_review: Boolean(row.requires_review),
    reviewEnforced: isReviewEnforced(row.requires_review, plan),
    sort_order: row.sort_order,
    ruleset_version: row.ruleset_version,
    signing_public_key: typeof row.signing_public_key === 'string' ? row.signing_public_key : null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

type EnvironmentColumns = Omit<EnvironmentDto, 'reviewEnforced'>;

const withEnforcement = (row: EnvironmentColumns, plan: string): EnvironmentDto => ({
  ...row,
  requires_review: Boolean(row.requires_review),
  reviewEnforced: isReviewEnforced(row.requires_review, plan),
});

export async function listEnvironments(projectId: string, orgId: string, plan?: string) {
  const [rows, resolvedPlan] = await Promise.all([
    query<EnvironmentColumns>(
      `SELECT ${ENV_COLUMNS} FROM toggle.environments e
        WHERE e.project_id = $1 AND e.org_id = $2
        ORDER BY e.sort_order ASC, e.created_at ASC`,
      [projectId, orgId],
    ),
    plan !== undefined ? Promise.resolve(plan) : orgPlan(orgId),
  ]);
  return rows.map((row) => withEnforcement(row, resolvedPlan));
}

async function getEnvironmentDto(id: string, plan: string): Promise<EnvironmentDto> {
  const row = await one<EnvironmentColumns>(`SELECT ${ENV_COLUMNS} FROM toggle.environments e WHERE e.id = $1`, [id]);
  return withEnforcement(row, plan);
}

export async function createEnvironment(
  auth: AuthContext,
  access: ProjectAccess,
  input: { key: string; name: string; isProtected?: boolean; cloneFromEnvironmentId?: string },
) {
  const key = input.key.trim().toLowerCase();
  if (!KEY_PATTERN.test(key)) {
    throw badRequest('Invalid environment key');
  }

  const plan = getPlan(access.org.plan);
  if (plan.limits.environmentsPerProject !== null) {
    const countRow = await one<{ count: number }>(
      'SELECT count(*)::int AS count FROM toggle.environments WHERE project_id = $1',
      [access.project.id],
    );
    if (countRow.count >= plan.limits.environmentsPerProject) {
      throw quotaExceeded(
        `Your ${plan.name} plan allows up to ${plan.limits.environmentsPerProject} environments per project. Upgrade to Pro for unlimited environments.`,
        { limit: plan.limits.environmentsPerProject },
      );
    }
  }

  if (input.isProtected) {
    requireCapability(access.org.plan, 'protected_environments', 'Protected environments require Pro or Team');
  }

  const existing = await maybeOne<{ id: string }>(
    'SELECT id FROM toggle.environments WHERE project_id = $1 AND key = $2',
    [access.project.id, key],
  );
  if (existing) throw conflict(`Environment "${key}" already exists in this project`);

  const now = Date.now();
  const envId = newId('env');

  await tx(async (q) => {
    const maxOrder = await q.query<{ m: number }>(
      'SELECT coalesce(max(sort_order), -1)::int AS m FROM toggle.environments WHERE project_id = $1',
      [access.project.id],
    );
    const sortOrder = (maxOrder[0]?.m ?? -1) + 1;

    await q.exec(
      `INSERT INTO toggle.environments (id, org_id, project_id, key, name, is_protected, sort_order, ruleset_version, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 1, $8, $8)`,
      [envId, access.org.id, access.project.id, key, input.name.trim(), Boolean(input.isProtected), sortOrder, now],
    );

    // Provision default config rows for every existing active flag in the project
    const flags = await q.query<{
      id: string;
      variations: Array<{ key: string }>;
    }>('SELECT id, variations FROM toggle.flags WHERE project_id = $1 AND archived_at IS NULL', [access.project.id]);

    for (const f of flags) {
      const offVar = f.variations[1]?.key ?? f.variations[0]?.key ?? 'off';
      const defaultVar = f.variations[0]?.key ?? offVar;
      await q.exec(
        `INSERT INTO toggle.flag_configs (flag_id, environment_id, org_id, enabled, off_variation, default_serve, targets, rules, prerequisites, salt, version, updated_by, updated_at)
         VALUES ($1, $2, $3, false, $4, $5::jsonb, '{}'::jsonb, '[]'::jsonb, '[]'::jsonb, $6, 1, $7, $8)`,
        [
          f.id,
          envId,
          access.org.id,
          offVar,
          jsonb({ kind: 'variation', variation: defaultVar }),
          randomToken(8),
          auth.user.id,
          now,
        ],
      );
    }
  });

  await compileAndPublishEnvironment(envId);

  await recordAudit({
    orgId: access.org.id,
    projectId: access.project.id,
    environmentId: envId,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'environment.created',
    resourceType: 'environment',
    resourceId: envId,
    summary: `Created environment "${input.name.trim()}" (${key})`,
    after: { id: envId, key, name: input.name.trim(), isProtected: Boolean(input.isProtected) },
  });


  return getEnvironmentDto(envId, access.org.plan);
}

export async function updateEnvironment(
  auth: AuthContext,
  access: EnvironmentAccess,
  input: { name?: string; isProtected?: boolean; requiresReview?: boolean },
) {
  if (input.isProtected) {
    requireCapability(access.org.plan, 'protected_environments', 'Protected environments require Pro or Team');
  }
  // Turning reviews on needs Team; turning them off is always allowed, so a
  // workspace that moved off Team can still clear the stored setting.
  if (input.requiresReview) {
    requireCapability(
      access.org.plan,
      'change_approvals',
      'Change approvals are part of the Team plan. Upgrade in Settings to require reviews.',
    );
  }
  const now = Date.now();
  await one(
    `UPDATE toggle.environments
        SET name = COALESCE($3, name),
            is_protected = COALESCE($4, is_protected),
            requires_review = COALESCE($5, requires_review),
            updated_at = $6
      WHERE id = $1 AND org_id = $2
      RETURNING id`,
    [
      access.environment.id,
      access.org.id,
      input.name?.trim() ?? null,
      input.isProtected ?? null,
      input.requiresReview ?? null,
      now,
    ],
  );
  const updated = await getEnvironmentDto(access.environment.id, access.org.plan);
  const before = publicEnvironment(access.environment, access.org.plan);

  const renamed = before.name !== updated.name;
  const protectionChanged = before.is_protected !== updated.is_protected;
  const reviewChanged = before.requires_review !== updated.requires_review;
  const summary = renamed
    ? `Renamed environment "${before.name}" to "${updated.name}" (${updated.key})`
    : protectionChanged
      ? `${updated.is_protected ? 'Protected' : 'Unprotected'} environment "${updated.name}" (${updated.key})`
      : reviewChanged
        ? updated.requires_review
          ? `Required reviews for changes in "${updated.name}" (${updated.key})`
          : `Stopped requiring reviews for changes in "${updated.name}" (${updated.key})`
        : `Updated environment "${updated.name}" (${updated.key})`;

  await recordAudit({
    orgId: access.org.id,
    projectId: access.project.id,
    environmentId: access.environment.id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'environment.updated',
    resourceType: 'environment',
    resourceId: access.environment.id,
    summary,
    before,
    after: updated,
  });

  return updated;
}

/**
 * Deletes an environment with its SDK keys, flag configurations, segments and
 * published rulesets. The last environment of a project cannot be deleted, and
 * production (or any protected environment) needs its key typed as confirmation.
 */
export async function deleteEnvironment(auth: AuthContext, access: EnvironmentAccess, input: { confirm?: string }) {
  const env = access.environment;
  const count = await one<{ count: number }>(
    'SELECT count(*)::int AS count FROM toggle.environments WHERE project_id = $1 AND org_id = $2',
    [access.project.id, access.org.id],
  );
  if (count.count <= 1) {
    throw conflict('A project needs at least one environment, so its last environment cannot be deleted.');
  }
  if (needsDeleteConfirmation(env) && (input.confirm ?? '').trim() !== env.key) {
    throw badRequest(`Type the environment key "${env.key}" to confirm deleting it.`, { confirm: env.key });
  }

  const removed = await one<{ keys: number; configs: number }>(
    `SELECT (SELECT count(*)::int FROM toggle.sdk_keys WHERE environment_id = $1) AS keys,
            (SELECT count(*)::int FROM toggle.flag_configs WHERE environment_id = $1) AS configs`,
    [env.id],
  );
  // Keys, flag configs, segments, snapshots and usage rollups cascade with the environment.
  await exec('DELETE FROM toggle.environments WHERE id = $1 AND org_id = $2', [env.id, access.org.id]);
  await getRulesetStore()
    .del(env.id)
    .catch(() => {});

  await recordAudit({
    orgId: access.org.id,
    projectId: access.project.id,
    environmentId: env.id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'environment.deleted',
    resourceType: 'environment',
    resourceId: env.id,
    summary: `Deleted environment "${env.name}" (${env.key}) with ${removed.keys} SDK key(s) and ${removed.configs} flag configuration(s)`,
    before: publicEnvironment(env, access.org.plan),
  });
  return { deleted: true, removedKeys: removed.keys, removedConfigs: removed.configs };
}

export function needsDeleteConfirmation(env: { key: string; is_protected: boolean }): boolean {
  return env.key === 'production' || env.is_protected;
}
