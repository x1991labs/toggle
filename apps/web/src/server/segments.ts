import { validateSegment, type Clause } from '@x1991/toggle-engine';
import type { AuthContext, EnvironmentAccess } from './access.ts';
import { recordAudit } from './audit.ts';
import { compileAndPublishEnvironment } from './compiler.ts';
import { exec, jsonb, maybeOne, one, query } from './db.ts';
import { badRequest, conflict, forbidden, notFound } from './errors.ts';
import { newId } from './ids.ts';

export async function listSegments(environmentId: string, orgId: string) {
  return query(
    'SELECT * FROM toggle.segments WHERE environment_id = $1 AND org_id = $2 ORDER BY key ASC',
    [environmentId, orgId],
  );
}

export async function createSegment(
  auth: AuthContext,
  access: EnvironmentAccess,
  input: {
    key: string;
    name: string;
    description?: string;
    includedKeys?: string[];
    excludedKeys?: string[];
    rules?: Array<{ id: string; clauses: Clause[] }>;
  },
) {
  if (access.environment.is_protected && access.role !== 'admin') {
    throw forbidden('Protected environment requires admin role');
  }
  const key = input.key.trim().toLowerCase();
  const rules = input.rules ?? [];
  const issues = validateSegment({ key, rules });
  if (issues.length > 0) throw badRequest(issues[0]!.message, { issues });

  const existing = await maybeOne<{ id: string }>(
    'SELECT id FROM toggle.segments WHERE environment_id = $1 AND key = $2',
    [access.environment.id, key],
  );
  if (existing) throw conflict(`Segment "${key}" already exists in this environment`);

  const id = newId('seg');
  const now = Date.now();
  const row = await one(
    `INSERT INTO toggle.segments (id, org_id, environment_id, key, name, description, included_keys, excluded_keys, rules, version, updated_by, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, 1, $10, $11, $11)
     RETURNING *`,
    [
      id,
      access.org.id,
      access.environment.id,
      key,
      input.name.trim(),
      (input.description ?? '').trim(),
      jsonb(input.includedKeys ?? []),
      jsonb(input.excludedKeys ?? []),
      jsonb(rules),
      auth.user.id,
      now,
    ],
  );

  await compileAndPublishEnvironment(access.environment.id);

  await recordAudit({
    orgId: access.org.id,
    projectId: access.project.id,
    environmentId: access.environment.id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'segment.created',
    resourceType: 'segment',
    resourceId: id,
    summary: `Created segment "${key}" in ${access.environment.key}`,
    after: row,
  });

  return row;
}

export async function updateSegment(
  auth: AuthContext,
  access: EnvironmentAccess,
  segmentRef: string,
  input: {
    name?: string;
    description?: string;
    includedKeys?: string[];
    excludedKeys?: string[];
    rules?: Array<{ id: string; clauses: Clause[] }>;
  },
) {
  if (access.environment.is_protected && access.role !== 'admin') {
    throw forbidden('Protected environment requires admin role');
  }
  const existing = await maybeOne<{ id: string; key: string; rules: Array<{ id: string; clauses: Clause[] }> }>(
    `SELECT id, key, rules FROM toggle.segments
      WHERE environment_id = $1 AND org_id = $2 AND (id = $3 OR key = $3)
      LIMIT 1`,
    [access.environment.id, access.org.id, segmentRef],
  );
  if (!existing) throw notFound('Segment not found');

  const nextRules = input.rules ?? existing.rules;
  const issues = validateSegment({ key: existing.key, rules: nextRules });
  if (issues.length > 0) throw badRequest(issues[0]!.message, { issues });

  const now = Date.now();
  const updated = await one(
    `UPDATE toggle.segments
        SET name = COALESCE($3, name),
            description = COALESCE($4, description),
            included_keys = COALESCE($5::jsonb, included_keys),
            excluded_keys = COALESCE($6::jsonb, excluded_keys),
            rules = COALESCE($7::jsonb, rules),
            version = version + 1,
            updated_by = $8,
            updated_at = $9
      WHERE id = $1 AND org_id = $2
      RETURNING *`,
    [
      existing.id,
      access.org.id,
      input.name?.trim() ?? null,
      input.description?.trim() ?? null,
      input.includedKeys ? jsonb(input.includedKeys) : null,
      input.excludedKeys ? jsonb(input.excludedKeys) : null,
      input.rules ? jsonb(input.rules) : null,
      auth.user.id,
      now,
    ],
  );

  await compileAndPublishEnvironment(access.environment.id);

  await recordAudit({
    orgId: access.org.id,
    projectId: access.project.id,
    environmentId: access.environment.id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'segment.updated',
    resourceType: 'segment',
    resourceId: existing.id,
    summary: `Updated segment "${existing.key}" in ${access.environment.key}`,
    before: existing,
    after: updated,
  });

  return updated;
}

export async function deleteSegment(auth: AuthContext, access: EnvironmentAccess, segmentRef: string) {
  if (access.environment.is_protected && access.role !== 'admin') {
    throw forbidden('Protected environment requires admin role');
  }
  const existing = await maybeOne<{ id: string; key: string }>(
    `SELECT id, key FROM toggle.segments
      WHERE environment_id = $1 AND org_id = $2 AND (id = $3 OR key = $3)
      LIMIT 1`,
    [access.environment.id, access.org.id, segmentRef],
  );
  if (!existing) throw notFound('Segment not found');

  await exec('DELETE FROM toggle.segments WHERE id = $1', [existing.id]);
  await compileAndPublishEnvironment(access.environment.id);

  await recordAudit({
    orgId: access.org.id,
    projectId: access.project.id,
    environmentId: access.environment.id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'segment.deleted',
    resourceType: 'segment',
    resourceId: existing.id,
    summary: `Deleted segment "${existing.key}" in ${access.environment.key}`,
  });
}
