import {
  detectPrerequisiteCycles,
  validateFlagConfig,
  validateKey,
  validateVariations,
  type FlagValueType,
  type JsonValue,
  type Prerequisite,
  type ServeSpec,
  type TargetingRule,
  type Variation,
} from '@x1991/toggle-engine';
import { ROLE_RANK, type AuthContext, type EnvironmentAccess, type FlagAccess, type ProjectAccess } from './access.ts';
import { enqueueEmail } from './adapters/email/index.ts';
import { recordAudit } from './audit.ts';
import { compileAndPublishEnvironment } from './compiler.ts';
import { randomToken } from './crypto.ts';
import { jsonb, maybeOne, one, query, tx } from './db.ts';
import { getPlan, hasCapability } from './entitlements.ts';
import { isReviewEnforced, loadReviewRequirement, orgPlan, reviewRequiredError } from './environments.ts';
import { isKillSwitchChange } from '../lib/change-request-describe.ts';
import { badRequest, conflict, forbidden, notFound, quotaExceeded } from './errors.ts';
import { newId } from './ids.ts';

export interface FlagListItemRow {
  id: string;
  key: string;
  name: string;
  description: string;
  value_type: FlagValueType;
  variations: Variation[];
  client_side_available: boolean;
  tags: string[];
  temporary: boolean;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
  config: {
    flag_id: string;
    environment_id: string;
    enabled: boolean;
    off_variation: string;
    default_serve: ServeSpec;
    targets: Record<string, string[]>;
    rules: TargetingRule[];
    prerequisites: Prerequisite[];
    salt: string;
    version: number;
    updated_at: number;
  } | null;
}

export interface FlagListOptions {
  archived?: boolean;
  /** Case-insensitive match on key, name, description or any tag. */
  q?: string;
  /** Only flags that are on (or off) in the given environment. Needs an environment. */
  state?: 'on' | 'off';
  /** Only flags carrying this exact tag. */
  tag?: string;
  type?: FlagValueType;
  /** Page size. Callers that pass neither `limit` nor `cursor` get up to FLAG_LIST_UNPAGED_CAP. */
  limit?: number;
  cursor?: string;
}

export const FLAG_LIST_DEFAULT_LIMIT = 50;
export const FLAG_LIST_MAX_LIMIT = 200;
/** What a caller that does not paginate gets, so older callers keep seeing every flag in normal projects. */
export const FLAG_LIST_UNPAGED_CAP = 500;

function encodeCursor(sortValue: number, id: string): string {
  return Buffer.from(JSON.stringify([sortValue, id]), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): [number, string] {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (Array.isArray(value) && typeof value[0] === 'number' && Number.isFinite(value[0]) && typeof value[1] === 'string') {
      return [value[0], value[1]];
    }
  } catch {
    // fall through
  }
  throw badRequest('That cursor is not valid. Start again without a cursor.');
}

function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * Lists a project's flags, newest first, with each flag's config in one environment.
 * Ordering is stable (`created_at`, then `id`), so cursors never skip or repeat a flag.
 */
export async function listFlagsPage(
  projectId: string,
  orgId: string,
  environmentId: string | undefined,
  options: FlagListOptions = {},
): Promise<{ flags: FlagListItemRow[]; nextCursor: string | null; total: number }> {
  if (options.state && !environmentId) throw badRequest('Filtering by state needs an environment: add ?env=<key>.');
  const sortColumn = options.archived ? 'f.archived_at' : 'f.created_at';
  const paged = options.limit !== undefined || options.cursor !== undefined;
  const limit = paged
    ? Math.min(Math.max(Math.trunc(options.limit ?? FLAG_LIST_DEFAULT_LIMIT), 1), FLAG_LIST_MAX_LIMIT)
    : FLAG_LIST_UNPAGED_CAP;

  const params: Array<string | number | boolean> = [projectId, orgId];
  const add = (value: string | number | boolean) => {
    params.push(value);
    return `$${params.length}`;
  };
  const join = environmentId ? `LEFT JOIN toggle.flag_configs fc ON fc.flag_id = f.id AND fc.environment_id = ${add(environmentId)}` : '';
  const where = [`f.project_id = $1`, `f.org_id = $2`, `f.archived_at IS ${options.archived ? 'NOT NULL' : 'NULL'}`];
  const q = options.q?.trim();
  if (q) {
    const p = add(likePattern(q));
    where.push(
      `(f.key ILIKE ${p} OR f.name ILIKE ${p} OR f.description ILIKE ${p} OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(f.tags) AS t(v) WHERE t.v ILIKE ${p}))`,
    );
  }
  if (options.tag) where.push(`f.tags @> ${add(jsonb([options.tag]))}::jsonb`);
  if (options.type) where.push(`f.value_type = ${add(options.type)}`);
  if (options.state && environmentId) where.push(`coalesce(fc.enabled, false) = ${add(options.state === 'on')}`);

  const countRow = await one<{ count: number }>(
    `SELECT count(*)::int AS count FROM toggle.flags f ${join} WHERE ${where.join(' AND ')}`,
    params,
  );

  const pageWhere = [...where];
  if (options.cursor) {
    const [sortValue, id] = decodeCursor(options.cursor);
    pageWhere.push(`(${sortColumn}, f.id) < (${add(sortValue)}::bigint, ${add(id)})`);
  }
  const rows = await query<FlagListItemRow>(
    `SELECT f.id, f.key, f.name, f.description, f.value_type, f.variations, f.client_side_available, f.tags, f.temporary,
            f.created_at, f.updated_at, f.archived_at,
            ${environmentId ? 'CASE WHEN fc.flag_id IS NULL THEN NULL ELSE to_jsonb(fc) END' : 'NULL::jsonb'} AS config
       FROM toggle.flags f
       ${join}
      WHERE ${pageWhere.join(' AND ')}
      ORDER BY ${sortColumn} DESC, f.id DESC
      LIMIT ${add(limit + 1)}`,
    params,
  );

  const more = rows.length > limit;
  const flags = more ? rows.slice(0, limit) : rows;
  const last = flags[flags.length - 1];
  const nextCursor =
    more && last ? encodeCursor(Number(options.archived ? last.archived_at : last.created_at), last.id) : null;
  return { flags, nextCursor, total: countRow.count };
}

