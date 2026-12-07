/*
 * Change requests: in an environment marked "Changes need a review" (Team plan),
 * targeting changes are proposed here and applied only when someone other than
 * the author approves them. The gate itself lives in updateFlagEnvironmentConfig,
 * so this module is the only non-scheduler path that passes `reviewed: true`.
 */
import {
  detectPrerequisiteCycles,
  validateFlagConfig,
  type Prerequisite,
  type ServeSpec,
  type TargetingRule,
  type Variation,
} from '@x1991/toggle-engine';
import {
  changeHeadline,
  changeVerb,
  describeProposedChange,
  type ProposedChange,
  type ReviewChange,
} from '../lib/change-request-describe.ts';
import type { TargetingShape } from '../lib/flag-describe.ts';
import type { Role } from '../lib/api-types.ts';
import type {
  AuthContext,
  EnvironmentAccess,
  EnvironmentRow,
  FlagAccess,
  FlagRow,
  OrgAccess,
  ProjectRow,
} from './access.ts';
import { recordAudit } from './audit.ts';
import { exec, jsonb, maybeOne, one, query, tx } from './db.ts';
import { isReviewEnforced, loadReviewRequirement } from './environments.ts';
import { HttpError, badRequest, conflict, forbidden, notFound } from './errors.ts';
import { updateFlagEnvironmentConfig } from './flags.ts';
import { newId } from './ids.ts';

export const MAX_PENDING_PER_FLAG_ENV = 20;
export const CHANGE_REQUEST_STATUSES = ['pending', 'approved', 'applied', 'rejected', 'cancelled', 'stale', 'failed'] as const;
export type ChangeRequestStatus = (typeof CHANGE_REQUEST_STATUSES)[number];
export type ChangeRequestView = 'all' | 'waiting' | 'mine';

export const staleMessage = (envName: string) =>
  `${envName} changed after this request was made. Ask the author to submit it again.`;

interface ChangeRequestRow {
  id: string;
  org_id: string;
  project_id: string;
  environment_id: string;
  flag_id: string;
  change: ProposedChange;
  changes: ReviewChange[];
  base_version: number;
  title: string;
  description: string;
  status: ChangeRequestStatus;
  requester_id: string;
  requester_email: string;
  reviewer_id: string | null;
  reviewer_email: string | null;
  review_comment: string | null;
  error: string | null;
  created_at: number;
  updated_at: number;
  reviewed_at: number | null;
  applied_at: number | null;
}

interface JoinedRow extends ChangeRequestRow {
  project_slug: string;
  project_name: string;
  env_key: string;
  env_name: string;
  is_protected: boolean;
  requires_review: boolean;
  flag_key: string;
  flag_name: string;
  flag_archived_at: number | null;
  variations: Variation[];
  current: ConfigRow | null;
  requester_name: string | null;
  reviewer_name: string | null;
}

interface ConfigRow {
  enabled: boolean;
  off_variation: string;
  default_serve: ServeSpec;
  targets: Record<string, string[]>;
  rules: TargetingRule[];
  prerequisites: Prerequisite[];
  version: number;
}

export interface ChangeRequestDto {
  id: string;
  status: ChangeRequestStatus;
  /** What the author called it, or the headline when they left it blank. */
  title: string;
  description: string;
  /** "Turn on new-checkout". */
  headline: string;
  project: { id: string; slug: string; name: string };
  environment: { id: string; key: string; name: string; isProtected: boolean; requiresReview: boolean; reviewEnforced: boolean };
  flag: { id: string; key: string; name: string; archived: boolean };
  /** The proposed change, in the PUT body's shape. */
  change: ProposedChange;
  /**
   * Plain-English diff. While pending, it compares what is live now with the
   * proposal; once closed, it is the diff as it stood when the request was made.
   */
  changes: ReviewChange[];
  baseVersion: number;
  currentVersion: number | null;
  /** Pending, but the environment changed since it was made: approving it will mark it stale. */
  outdated: boolean;
  requester: { id: string; email: string; name: string };
  reviewer: { id: string; email: string; name: string } | null;
  reviewComment: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
  reviewedAt: number | null;
  appliedAt: number | null;
  /** Whether the person asking may approve or reject it now, and if not, why. */
  canReview: boolean;
  reviewBlockedReason: string | null;
  canCancel: boolean;
}

