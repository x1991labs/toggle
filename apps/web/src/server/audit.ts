import { trackEvent } from './adapters/analytics/index.ts';
import { exec, jsonb, query } from './db.ts';
import { newId } from './ids.ts';
import { notifyAuditEvent } from './integrations.ts';

export interface AuditInput {
  orgId: string;
  projectId?: string | null;
  environmentId?: string | null;
  actorId: string;
  actorEmail?: string;
  action: string;
  resourceType:
    | 'project'
    | 'environment'
    | 'sdk_key'
    | 'flag'
    | 'flag_config'
    | 'segment'
    | 'member'
    | 'billing'
    | 'api_token'
    | 'integration';
  resourceId: string;
  summary: string;
  before?: unknown;
  after?: unknown;
}

export interface AuditLogEntry {
  id: string;
  org_id: string;
  project_id: string | null;
  environment_id: string | null;
  actor_id: string;
  actor_email: string;
  action: string;
  resource_type: string;
  resource_id: string;
  summary: string;
  before_json: unknown;
  after_json: unknown;
  created_at: number;
}

export async function recordAudit(input: AuditInput): Promise<void> {
  const id = newId('aud');
  const createdAt = Date.now();
  await exec(
    `INSERT INTO toggle.audit_log
       (id, org_id, project_id, environment_id, actor_id, actor_email, action, resource_type, resource_id, summary, before_json, after_json, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13)`,
    [
      id,
      input.orgId,
      input.projectId ?? null,
      input.environmentId ?? null,
      input.actorId,
      input.actorEmail ?? '',
      input.action,
      input.resourceType,
      input.resourceId,
      input.summary,
      input.before !== undefined ? jsonb(input.before) : null,
      input.after !== undefined ? jsonb(input.after) : null,
      createdAt,
    ],
  );
  // Webhooks and Slack messages go out after the response; this only schedules them.
  notifyAuditEvent({
    id,
    orgId: input.orgId,
    projectId: input.projectId ?? null,
    environmentId: input.environmentId ?? null,
    actorId: input.actorId,
    actorEmail: input.actorEmail ?? '',
    action: input.action,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    summary: input.summary,
    before: input.before,
    after: input.after,
    createdAt,
  });
  await trackEvent(input.action, input.actorId, {
    org_id: input.orgId,
    resource_type: input.resourceType,
    ...(input.projectId ? { project_id: input.projectId } : {}),
    ...(input.environmentId ? { environment_id: input.environmentId } : {}),
  });
}

export async function listAuditEvents(
  orgId: string,
  options: {
    projectId?: string;
    resourceType?: string;
    resourceId?: string;
    actorId?: string;
    limit?: number;
    beforeCreatedAt?: number;
  } = {},
): Promise<AuditLogEntry[]> {
  const conditions = ['org_id = $1'];
  const params: Array<string | number> = [orgId];

  if (options.projectId) {
    params.push(options.projectId);
    conditions.push(`project_id = $${params.length}`);
  }
  if (options.resourceType) {
    params.push(options.resourceType);
    conditions.push(`resource_type = $${params.length}`);
  }
  if (options.resourceId) {
    // Per-environment changes are recorded as "<id>:<environmentId>", so match those too.
    params.push(options.resourceId);
    conditions.push(`(resource_id = $${params.length} OR resource_id LIKE $${params.length} || ':%')`);
  }
  if (options.actorId) {
    params.push(options.actorId);
    conditions.push(`actor_id = $${params.length}`);
  }
  if (options.beforeCreatedAt !== undefined) {
    params.push(options.beforeCreatedAt);
    conditions.push(`created_at < $${params.length}`);
  }

  const limit = Math.min(Math.max(1, options.limit ?? 50), 200);
  params.push(limit);

  return query<AuditLogEntry>(
    `SELECT id, org_id, project_id, environment_id, actor_id, actor_email, action, resource_type, resource_id, summary, before_json, after_json, created_at
       FROM toggle.audit_log
      WHERE ${conditions.join(' AND ')}
      ORDER BY created_at DESC
      LIMIT $${params.length}`,
    params,
  );
}