/** Every flag in a project (up to the unpaged cap) with its config in one environment. */
export async function listFlagsWithConfigs(
  projectId: string,
  orgId: string,
  environmentId?: string,
  options: { archived?: boolean } = {},
) {
  return (await listFlagsPage(projectId, orgId, environmentId, options)).flags;
}

export async function getFlagDetail(flagId: string, orgId: string) {
  const flag = await one<{
    id: string;
    org_id: string;
    project_id: string;
    key: string;
    name: string;
    description: string;
    value_type: FlagValueType;
    variations: Variation[];
    client_side_available: boolean;
    tags: string[];
    temporary: boolean;
    created_at: number;
    updated_at: number;
  }>('SELECT * FROM toggle.flags WHERE id = $1 AND org_id = $2', [flagId, orgId]);

  const configs = await query<{
    flag_id: string;
    environment_id: string;
    env_key: string;
    env_name: string;
    is_protected: boolean;
    requires_review: boolean;
    enabled: boolean;
    off_variation: string;
    default_serve: ServeSpec;
    targets: Record<string, string[]>;
    rules: TargetingRule[];
    prerequisites: Prerequisite[];
    salt: string;
    version: number;
    updated_by: string;
    updated_at: number;
  }>(
    `SELECT fc.*, e.key AS env_key, e.name AS env_name, e.is_protected, e.requires_review
       FROM toggle.flag_configs fc
       JOIN toggle.environments e ON e.id = fc.environment_id
      WHERE fc.flag_id = $1 AND fc.org_id = $2
      ORDER BY e.sort_order ASC`,
    [flagId, orgId],
  );

  // review_enforced: changes here need a review right now (setting on and the plan includes it).
  const plan = configs.some((c) => c.requires_review) ? await orgPlan(orgId) : 'free';
  return {
    flag,
    configs: configs.map((c) => ({ ...c, review_enforced: isReviewEnforced(c.requires_review, plan) })),
  };
}

export async function createFlag(
  auth: AuthContext,
  access: ProjectAccess,
  input: {
    key: string;
    name: string;
    description?: string;
    valueType: FlagValueType;
    variations?: Variation[];
    clientSideAvailable?: boolean;
    tags?: string[];
    temporary?: boolean;
  },
) {
  const key = input.key.trim().toLowerCase();
  const keyIssues = validateKey(key, 'key');
  if (keyIssues.length > 0) throw badRequest(keyIssues[0]!.message, { issues: keyIssues });

  const plan = getPlan(access.org.plan);
  if (plan.limits.activeFlags !== null) {
    const countRow = await one<{ count: number }>(
      'SELECT count(*)::int AS count FROM toggle.flags WHERE org_id = $1 AND archived_at IS NULL',
      [access.org.id],
    );
    if (countRow.count >= plan.limits.activeFlags) {
      throw quotaExceeded(
        `Your ${plan.name} plan allows up to ${plan.limits.activeFlags} active flags. Upgrade to Pro for unlimited flags.`,
        { limit: plan.limits.activeFlags },
      );
    }
  }

  const existing = await maybeOne<{ id: string; archived_at: number | null }>(
    'SELECT id, archived_at FROM toggle.flags WHERE project_id = $1 AND key = $2',
    [access.project.id, key],
  );
  if (existing?.archived_at) {
    throw conflict(`"${key}" belongs to an archived flag. Restore it from Archived, or pick another key.`, {
      reason: 'flag_archived',
    });
  }
  if (existing) throw conflict(`Flag "${key}" already exists in this project`);

  const defaultVariations: Variation[] =
    input.variations ??
    (input.valueType === 'boolean'
      ? [
          { key: 'on', value: true, name: 'Enabled' },
          { key: 'off', value: false, name: 'Disabled' },
        ]
      : input.valueType === 'string'
        ? [
            { key: 'variant-a', value: 'control', name: 'Control' },
            { key: 'variant-b', value: 'treatment', name: 'Treatment' },
          ]
        : input.valueType === 'number'
          ? [
              { key: 'low', value: 1, name: 'Low' },
              { key: 'high', value: 10, name: 'High' },
            ]
          : [
              { key: 'default', value: { enabled: false }, name: 'Default' },
              { key: 'enabled', value: { enabled: true }, name: 'Enabled' },
            ]);

  const varIssues = validateVariations(input.valueType, defaultVariations);
  if (varIssues.length > 0) throw badRequest(varIssues[0]!.message, { issues: varIssues });

  const now = Date.now();
  const flagId = newId('flg');
  const onVar = defaultVariations[0]!.key;
  const offVar = defaultVariations[1]!.key;

  const envIds = await tx(async (q) => {
    await q.exec(
      `INSERT INTO toggle.flags (id, org_id, project_id, key, name, description, value_type, variations, client_side_available, tags, temporary, created_by, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10::jsonb, $11, $12, $13, $13)`,
      [
        flagId,
        access.org.id,
        access.project.id,
        key,
        input.name.trim(),
        (input.description ?? '').trim(),
        input.valueType,
        jsonb(defaultVariations),
        Boolean(input.clientSideAvailable),
        jsonb(input.tags ?? []),
        input.temporary ?? true,
        auth.user.id,
        now,
      ],
    );

    const envs = await q.query<{ id: string }>(
      'SELECT id FROM toggle.environments WHERE project_id = $1 ORDER BY sort_order ASC',
      [access.project.id],
    );

    for (const env of envs) {
      await q.exec(
        `INSERT INTO toggle.flag_configs (flag_id, environment_id, org_id, enabled, off_variation, default_serve, targets, rules, prerequisites, salt, version, updated_by, updated_at)
         VALUES ($1, $2, $3, false, $4, $5::jsonb, '{}'::jsonb, '[]'::jsonb, '[]'::jsonb, $6, 1, $7, $8)`,
        [flagId, env.id, access.org.id, offVar, jsonb({ kind: 'variation', variation: onVar }), randomToken(8), auth.user.id, now],
      );
    }
    return envs.map((e) => e.id);
  });

  await Promise.all(envIds.map((id) => compileAndPublishEnvironment(id)));

  await recordAudit({
    orgId: access.org.id,
    projectId: access.project.id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'flag.created',
    resourceType: 'flag',
    resourceId: flagId,
    summary: `Created ${input.valueType} flag "${key}"`,
    after: { id: flagId, key, valueType: input.valueType, variations: defaultVariations },
  });

  return getFlagDetail(flagId, access.org.id);
}