const SELECT_JOINED = `
  SELECT cr.*,
         p.slug AS project_slug, p.name AS project_name,
         e.key AS env_key, e.name AS env_name, e.is_protected, e.requires_review,
         f.key AS flag_key, f.name AS flag_name, f.archived_at AS flag_archived_at, f.variations,
         CASE WHEN fc.flag_id IS NULL THEN NULL ELSE jsonb_build_object(
           'enabled', fc.enabled, 'off_variation', fc.off_variation, 'default_serve', fc.default_serve,
           'targets', fc.targets, 'rules', fc.rules, 'prerequisites', fc.prerequisites, 'version', fc.version
         ) END AS current,
         ru.name AS requester_name, rv.name AS reviewer_name
    FROM toggle.change_requests cr
    JOIN toggle.projects p ON p.id = cr.project_id
    JOIN toggle.environments e ON e.id = cr.environment_id
    JOIN toggle.flags f ON f.id = cr.flag_id
    LEFT JOIN toggle.flag_configs fc ON fc.flag_id = cr.flag_id AND fc.environment_id = cr.environment_id
    LEFT JOIN x1991.users ru ON ru.id = cr.requester_id
    LEFT JOIN x1991.users rv ON rv.id = cr.reviewer_id`;

function shapeOf(config: ConfigRow): TargetingShape {
  return {
    enabled: config.enabled,
    offVariation: config.off_variation,
    defaultServe: config.default_serve,
    targets: config.targets ?? {},
    rules: config.rules ?? [],
    prerequisites: config.prerequisites ?? [],
  };
}

const displayName = (name: string | null | undefined, email: string | null | undefined, fallback = 'Someone') =>
  name?.trim() || (email ? email.split('@')[0]! : fallback);

interface Viewer {
  userId: string;
  role: Role;
}

/** Why `viewer` can't review this request, or null if they can. */
function reviewBlock(viewer: Viewer, row: Pick<JoinedRow, 'status' | 'requester_id' | 'is_protected' | 'env_name'>): string | null {
  if (row.status !== 'pending') return 'This request is no longer waiting for a review.';
  if (row.requester_id === viewer.userId) return 'You made this request, so someone else needs to review it.';
  if (viewer.role === 'viewer') return 'Viewers can’t review changes. Ask an admin for member access.';
  if (row.is_protected && viewer.role !== 'admin') return `${row.env_name} is protected, so only admins can review changes to it.`;
  return null;
}

function toDto(row: JoinedRow, viewer: Viewer, plan: string): ChangeRequestDto {
  const variations = (row.variations ?? []) as Variation[];
  const current = row.current ? shapeOf(row.current) : null;
  const pending = row.status === 'pending';
  const changes = pending && current ? describeProposedChange(current, row.change, variations) : (row.changes ?? []);
  const headline = current ? changeHeadline(current, row.change, row.flag_key) : `Change ${row.flag_key}`;
  const blocked = reviewBlock(viewer, row);
  return {
    id: row.id,
    status: row.status,
    title: row.title || headline,
    description: row.description,
    headline,
    project: { id: row.project_id, slug: row.project_slug, name: row.project_name },
    environment: {
      id: row.environment_id,
      key: row.env_key,
      name: row.env_name,
      isProtected: row.is_protected,
      requiresReview: row.requires_review,
      reviewEnforced: isReviewEnforced(row.requires_review, plan),
    },
    flag: { id: row.flag_id, key: row.flag_key, name: row.flag_name, archived: row.flag_archived_at !== null },
    change: row.change,
    changes,
    baseVersion: Number(row.base_version),
    currentVersion: row.current ? Number(row.current.version) : null,
    outdated: pending && (!row.current || Number(row.current.version) !== Number(row.base_version)),
    requester: { id: row.requester_id, email: row.requester_email, name: displayName(row.requester_name, row.requester_email) },
    reviewer: row.reviewer_id
      ? { id: row.reviewer_id, email: row.reviewer_email ?? '', name: displayName(row.reviewer_name, row.reviewer_email) }
      : null,
    reviewComment: row.review_comment,
    error: row.error,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    reviewedAt: row.reviewed_at === null ? null : Number(row.reviewed_at),
    appliedAt: row.applied_at === null ? null : Number(row.applied_at),
    canReview: blocked === null,
    reviewBlockedReason: pending ? blocked : null,
    canCancel: pending && row.requester_id === viewer.userId,
  };
}

