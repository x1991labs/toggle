import type { AuthContext } from './access.ts';
import { recordAudit } from './audit.ts';
import { compileAndPublishEnvironment } from './compiler.ts';
import { randomToken, sha256Hex } from './crypto.ts';
import { exec, maybeOne, one, query, tx } from './db.ts';
import { getPlan } from './entitlements.ts';
import { conflict, notFound, quotaExceeded } from './errors.ts';
import { newId, slugify } from './ids.ts';

export interface ProjectListItem {
  id: string;
  slug: string;
  name: string;
  description: string;
  flag_count: number;
  env_count: number;
  archived_at: number | null;
  created_at: number;
  updated_at: number;
}

/** Active projects, oldest first; or with `archived: true`, archived projects, most recently archived first. */
export async function listProjects(orgId: string, options: { archived?: boolean } = {}) {
  return query<ProjectListItem>(
    `SELECT p.id, p.slug, p.name, p.description, p.archived_at, p.created_at, p.updated_at,
            (SELECT count(*)::int FROM toggle.flags f WHERE f.project_id = p.id AND f.archived_at IS NULL) AS flag_count,
            (SELECT count(*)::int FROM toggle.environments e WHERE e.project_id = p.id) AS env_count
       FROM toggle.projects p
      WHERE p.org_id = $1 AND p.archived_at IS ${options.archived ? 'NOT NULL' : 'NULL'}
      ORDER BY ${options.archived ? 'p.archived_at DESC' : 'p.created_at ASC'}`,
    [orgId],
  );
}

async function assertProjectQuota(org: { id: string; plan: string }, verb: 'create' | 'restore') {
  const plan = getPlan(org.plan);
  if (plan.limits.projects === null) return;
  const countRow = await one<{ count: number }>(
    'SELECT count(*)::int AS count FROM toggle.projects WHERE org_id = $1 AND archived_at IS NULL',
    [org.id],
  );
  if (countRow.count >= plan.limits.projects) {
    throw quotaExceeded(
      verb === 'create'
        ? `Your ${plan.name} plan allows up to ${plan.limits.projects} project(s). Upgrade to Pro for unlimited projects.`
        : `Your ${plan.name} plan allows up to ${plan.limits.projects} active project(s). Archive one or upgrade to Pro to restore this project.`,
      { limit: plan.limits.projects },
    );
  }
}

export async function createProject(
  auth: AuthContext,
  input: { name: string; slug?: string; description?: string },
) {
  const org = auth.org!;
  await assertProjectQuota(org, 'create');

  const slug = slugify(input.slug || input.name);
  const existing = await maybeOne<{ id: string }>(
    'SELECT id FROM toggle.projects WHERE org_id = $1 AND slug = $2',
    [org.id, slug],
  );
  if (existing) throw conflict(`A project with slug "${slug}" already exists`);

  const now = Date.now();
  const projectId = newId('prj');
  const devEnvId = newId('env');
  const prodEnvId = newId('env');

  await tx(async (q) => {
    await q.exec(
      `INSERT INTO toggle.projects (id, org_id, slug, name, description, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $6)`,
      [projectId, org.id, slug, input.name.trim(), (input.description ?? '').trim(), now],
    );
    await q.exec(
      `INSERT INTO toggle.environments (id, org_id, project_id, key, name, is_protected, sort_order, ruleset_version, created_at, updated_at)
       VALUES
         ($1, $3, $4, 'development', 'Development', false, 0, 1, $5, $5),
         ($2, $3, $4, 'production', 'Production', false, 1, 1, $5, $5)`,
      [devEnvId, prodEnvId, org.id, projectId, now],
    );
    for (const [envId, kind, label] of [
      [devEnvId, 'server', 'Development Server Key'],
      [prodEnvId, 'server', 'Production Server Key'],
    ] as const) {
      const secret = `tgl_srv_${randomToken(16)}`;
      await q.exec(
        `INSERT INTO toggle.sdk_keys (id, org_id, environment_id, kind, label, key_prefix, key_hash, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [newId('key'), org.id, envId, kind, label, secret.slice(0, 14), sha256Hex(secret), auth.user.id, now],
      );
    }
  });

  await compileAndPublishEnvironment(devEnvId);
  await compileAndPublishEnvironment(prodEnvId);

  await recordAudit({
    orgId: org.id,
    projectId,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'project.created',
    resourceType: 'project',
    resourceId: projectId,
    summary: `Created project "${input.name.trim()}" (${slug})`,
    after: { id: projectId, slug, name: input.name.trim() },
  });

  return one('SELECT * FROM toggle.projects WHERE id = $1', [projectId]);
}

export async function updateProject(
  auth: AuthContext,
  projectId: string,
  input: { name?: string; description?: string },
) {
  const org = auth.org!;
  const before = await one<{ name: string }>('SELECT * FROM toggle.projects WHERE id = $1 AND org_id = $2', [projectId, org.id]);
  const now = Date.now();
  const updated = await one<{ name: string }>(
    `UPDATE toggle.projects
        SET name = COALESCE($3, name),
            description = COALESCE($4, description),
            updated_at = $5
      WHERE id = $1 AND org_id = $2
      RETURNING *`,
    [projectId, org.id, input.name?.trim() ?? null, input.description?.trim() ?? null, now],
  );

  await recordAudit({
    orgId: org.id,
    projectId,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'project.updated',
    resourceType: 'project',
    resourceId: projectId,
    summary:
      before.name !== updated.name ? `Renamed project "${before.name}" to "${updated.name}"` : `Updated project "${updated.name}"`,
    before,
    after: updated,
  });

  return updated;
}

export async function archiveProject(auth: AuthContext, projectId: string) {
  const org = auth.org!;
  const active = await one<{ count: number }>(
    'SELECT count(*)::int AS count FROM toggle.projects WHERE org_id = $1 AND archived_at IS NULL',
    [org.id],
  );
  if (active.count <= 1) {
    throw conflict('This is the only active project. Create or restore another project before archiving it.');
  }
  const now = Date.now();
  const row = await maybeOne<{ name: string; slug: string }>(
    'UPDATE toggle.projects SET archived_at = $3, updated_at = $3 WHERE id = $1 AND org_id = $2 RETURNING name, slug',
    [projectId, org.id, now],
  );
  await recordAudit({
    orgId: org.id,
    projectId,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'project.archived',
    resourceType: 'project',
    resourceId: projectId,
    summary: row ? `Archived project "${row.name}" (${row.slug})` : 'Archived project',
  });
}

/** Brings an archived project back, counting it against the plan's project limit like a new one. */
export async function restoreProject(auth: AuthContext, projectRef: string) {
  const org = auth.org!;
  const project = await maybeOne<{ id: string; slug: string; name: string }>(
    `SELECT id, slug, name FROM toggle.projects
      WHERE org_id = $1 AND archived_at IS NOT NULL AND (id = $2 OR slug = $2)
      ORDER BY (id = $2) DESC LIMIT 1`,
    [org.id, projectRef],
  );
  if (!project) throw notFound('Archived project not found');
  await assertProjectQuota(org, 'restore');

  const now = Date.now();
  const restored = await one(
    'UPDATE toggle.projects SET archived_at = NULL, updated_at = $3 WHERE id = $1 AND org_id = $2 RETURNING *',
    [project.id, org.id, now],
  );
  await recordAudit({
    orgId: org.id,
    projectId: project.id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'project.restored',
    resourceType: 'project',
    resourceId: project.id,
    summary: `Restored project "${project.name}" (${project.slug})`,
  });
  return restored;
}