export async function updateFlagMetadata(
  auth: AuthContext,
  access: FlagAccess,
  input: {
    name?: string;
    description?: string;
    variations?: Variation[];
    clientSideAvailable?: boolean;
    tags?: string[];
    temporary?: boolean;
  },
) {
  if (input.variations) {
    const varIssues = validateVariations(access.flag.value_type, input.variations as Variation[]);
    if (varIssues.length > 0) throw badRequest(varIssues[0]!.message, { issues: varIssues });
  }

  const now = Date.now();
  const updated = await one(
    `UPDATE toggle.flags
        SET name = COALESCE($3, name),
            description = COALESCE($4, description),
            variations = COALESCE($5::jsonb, variations),
            client_side_available = COALESCE($6, client_side_available),
            tags = COALESCE($7::jsonb, tags),
            temporary = COALESCE($8, temporary),
            updated_at = $9
      WHERE id = $1 AND org_id = $2
      RETURNING *`,
    [
      access.flag.id,
      access.org.id,
      input.name?.trim() ?? null,
      input.description?.trim() ?? null,
      input.variations ? jsonb(input.variations) : null,
      input.clientSideAvailable ?? null,
      input.tags ? jsonb(input.tags) : null,
      input.temporary ?? null,
      now,
    ],
  );

  const envs = await query<{ id: string }>('SELECT id FROM toggle.environments WHERE project_id = $1', [access.project.id]);
  await Promise.all(envs.map((e) => compileAndPublishEnvironment(e.id)));

  await recordAudit({
    orgId: access.org.id,
    projectId: access.project.id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'flag.updated',
    resourceType: 'flag',
    resourceId: access.flag.id,
    summary: `Updated metadata for flag "${access.flag.key}"`,
    before: access.flag,
    after: updated,
  });

  return updated;
}