const viewerOf = (auth: AuthContext, access: OrgAccess): Viewer => ({ userId: auth.user.id, role: access.role });

async function loadJoined(orgId: string, id: string): Promise<JoinedRow> {
  const row = await maybeOne<JoinedRow>(`${SELECT_JOINED} WHERE cr.org_id = $1 AND cr.id = $2`, [orgId, id]);
  if (!row) throw notFound('No change request with that id in this workspace.');
  return row;
}

export async function getChangeRequest(auth: AuthContext, access: OrgAccess, id: string): Promise<ChangeRequestDto> {
  return toDto(await loadJoined(access.org.id, id), viewerOf(auth, access), access.org.plan);
}

/** The SQL that limits a list to requests `viewer` could approve or reject now. */
function waitingCondition(viewer: Viewer, add: (v: string | number) => string): string {
  if (viewer.role === 'viewer') return 'false';
  const own = `cr.status = 'pending' AND cr.requester_id <> ${add(viewer.userId)}`;
  return viewer.role === 'admin' ? own : `${own} AND NOT e.is_protected`;
}

export async function listChangeRequests(
  auth: AuthContext,
  access: OrgAccess,
  filters: {
    view?: ChangeRequestView;
    status?: ChangeRequestStatus;
    project?: string;
    flag?: string;
    env?: string;
    limit?: number;
    before?: number;
  } = {},
): Promise<{
  requests: ChangeRequestDto[];
  nextBefore: number | null;
  counts: { waiting: number; mine: number; pending: number };
}> {
  const viewer = viewerOf(auth, access);
  const params: Array<string | number> = [access.org.id];
  const add = (v: string | number) => {
    params.push(v);
    return `$${params.length}`;
  };
  const where = ['cr.org_id = $1'];
  if (filters.view === 'waiting') where.push(waitingCondition(viewer, add));
  if (filters.view === 'mine') where.push(`cr.requester_id = ${add(viewer.userId)}`);
  if (filters.status) where.push(`cr.status = ${add(filters.status)}`);
  if (filters.project) {
    const p = add(filters.project);
    where.push(`(p.id = ${p} OR p.slug = ${p})`);
  }
  if (filters.flag) {
    const f = add(filters.flag);
    where.push(`(f.id = ${f} OR f.key = ${f})`);
  }
  if (filters.env) {
    const e = add(filters.env);
    where.push(`(e.id = ${e} OR e.key = ${e})`);
  }
  if (filters.before !== undefined) where.push(`cr.created_at < ${add(filters.before)}`);
  const limit = Math.min(Math.max(1, Math.trunc(filters.limit ?? 50)), 200);
  const rows = await query<JoinedRow>(
    `${SELECT_JOINED} WHERE ${where.join(' AND ')} ORDER BY cr.created_at DESC, cr.id DESC LIMIT ${add(limit)}`,
    params,
  );

  // Counts for the tabs and the sidebar badge, across the whole workspace.
  const countParams: Array<string | number> = [access.org.id];
  const countAdd = (v: string | number) => {
    countParams.push(v);
    return `$${countParams.length}`;
  };
  const waiting = waitingCondition(viewer, countAdd);
  const me = countAdd(viewer.userId);
  const counts = await one<{ waiting: number; mine: number; pending: number }>(
    `SELECT count(*) FILTER (WHERE ${waiting})::int AS waiting,
            count(*) FILTER (WHERE cr.status = 'pending' AND cr.requester_id = ${me})::int AS mine,
            count(*) FILTER (WHERE cr.status = 'pending')::int AS pending
       FROM toggle.change_requests cr
       JOIN toggle.environments e ON e.id = cr.environment_id
      WHERE cr.org_id = $1`,
    countParams,
  );

  return {
    requests: rows.map((r) => toDto(r, viewer, access.org.plan)),
    nextBefore: rows.length === limit ? Number(rows[rows.length - 1]!.created_at) : null,
    counts,
  };
}