export async function updateFlagEnvironmentConfig(
  auth: AuthContext,
  flagAccess: FlagAccess,
  envAccess: EnvironmentAccess,
  input: {
    enabled?: boolean;
    offVariation?: string;
    defaultServe?: ServeSpec;
    targets?: Record<string, string[]>;
    rules?: TargetingRule[];
    prerequisites?: Prerequisite[];
    rotateSalt?: boolean;
  },
  options: {
    /** Replaces the default audit entry, so callers like copy and the scheduler record one entry, not two. */
    audit?: { action: string; summary: string; after?: unknown };
    /**
     * The change has been reviewed, so an environment that needs reviews accepts it.
     * Only trusted server paths set this: applying an approved change request, and the
     * scheduler and rollout-plan runner. Never set it from request input.
     */
    reviewed?: boolean;
    /** Apply only if the config is still at this version (approval of a change request). */
    expectedVersion?: number;
  } = {},
) {
  if (envAccess.environment.is_protected && flagAccess.role !== 'admin') {
    throw forbidden(`Environment "${envAccess.environment.name}" is protected; admin role required to modify flags`);
  }

  const current = await maybeOne<{
    enabled: boolean;
    off_variation: string;
    default_serve: ServeSpec;
    targets: Record<string, string[]>;
    rules: TargetingRule[];
    prerequisites: Prerequisite[];
    salt: string;
    version: number;
  }>('SELECT * FROM toggle.flag_configs WHERE flag_id = $1 AND environment_id = $2 AND org_id = $3', [
    flagAccess.flag.id,
    envAccess.environment.id,
    flagAccess.org.id,
  ]);
  if (!current) throw notFound('Flag configuration not found');

  // Change approvals. Checked here so every path that writes targeting is covered:
  // the PUT route, copy, bulk, the scheduler and anything added later.
  const review = await loadReviewRequirement(envAccess.environment.id, flagAccess.org.plan);
  let killSwitch = false;
  if (review.enforced && !options.reviewed) {
    const shape = {
      enabled: current.enabled,
      offVariation: current.off_variation,
      defaultServe: current.default_serve,
      targets: current.targets ?? {},
      rules: current.rules ?? [],
      prerequisites: current.prerequisites ?? [],
    };
    // Turning a flag off, and nothing else, never waits for a review.
    if (!isKillSwitchChange(shape, input)) throw reviewRequiredError(envAccess.environment);
    killSwitch = true;
  }
  if (options.expectedVersion !== undefined && current.version !== options.expectedVersion) {
    throw staleConfigError(envAccess.environment.name);
  }

  const nextEnabled = input.enabled ?? current.enabled;
  const nextOffVariation = input.offVariation ?? current.off_variation;
  const nextDefaultServe = input.defaultServe ?? current.default_serve;
  const nextTargets = input.targets ?? current.targets;
  const nextRules = input.rules ?? current.rules;
  const nextPrereqs = input.prerequisites ?? current.prerequisites;
  const nextSalt = input.rotateSalt ? randomToken(8) : current.salt;

  const segments = await query<{ key: string }>('SELECT key FROM toggle.segments WHERE environment_id = $1', [
    envAccess.environment.id,
  ]);
  const knownSegments = new Set(segments.map((s) => s.key));

  const issues = validateFlagConfig(
    {
      key: flagAccess.flag.key,
      valueType: flagAccess.flag.value_type,
      variations: flagAccess.flag.variations as Variation[],
      offVariation: nextOffVariation,
      defaultServe: nextDefaultServe,
      targets: nextTargets,
      rules: nextRules,
      prerequisites: nextPrereqs,
    },
    knownSegments,
  );
  if (issues.length > 0) throw badRequest(issues[0]!.message, { issues });

  // Verify no prerequisite cycle across this environment's flags
  const siblingFlags = await query<{ key: string; prerequisites: Prerequisite[] }>(
    `SELECT f.key, fc.prerequisites
       FROM toggle.flags f
       JOIN toggle.flag_configs fc ON fc.flag_id = f.id AND fc.environment_id = $1
      WHERE f.project_id = $2 AND f.archived_at IS NULL`,
    [envAccess.environment.id, flagAccess.project.id],
  );
  const graph: Record<string, { key: string; prerequisites: Prerequisite[] }> = {};
  for (const s of siblingFlags) graph[s.key] = s;
  graph[flagAccess.flag.key] = { key: flagAccess.flag.key, prerequisites: nextPrereqs };
  const cycles = detectPrerequisiteCycles(graph);
  if (cycles.length > 0) {
    throw badRequest(`Prerequisite cycle detected: ${cycles[0]!.join(' -> ')}`);
  }

  const now = Date.now();
  const nextVersion = current.version + 1;

  // The version guard makes the write conditional on nothing having changed since
  // `current` was read, so a reviewed change can never land on top of a newer one.
  const updated = await maybeOne(
    `UPDATE toggle.flag_configs
        SET enabled = $3,
            off_variation = $4,
            default_serve = $5::jsonb,
            targets = $6::jsonb,
            rules = $7::jsonb,
            prerequisites = $8::jsonb,
            salt = $9,
            version = $10,
            updated_by = $11,
            updated_at = $12
      WHERE flag_id = $1 AND environment_id = $2${options.expectedVersion !== undefined ? ' AND version = $13' : ''}
      RETURNING *`,
    [
      flagAccess.flag.id,
      envAccess.environment.id,
      nextEnabled,
      nextOffVariation,
      jsonb(nextDefaultServe),
      jsonb(nextTargets),
      jsonb(nextRules),
      jsonb(nextPrereqs),
      nextSalt,
      nextVersion,
      auth.user.id,
      now,
      ...(options.expectedVersion !== undefined ? [options.expectedVersion] : []),
    ],
  );
  if (!updated) {
    throw options.expectedVersion !== undefined ? staleConfigError(envAccess.environment.name) : notFound('Flag configuration not found');
  }

  const published = await compileAndPublishEnvironment(envAccess.environment.id);

  const toggled = current.enabled !== nextEnabled;
  const killSwitchUsed = killSwitch && toggled;
  const summary = killSwitchUsed
    ? `Turned off "${flagAccess.flag.key}" in ${envAccess.environment.key} without review (kill switch)`
    : toggled
      ? `${nextEnabled ? 'Enabled' : 'Disabled'} flag "${flagAccess.flag.key}" in ${envAccess.environment.key}`
      : `Updated targeting rules for "${flagAccess.flag.key}" in ${envAccess.environment.key}`;
  const auditAfter: unknown =
    options.audit?.after !== undefined
      ? { config: updated, ...(options.audit.after as object), ...(killSwitchUsed ? { kill_switch: true } : {}) }
      : killSwitchUsed
        ? { ...(updated as object), kill_switch: true }
        : updated;

  await recordAudit({
    orgId: flagAccess.org.id,
    projectId: flagAccess.project.id,
    environmentId: envAccess.environment.id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: options.audit?.action ?? (toggled ? (nextEnabled ? 'flag.enabled' : 'flag.disabled') : 'flag_config.updated'),
    resourceType: 'flag_config',
    resourceId: `${flagAccess.flag.id}:${envAccess.environment.id}`,
    summary: options.audit?.summary
      ? `${options.audit.summary}${killSwitchUsed ? ', turned off without review (kill switch)' : ''}`
      : summary,
    before: current,
    after: auditAfter,
  });

  if (
    toggled &&
    envAccess.environment.key === 'production' &&
    hasCapability(flagAccess.org.plan, 'prod_notifications') &&
    auth.user.email
  ) {
    await enqueueEmail({
      template: 'flag-toggled',
      toEmail: auth.user.email,
      payload: {
        subject: `${flagAccess.flag.key} ${nextEnabled ? 'enabled' : 'disabled'} in production`,
        text: `${auth.user.name || auth.user.email} ${nextEnabled ? 'enabled' : 'disabled'} flag "${flagAccess.flag.key}" in ${envAccess.environment.name} (ruleset v${published.ruleset.version}).`,
      },
      idempotencyKey: `flag-toggle:${envAccess.environment.id}:${published.ruleset.version}`,
    });
  }

  return { config: updated, rulesetVersion: published.ruleset.version };
}