/** The same checks a direct save makes, so a request that can never apply is refused up front. */
async function validateProposal(
  flagAccess: FlagAccess,
  envAccess: EnvironmentAccess,
  proposed: TargetingShape,
): Promise<void> {
  const segments = await query<{ key: string }>('SELECT key FROM toggle.segments WHERE environment_id = $1', [
    envAccess.environment.id,
  ]);
  const issues = validateFlagConfig(
    {
      key: flagAccess.flag.key,
      valueType: flagAccess.flag.value_type,
      variations: flagAccess.flag.variations as Variation[],
      offVariation: proposed.offVariation,
      defaultServe: proposed.defaultServe,
      targets: proposed.targets,
      rules: proposed.rules,
      prerequisites: proposed.prerequisites,
    },
    new Set(segments.map((s) => s.key)),
  );
  if (issues.length > 0) throw badRequest(issues[0]!.message, { issues });

  const siblings = await query<{ key: string; prerequisites: Prerequisite[] }>(
    `SELECT f.key, fc.prerequisites
       FROM toggle.flags f
       JOIN toggle.flag_configs fc ON fc.flag_id = f.id AND fc.environment_id = $1
      WHERE f.project_id = $2 AND f.archived_at IS NULL`,
    [envAccess.environment.id, flagAccess.project.id],
  );
  const graph: Record<string, { key: string; prerequisites: Prerequisite[] }> = {};
  for (const s of siblings) graph[s.key] = s;
  graph[flagAccess.flag.key] = { key: flagAccess.flag.key, prerequisites: proposed.prerequisites };
  const cycles = detectPrerequisiteCycles(graph);
  if (cycles.length > 0) throw badRequest(`Prerequisite cycle detected: ${cycles[0]!.join(' -> ')}`);
}