function staleConfigError(envName: string) {
  return conflict(`${envName} changed after this request was made. Ask the author to submit it again.`, {
    reason: 'stale_version',
  });
}

export async function archiveFlag(auth: AuthContext, access: FlagAccess) {
  const now = Date.now();
  await one(
    'UPDATE toggle.flags SET archived_at = $3, updated_at = $3 WHERE id = $1 AND org_id = $2 RETURNING id',
    [access.flag.id, access.org.id, now],
  );
  const envs = await query<{ id: string }>('SELECT id FROM toggle.environments WHERE project_id = $1', [access.project.id]);
  await Promise.all(envs.map((e) => compileAndPublishEnvironment(e.id)));

  await recordAudit({
    orgId: access.org.id,
    projectId: access.project.id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'flag.archived',
    resourceType: 'flag',
    resourceId: access.flag.id,
    summary: `Archived flag "${access.flag.key}"`,
  });
}

export async function restoreFlag(auth: AuthContext, access: FlagAccess) {
  const plan = getPlan(access.org.plan);
  if (plan.limits.activeFlags !== null) {
    const countRow = await one<{ count: number }>(
      'SELECT count(*)::int AS count FROM toggle.flags WHERE org_id = $1 AND archived_at IS NULL',
      [access.org.id],
    );
    if (countRow.count >= plan.limits.activeFlags) {
      throw quotaExceeded(
        `Your ${plan.name} plan allows up to ${plan.limits.activeFlags} active flags. Archive one or upgrade to Pro to restore this flag.`,
        { limit: plan.limits.activeFlags },
      );
    }
  }
  const now = Date.now();
  await one(
    'UPDATE toggle.flags SET archived_at = NULL, updated_at = $3 WHERE id = $1 AND org_id = $2 RETURNING id',
    [access.flag.id, access.org.id, now],
  );
  const envs = await query<{ id: string }>('SELECT id FROM toggle.environments WHERE project_id = $1', [access.project.id]);
  await Promise.all(envs.map((e) => compileAndPublishEnvironment(e.id)));

  await recordAudit({
    orgId: access.org.id,
    projectId: access.project.id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'flag.restored',
    resourceType: 'flag',
    resourceId: access.flag.id,
    summary: `Restored flag "${access.flag.key}"`,
  });
}

export type BulkFlagAction = 'enable' | 'disable' | 'archive' | 'restore';

export interface BulkFlagResult {
  key: string;
  /** `review_required`: the environment needs a review for this change, so nothing was applied. */
  status: 'updated' | 'unchanged' | 'not_found' | 'quota_exceeded' | 'review_required';
  message?: string;
}

export const BULK_FLAG_MAX_KEYS = 100;

const keysParam = (keys: string[]) => jsonb(keys);
const KEY_IN = (param: string) => `f.key IN (SELECT jsonb_array_elements_text(${param}::jsonb))`;

/**
 * Applies one action to many flags at once. Each environment's ruleset is compiled and
 * published once for the whole batch, and every changed flag gets its own audit entry.
 * Role checks: enable/disable need member (admin in a protected environment); archive and
 * restore need admin, the same as the single-flag routes.
 */
export async function bulkUpdateFlags(
  auth: AuthContext,
  access: ProjectAccess,
  input: { action: BulkFlagAction; environment?: EnvironmentAccess['environment']; keys: string[] },
): Promise<{
  action: BulkFlagAction;
  environment: string | null;
  results: BulkFlagResult[];
  updated: number;
  rulesetVersions: Record<string, number>;
}> {
  const keys = [...new Set(input.keys.map((k) => k.trim().toLowerCase()).filter(Boolean))];
  if (keys.length === 0) throw badRequest('Pick at least one flag.');
  if (keys.length > BULK_FLAG_MAX_KEYS) throw badRequest(`You can change up to ${BULK_FLAG_MAX_KEYS} flags at once.`);

  if (input.action === 'enable' || input.action === 'disable') {
    const env = input.environment;
    if (!env) throw badRequest('Turning flags on or off needs an environment: add "env".');
    if (ROLE_RANK[access.role] < ROLE_RANK.member) throw forbidden('Viewers cannot turn flags on or off.');
    if (env.is_protected && access.role !== 'admin') {
      throw forbidden(`Environment "${env.name}" is protected; admin role required to modify flags`);
    }
    // Change approvals: turning flags on needs a review per flag, so nothing is applied.
    // Turning them off is the kill switch and goes through for members and admins alike.
    const review = await loadReviewRequirement(env.id, access.org.plan);
    if (review.enforced && input.action === 'enable') return bulkReviewRequired(access, env, keys);
    return bulkToggle(auth, access, env, keys, input.action === 'enable', { killSwitch: review.enforced });
  }

  if (access.role !== 'admin') {
    throw forbidden(input.action === 'archive' ? 'Only admins can archive flags.' : 'Only admins can restore flags.');
  }
  return bulkArchiveOrRestore(auth, access, keys, input.action);
}

async function bulkReviewRequired(access: ProjectAccess, env: EnvironmentAccess['environment'], keys: string[]) {
  const found = await query<{ key: string; enabled: boolean | null }>(
    `SELECT f.key, fc.enabled
       FROM toggle.flags f
       LEFT JOIN toggle.flag_configs fc ON fc.flag_id = f.id AND fc.environment_id = $3
      WHERE f.project_id = $1 AND f.org_id = $2 AND f.archived_at IS NULL AND ${KEY_IN('$4')}`,
    [access.project.id, access.org.id, env.id, keysParam(keys)],
  );
  const byKey = new Map(found.map((f) => [f.key, f]));
  const message = `Changes to ${env.name} need a review. Submit them as a change request.`;
  const results: BulkFlagResult[] = keys.map((key) => {
    const flag = byKey.get(key);
    if (!flag || flag.enabled === null) return { key, status: 'not_found', message: `No active flag "${key}" in this project.` };
    if (flag.enabled) return { key, status: 'unchanged' };
    return { key, status: 'review_required', message };
  });
  return { action: 'enable' as BulkFlagAction, environment: env.key, results, updated: 0, rulesetVersions: {} };
}

async function bulkToggle(
  auth: AuthContext,
  access: ProjectAccess,
  env: EnvironmentAccess['environment'],
  keys: string[],
  enabled: boolean,
  options: { killSwitch?: boolean } = {},
) {
  // Only turning off can reach here in an environment that needs reviews.
  const killSwitch = Boolean(options.killSwitch) && !enabled;
  const now = Date.now();
  const { found, changed } = await tx(async (q) => {
    const found = await q.query<{ id: string; key: string; config: Record<string, unknown> | null }>(
      `SELECT f.id, f.key, CASE WHEN fc.flag_id IS NULL THEN NULL ELSE to_jsonb(fc) END AS config
         FROM toggle.flags f
         LEFT JOIN toggle.flag_configs fc ON fc.flag_id = f.id AND fc.environment_id = $3
        WHERE f.project_id = $1 AND f.org_id = $2 AND f.archived_at IS NULL AND ${KEY_IN('$4')}
        FOR UPDATE OF f`,
      [access.project.id, access.org.id, env.id, keysParam(keys)],
    );
    const ids = found.filter((f) => f.config && f.config.enabled !== enabled).map((f) => f.id);
    const changed =
      ids.length === 0
        ? []
        : await q.query<{ flag_id: string; version: number }>(
            `UPDATE toggle.flag_configs
                SET enabled = $3, version = version + 1, updated_by = $4, updated_at = $5
              WHERE environment_id = $1 AND org_id = $2 AND enabled <> $3
                AND flag_id IN (SELECT jsonb_array_elements_text($6::jsonb))
              RETURNING flag_id, version`,
            [env.id, access.org.id, enabled, auth.user.id, now, jsonb(ids)],
          );
    return { found, changed };
  });

  const changedIds = new Map(changed.map((c) => [c.flag_id, c.version]));
  const rulesetVersions: Record<string, number> = {};
  if (changed.length > 0) {
    const published = await compileAndPublishEnvironment(env.id);
    rulesetVersions[env.key] = published.ruleset.version;
    for (const flag of found) {
      const version = changedIds.get(flag.id);
      if (version === undefined) continue;
      await recordAudit({
        orgId: access.org.id,
        projectId: access.project.id,
        environmentId: env.id,
        actorId: auth.user.id,
        actorEmail: auth.user.email,
        action: enabled ? 'flag.enabled' : 'flag.disabled',
        resourceType: 'flag_config',
        resourceId: `${flag.id}:${env.id}`,
        summary: killSwitch
          ? `Turned off "${flag.key}" in ${env.key} without review (kill switch, bulk change of ${changed.length})`
          : `${enabled ? 'Enabled' : 'Disabled'} flag "${flag.key}" in ${env.key} (bulk change of ${changed.length})`,
        before: flag.config,
        after: {
          ...flag.config,
          enabled,
          version,
          updated_by: auth.user.id,
          updated_at: now,
          ...(killSwitch ? { kill_switch: true } : {}),
        },
      });
    }
    if (env.key === 'production' && hasCapability(access.org.plan, 'prod_notifications') && auth.user.email) {
      const changedKeys = found.filter((f) => changedIds.has(f.id)).map((f) => f.key);
      await enqueueEmail({
        template: 'flag-toggled',
        toEmail: auth.user.email,
        payload: {
          subject: `${changedKeys.length} flag${changedKeys.length === 1 ? '' : 's'} ${enabled ? 'enabled' : 'disabled'} in production`,
          text: `${auth.user.name || auth.user.email} ${enabled ? 'enabled' : 'disabled'} ${changedKeys.map((k) => `"${k}"`).join(', ')} in ${env.name} (ruleset v${published.ruleset.version}).`,
        },
        idempotencyKey: `flag-bulk-toggle:${env.id}:${published.ruleset.version}`,
      });
    }
  }

  const byKey = new Map(found.map((f) => [f.key, f]));
  const results: BulkFlagResult[] = keys.map((key) => {
    const flag = byKey.get(key);
    if (!flag || !flag.config) return { key, status: 'not_found', message: `No active flag "${key}" in this project.` };
    return { key, status: changedIds.has(flag.id) ? 'updated' : 'unchanged' };
  });
  return { action: (enabled ? 'enable' : 'disable') as BulkFlagAction, environment: env.key, results, updated: changed.length, rulesetVersions };
}