/** Drops undefined fields so the stored change is exactly what was proposed. */
function cleanChange(change: ProposedChange): ProposedChange {
  const out: ProposedChange = {};
  for (const [k, v] of Object.entries(change)) {
    if (v !== undefined && !(k === 'rotateSalt' && v === false)) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

export async function createChangeRequest(
  auth: AuthContext,
  flagAccess: FlagAccess,
  envAccess: EnvironmentAccess,
  input: { change: ProposedChange; title?: string; description?: string },
): Promise<ChangeRequestDto> {
  const env = envAccess.environment;
  if (flagAccess.role === 'viewer') throw forbidden('Viewers can’t propose changes. Ask an admin for member access.');

  const review = await loadReviewRequirement(env.id, flagAccess.org.plan);
  if (!review.enforced) {
    throw new HttpError(
      409,
      'review_not_required',
      `Changes to ${env.name} don’t need a review. Save them directly.`,
      { reason: 'review_not_required', environment: env.key },
    );
  }

  const change = cleanChange(input.change);
  if (Object.keys(change).length === 0) throw badRequest('Describe the change: send at least one field in "change".');

  const now = Date.now();
  const id = newId('chg');
  const title = (input.title ?? '').trim();
  const description = (input.description ?? '').trim();
  const variations = flagAccess.flag.variations as Variation[];

  const { changes, headline, verb } = await tx(async (q) => {
    // Lock the config row so the pending limit holds when requests race.
    const rows = await q.query<ConfigRow>(
      `SELECT enabled, off_variation, default_serve, targets, rules, prerequisites, version
         FROM toggle.flag_configs WHERE flag_id = $1 AND environment_id = $2 AND org_id = $3
         FOR UPDATE`,
      [flagAccess.flag.id, env.id, flagAccess.org.id],
    );
    const current = rows[0];
    if (!current) throw notFound('Flag configuration not found');
    const shape = shapeOf(current);
    const changes = describeProposedChange(shape, change, variations);
    if (changes.length === 0) throw badRequest(`This matches what’s live in ${env.name} already, so there’s nothing to review.`);

    const pending = await q.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM toggle.change_requests
        WHERE flag_id = $1 AND environment_id = $2 AND status = 'pending'`,
      [flagAccess.flag.id, env.id],
    );
    if ((pending[0]?.count ?? 0) >= MAX_PENDING_PER_FLAG_ENV) {
      throw new HttpError(
        409,
        'too_many_pending',
        `${flagAccess.flag.key} already has ${MAX_PENDING_PER_FLAG_ENV} changes waiting for review in ${env.name}. Review or cancel some first.`,
        { limit: MAX_PENDING_PER_FLAG_ENV },
      );
    }

    await validateProposal(flagAccess, envAccess, {
      enabled: change.enabled ?? shape.enabled,
      offVariation: change.offVariation ?? shape.offVariation,
      defaultServe: change.defaultServe ?? shape.defaultServe,
      targets: change.targets ?? shape.targets,
      rules: change.rules ?? shape.rules,
      prerequisites: change.prerequisites ?? shape.prerequisites,
    });

    await q.exec(
      `INSERT INTO toggle.change_requests
         (id, org_id, project_id, environment_id, flag_id, change, changes, base_version, title, description,
          status, requester_id, requester_email, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10, 'pending', $11, $12, $13, $13)`,
      [
        id,
        flagAccess.org.id,
        flagAccess.project.id,
        env.id,
        flagAccess.flag.id,
        jsonb(change),
        jsonb(changes),
        current.version,
        title,
        description,
        auth.user.id,
        auth.user.email ?? '',
        now,
      ],
    );
    return { changes, headline: changeHeadline(shape, change, flagAccess.flag.key), verb: changeVerb(shape, change) };
  });

  await recordAudit({
    orgId: flagAccess.org.id,
    projectId: flagAccess.project.id,
    environmentId: env.id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'change_request.created',
    resourceType: 'flag_config',
    resourceId: `${flagAccess.flag.id}:${env.id}`,
    summary: `Asked for a review to ${verb} "${flagAccess.flag.key}" in ${env.key}`,
    after: {
      requestId: id,
      title: title || headline,
      verb,
      description,
      change,
      changes,
      requesterName: displayName(auth.user.name, auth.user.email),
    },
  });

  return getChangeRequest(auth, { org: flagAccess.org, role: flagAccess.role }, id);
}

function assertCanReview(viewer: Viewer, row: JoinedRow): void {
  if (row.status !== 'pending') {
    throw new HttpError(409, 'change_request_closed', `This request is already ${row.status}, so it can’t be reviewed.`, {
      status: row.status,
    });
  }
  const blocked = reviewBlock(viewer, row);
  if (blocked) throw forbidden(blocked);
}

/** Moves a pending request to a closed status exactly once. Returns false if someone else got there first. */
async function closePending(
  id: string,
  orgId: string,
  status: Exclude<ChangeRequestStatus, 'pending'>,
  fields: { reviewerId?: string; reviewerEmail?: string; comment?: string | null; error?: string | null },
  now: number,
): Promise<boolean> {
  const row = await maybeOne<{ id: string }>(
    `UPDATE toggle.change_requests
        SET status = $3,
            reviewer_id = COALESCE($4, reviewer_id),
            reviewer_email = COALESCE($5, reviewer_email),
            review_comment = COALESCE($6, review_comment),
            error = $7,
            reviewed_at = CASE WHEN $4::text IS NULL THEN reviewed_at ELSE $8 END,
            updated_at = $8
      WHERE id = $1 AND org_id = $2 AND status = 'pending'
      RETURNING id`,
    [id, orgId, status, fields.reviewerId ?? null, fields.reviewerEmail ?? null, fields.comment ?? null, fields.error ?? null, now],
  );
  return Boolean(row);
}

async function settleApproved(id: string, status: 'applied' | 'stale' | 'failed', error: string | null, now: number) {
  await exec(
    `UPDATE toggle.change_requests
        SET status = $2, error = $3, applied_at = $4, updated_at = $5
      WHERE id = $1 AND status = 'approved'`,
    [id, status, error, status === 'applied' ? now : null, now],
  );
}

const raced = () =>
  new HttpError(409, 'change_request_closed', 'Someone else reviewed or cancelled this request just now. Reload to see it.');

export async function approveChangeRequest(
  auth: AuthContext,
  access: OrgAccess,
  id: string,
  input: { comment?: string } = {},
): Promise<{ request: ChangeRequestDto; rulesetVersion: number }> {
  const viewer = viewerOf(auth, access);
  const row = await loadJoined(access.org.id, id);
  assertCanReview(viewer, row);

  const comment = input.comment?.trim() || null;
  const now = Date.now();
  if (!(await closePending(id, access.org.id, 'approved', { reviewerId: auth.user.id, reviewerEmail: auth.user.email ?? '', comment }, now))) {
    throw raced();
  }

  const requester = displayName(row.requester_name, row.requester_email);
  const approver = displayName(auth.user.name, auth.user.email);
  const baseAudit = {
    orgId: access.org.id,
    projectId: row.project_id,
    environmentId: row.environment_id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    resourceType: 'flag_config' as const,
    resourceId: `${row.flag_id}:${row.environment_id}`,
  };
  const current = row.current ? shapeOf(row.current) : null;
  const verb = current ? changeVerb(current, row.change) : 'change';
  const details = { requestId: id, title: row.title, verb, requesterName: requester, reviewerName: approver, comment };

  // Stale: the environment changed after the request was made. Apply nothing.
  if (!row.current || Number(row.current.version) !== Number(row.base_version)) {
    const message = staleMessage(row.env_name);
    await settleApproved(id, 'stale', message, now);
    await recordAudit({
      ...baseAudit,
      action: 'change_request.stale',
      summary: `Did not apply ${requester}’s change to "${row.flag_key}" in ${row.env_key}: ${row.env_name} changed after it was made`,
      after: details,
    });
    throw new HttpError(409, 'change_request_stale', message, { reason: 'stale', requestId: id });
  }

  const loaded = await maybeOne<{ flag: FlagRow; environment: EnvironmentRow; project: ProjectRow }>(
    `SELECT to_jsonb(f) AS flag, to_jsonb(e) - 'signing_private_key_enc' AS environment, to_jsonb(p) AS project
       FROM toggle.flags f
       JOIN toggle.environments e ON e.id = $2
       JOIN toggle.projects p ON p.id = f.project_id
      WHERE f.id = $1 AND f.org_id = $3`,
    [row.flag_id, row.environment_id, access.org.id],
  );

  try {
    if (!loaded) throw notFound('The flag or environment no longer exists.');
    if (loaded.flag.archived_at) throw badRequest('The flag was archived, so the change can’t be applied.');
    if (loaded.project.archived_at) throw badRequest('The project was archived, so the change can’t be applied.');
    const flagAccess: FlagAccess = { org: access.org, role: access.role, project: loaded.project, flag: loaded.flag };
    const envAccess: EnvironmentAccess = { org: access.org, role: access.role, project: loaded.project, environment: loaded.environment };
    const result = await updateFlagEnvironmentConfig(auth, flagAccess, envAccess, row.change, {
      reviewed: true,
      expectedVersion: Number(row.base_version),
      audit: {
        action: 'change_request.approved',
        summary: `Approved change to "${row.flag_key}" in ${row.env_key} (requested by ${requester}, approved by ${approver})`,
        after: details,
      },
    });
    await settleApproved(id, 'applied', null, Date.now());
    return { request: await getChangeRequest(auth, access, id), rulesetVersion: result.rulesetVersion };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    // Lost a race with another write between the check above and the update.
    if (err instanceof HttpError && err.extra.reason === 'stale_version') {
      await settleApproved(id, 'stale', staleMessage(row.env_name), Date.now());
      await recordAudit({
        ...baseAudit,
        action: 'change_request.stale',
        summary: `Did not apply ${requester}’s change to "${row.flag_key}" in ${row.env_key}: ${row.env_name} changed after it was made`,
        after: details,
      });
      throw new HttpError(409, 'change_request_stale', staleMessage(row.env_name), { reason: 'stale', requestId: id });
    }
    await settleApproved(id, 'failed', message, Date.now());
    await recordAudit({
      ...baseAudit,
      action: 'change_request.failed',
      summary: `Approved ${requester}’s change to "${row.flag_key}" in ${row.env_key}, but it could not be applied: ${message}`,
      after: { ...details, error: message },
    });
    if (!(err instanceof HttpError)) console.error('[toggle] applying change request failed:', message);
    throw new HttpError(409, 'change_request_failed', `The change couldn’t be applied: ${message}`, { reason: 'failed', requestId: id });
  }
}

export async function rejectChangeRequest(
  auth: AuthContext,
  access: OrgAccess,
  id: string,
  input: { comment: string },
): Promise<{ request: ChangeRequestDto }> {
  const comment = input.comment.trim();
  if (!comment) throw badRequest('Add a comment so the author knows what to change.');
  const viewer = viewerOf(auth, access);
  const row = await loadJoined(access.org.id, id);
  assertCanReview(viewer, row);
  const now = Date.now();
  if (!(await closePending(id, access.org.id, 'rejected', { reviewerId: auth.user.id, reviewerEmail: auth.user.email ?? '', comment }, now))) {
    throw raced();
  }
  const requester = displayName(row.requester_name, row.requester_email);
  const reviewer = displayName(auth.user.name, auth.user.email);
  const verb = row.current ? changeVerb(shapeOf(row.current), row.change) : 'change';
  await recordAudit({
    orgId: access.org.id,
    projectId: row.project_id,
    environmentId: row.environment_id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'change_request.rejected',
    resourceType: 'flag_config',
    resourceId: `${row.flag_id}:${row.environment_id}`,
    summary: `Rejected ${requester}’s change to "${row.flag_key}" in ${row.env_key}: ${comment}`,
    after: { requestId: id, title: row.title, verb, requesterName: requester, reviewerName: reviewer, comment },
  });
  return { request: await getChangeRequest(auth, access, id) };
}

export async function cancelChangeRequest(auth: AuthContext, access: OrgAccess, id: string): Promise<{ request: ChangeRequestDto }> {
  const row = await loadJoined(access.org.id, id);
  if (row.requester_id !== auth.user.id) throw forbidden('Only the person who made this request can cancel it.');
  if (row.status !== 'pending') {
    throw new HttpError(409, 'change_request_closed', `This request is already ${row.status}, so it can’t be cancelled.`, {
      status: row.status,
    });
  }
  if (!(await closePending(id, access.org.id, 'cancelled', {}, Date.now()))) throw raced();
  const requester = displayName(row.requester_name, row.requester_email);
  const verb = row.current ? changeVerb(shapeOf(row.current), row.change) : 'change';
  await recordAudit({
    orgId: access.org.id,
    projectId: row.project_id,
    environmentId: row.environment_id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'change_request.cancelled',
    resourceType: 'flag_config',
    resourceId: `${row.flag_id}:${row.environment_id}`,
    summary: `Cancelled their request to ${verb} "${row.flag_key}" in ${row.env_key}`,
    after: { requestId: id, title: row.title, verb, requesterName: requester },
  });
  return { request: await getChangeRequest(auth, access, id) };
}