async function bulkArchiveOrRestore(auth: AuthContext, access: ProjectAccess, keys: string[], action: 'archive' | 'restore') {
  const now = Date.now();
  const archive = action === 'archive';
  const quotaBlocked = new Set<string>();

  const changed = await tx(async (q) => {
    const candidates = await q.query<{ id: string; key: string }>(
      `SELECT f.id, f.key FROM toggle.flags f
        WHERE f.project_id = $1 AND f.org_id = $2 AND f.archived_at IS ${archive ? 'NULL' : 'NOT NULL'} AND ${KEY_IN('$3')}
        ORDER BY f.key
        FOR UPDATE`,
      [access.project.id, access.org.id, keysParam(keys)],
    );
    let allowed = candidates;
    if (!archive) {
      const plan = getPlan(access.org.plan);
      if (plan.limits.activeFlags !== null) {
        const countRows = await q.query<{ count: number }>(
          'SELECT count(*)::int AS count FROM toggle.flags WHERE org_id = $1 AND archived_at IS NULL',
          [access.org.id],
        );
        const room = Math.max(plan.limits.activeFlags - (countRows[0]?.count ?? 0), 0);
        // Restore in the order the caller listed the keys, as many as the plan has room for.
        const ordered = keys.map((k) => candidates.find((c) => c.key === k)).filter((c): c is { id: string; key: string } => !!c);
        allowed = ordered.slice(0, room);
        for (const c of ordered.slice(room)) quotaBlocked.add(c.key);
      }
    }
    if (allowed.length === 0) return [];
    return q.query<{ id: string; key: string }>(
      `UPDATE toggle.flags SET archived_at = ${archive ? '$3' : 'NULL'}, updated_at = $3
        WHERE project_id = $1 AND org_id = $2 AND id IN (SELECT jsonb_array_elements_text($4::jsonb))
        RETURNING id, key`,
      [access.project.id, access.org.id, now, jsonb(allowed.map((c) => c.id))],
    );
  });

  const rulesetVersions: Record<string, number> = {};
  if (changed.length > 0) {
    const envs = await query<{ id: string; key: string }>('SELECT id, key FROM toggle.environments WHERE project_id = $1', [
      access.project.id,
    ]);
    const published = await Promise.all(envs.map((e) => compileAndPublishEnvironment(e.id)));
    envs.forEach((e, i) => (rulesetVersions[e.key] = published[i]!.ruleset.version));
    for (const flag of changed) {
      await recordAudit({
        orgId: access.org.id,
        projectId: access.project.id,
        actorId: auth.user.id,
        actorEmail: auth.user.email,
        action: archive ? 'flag.archived' : 'flag.restored',
        resourceType: 'flag',
        resourceId: flag.id,
        summary: `${archive ? 'Archived' : 'Restored'} flag "${flag.key}" (bulk change of ${changed.length})`,
      });
    }
  }

  const changedKeys = new Set(changed.map((c) => c.key));
  const plan = getPlan(access.org.plan);
  const results: BulkFlagResult[] = keys.map((key) => {
    if (changedKeys.has(key)) return { key, status: 'updated' };
    if (quotaBlocked.has(key)) {
      return {
        key,
        status: 'quota_exceeded',
        message: `Your ${plan.name} plan allows up to ${plan.limits.activeFlags} active flags. Archive one or upgrade to Pro to restore this flag.`,
      };
    }
    return { key, status: 'not_found', message: `No ${archive ? 'active' : 'archived'} flag "${key}" in this project.` };
  });
  return { action, environment: null, results, updated: changed.length, rulesetVersions };
}

// ---- cleanup: flags that look finished ------------------------------------------------

export const STALE_EVALUATION_WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;

export interface StaleFlag {
  key: string;
  name: string;
  valueType: FlagValueType;
  temporary: boolean;
  /** The one variation every environment serves to everyone, if there is one. */
  serving: { variation: string; value: unknown; name?: string } | null;
  unchangedDays: number;
  lastChangedAt: number;
  reasons: string[];
  /** Evaluations reported by SDK telemetry over the last 30 days, or null when this project sends none. */
  evaluations: { total: number; byVariation: Record<string, number> } | null;
}

interface StaleConfigRow {
  flag_id: string;
  key: string;
  name: string;
  value_type: FlagValueType;
  variations: Variation[];
  temporary: boolean;
  created_at: number;
  env_key: string;
  enabled: boolean;
  off_variation: string;
  default_serve: ServeSpec;
  targets: Record<string, string[]>;
  rules: TargetingRule[];
  prerequisites: Prerequisite[];
  config_updated_at: number;
}

/** The variation a config serves to every context, or null if different contexts can get different ones. */
export function servedToEveryone(config: Pick<StaleConfigRow, 'enabled' | 'off_variation' | 'default_serve' | 'targets' | 'rules' | 'prerequisites'>): string | null {
  if (!config.enabled) return config.off_variation;
  if ((config.rules ?? []).length > 0 || (config.prerequisites ?? []).length > 0) return null;
  if (Object.values(config.targets ?? {}).some((list) => list.length > 0)) return null;
  const serve = config.default_serve;
  if (serve.kind === 'variation') return serve.variation;
  const live = serve.weights.filter((w) => w.weight > 0);
  return live.length === 1 ? live[0]!.variation : null;
}

/**
 * Flags that look ready to remove from code: untouched for `days` days and either serving one
 * variation to everyone everywhere, not evaluated in 30 days (when the project sends telemetry),
 * or marked temporary.
 */
export async function findStaleFlags(
  access: ProjectAccess,
  options: { days: number; now?: number },
): Promise<{ days: number; telemetry: boolean; flags: StaleFlag[] }> {
  const now = options.now ?? Date.now();
  const rows = await query<StaleConfigRow>(
    `SELECT f.id AS flag_id, f.key, f.name, f.value_type, f.variations, f.temporary, f.created_at,
            e.key AS env_key, fc.enabled, fc.off_variation, fc.default_serve, fc.targets, fc.rules, fc.prerequisites,
            fc.updated_at AS config_updated_at
       FROM toggle.flags f
       JOIN toggle.flag_configs fc ON fc.flag_id = f.id
       JOIN toggle.environments e ON e.id = fc.environment_id
      WHERE f.project_id = $1 AND f.org_id = $2 AND f.archived_at IS NULL
      ORDER BY f.created_at DESC, f.id DESC, e.sort_order ASC`,
    [access.project.id, access.org.id],
  );

  const since = new Date(now - STALE_EVALUATION_WINDOW_DAYS * DAY_MS).toISOString().slice(0, 10);
  const evalRows = await query<{ flag_key: string; variation_key: string; total: number }>(
    `SELECT r.flag_key, r.variation_key, sum(r.eval_count)::bigint AS total
       FROM toggle.evaluation_rollups r
       JOIN toggle.environments e ON e.id = r.environment_id
      WHERE e.project_id = $1 AND r.org_id = $2 AND r.bucket_date >= $3
      GROUP BY r.flag_key, r.variation_key`,
    [access.project.id, access.org.id, since],
  );
  const telemetry = evalRows.length > 0;
  const evals = new Map<string, { total: number; byVariation: Record<string, number> }>();
  for (const r of evalRows) {
    const entry = evals.get(r.flag_key) ?? { total: 0, byVariation: {} };
    entry.total += Number(r.total);
    entry.byVariation[r.variation_key] = (entry.byVariation[r.variation_key] ?? 0) + Number(r.total);
    evals.set(r.flag_key, entry);
  }

  const byFlag = new Map<string, StaleConfigRow[]>();
  for (const row of rows) {
    const list = byFlag.get(row.flag_id) ?? [];
    list.push(row);
    byFlag.set(row.flag_id, list);
  }

  const flags: Array<StaleFlag & { score: number }> = [];
  for (const configs of byFlag.values()) {
    const first = configs[0]!;
    const lastChangedAt = Math.max(...configs.map((c) => Number(c.config_updated_at)));
    const unchangedDays = Math.floor((now - lastChangedAt) / DAY_MS);
    if (unchangedDays < options.days) continue;

    const served = configs.map(servedToEveryone);
    const single = served.every((v) => v !== null && v === served[0]) ? served[0]! : null;
    const evaluation = telemetry ? (evals.get(first.key) ?? { total: 0, byVariation: {} }) : null;
    const notEvaluated = evaluation !== null && evaluation.total === 0;

    const reasons: string[] = [];
    let score = 0;
    if (single) {
      const where = configs.length === 1 ? `in ${first.env_key}` : 'in all environments';
      reasons.push(`Serving ${single} to everyone ${where} for ${unchangedDays} days`);
      score += 2;
    }
    if (notEvaluated) {
      reasons.push(`Not evaluated in ${STALE_EVALUATION_WINDOW_DAYS} days`);
      score += 3;
    }
    if (first.temporary && reasons.length === 0) {
      reasons.push(`Temporary flag, unchanged for ${unchangedDays} days`);
      score += 1;
    }
    if (reasons.length === 0) continue;

    const variation = single ? first.variations.find((v) => v.key === single) : undefined;
    flags.push({
      key: first.key,
      name: first.name,
      valueType: first.value_type,
      temporary: first.temporary,
      serving: single ? { variation: single, value: variation?.value ?? null, ...(variation?.name ? { name: variation.name } : {}) } : null,
      unchangedDays,
      lastChangedAt,
      reasons,
      evaluations: evaluation,
      score,
    });
  }

  flags.sort((a, b) => b.score - a.score || b.unchangedDays - a.unchangedDays || a.key.localeCompare(b.key));
  return { days: options.days, telemetry, flags: flags.map(({ score: _score, ...rest }) => rest) };
}

export type { JsonValue };
