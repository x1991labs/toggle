import { maybeOne, one, exec, tx, jsonb } from './db.ts';
import { trackEvent } from './adapters/analytics/index.ts';
import { PRODUCT } from './env.ts';
import { newId, slugify } from './ids.ts';
import { randomToken, sha256Hex } from './crypto.ts';
import type { IdentitySession } from './adapters/identity/types.ts';
import type { AuthMode } from '../lib/api-types.ts';
import { compileAndPublishEnvironment } from './compiler.ts';

export interface UserDto {
  id: string;
  email: string;
  name: string;
}

export interface OrgRow {
  id: string;
  slug: string;
  name: string;
  plan: string;
  subscription_status: string | null;
  seats: number | null;
  cancel_at_period_end: boolean;
  current_period_end: number | null;
}

function sessionOrg(session: IdentitySession): { id: string; role: string } {
  if (session.org) return { id: session.org.id, role: session.org.role };
  return { id: `org_personal_${session.userId}`, role: 'org:admin' };
}

/*
 * Every authenticated request runs through syncSession. Once a user, their
 * org, their membership and the starter project exist, nothing needs writing,
 * so one read answers everything the slow path below would look up in five
 * round trips (plus a membership write) to the database.
 */
async function syncSessionFast(session: IdentitySession): Promise<{
  user: UserDto;
  org: OrgRow;
  providerRole: string;
  roleOverride: string | null;
} | null> {
  const { id: orgId, role: providerRole } = sessionOrg(session);
  const row = await maybeOne<{
    id: string;
    email: string;
    name: string;
    org_id: string | null;
    org_slug: string;
    org_name: string;
    plan: string;
    subscription_status: string | null;
    seats: number | null;
    cancel_at_period_end: boolean;
    current_period_end: number | null;
    membership_role: string | null;
    role_override: string | null;
    has_project: boolean;
  }>(
    `SELECT u.id, u.email, u.name,
            o.id AS org_id, o.slug AS org_slug, o.name AS org_name,
            coalesce(s.plan, 'free') AS plan,
            s.status AS subscription_status,
            s.seats,
            coalesce(s.cancel_at_period_end, false) AS cancel_at_period_end,
            s.current_period_end,
            m.role AS membership_role,
            r.role AS role_override,
            EXISTS (SELECT 1 FROM toggle.projects p WHERE p.org_id = $2) AS has_project
       FROM x1991.users u
       LEFT JOIN x1991.organizations o ON o.id = $2 AND o.deleted_at IS NULL
       LEFT JOIN x1991.subscriptions s ON s.org_id = o.id AND s.product = $3
       LEFT JOIN x1991.memberships m ON m.org_id = o.id AND m.user_id = u.id
       LEFT JOIN toggle.member_roles r ON r.org_id = o.id AND r.user_id = u.id
      WHERE u.id = $1`,
    [session.userId, orgId, PRODUCT],
  );
  if (!row || !row.org_id || row.membership_role !== providerRole || !row.has_project) return null;
  return {
    user: { id: row.id, email: row.email, name: row.name },
    org: {
      id: row.org_id,
      slug: row.org_slug,
      name: row.org_name,
      plan: row.plan,
      subscription_status: row.subscription_status,
      seats: row.seats,
      cancel_at_period_end: row.cancel_at_period_end,
      current_period_end: row.current_period_end,
    },
    providerRole,
    roleOverride: row.role_override,
  };
}

export async function syncSession(
  session: IdentitySession,
  _opts: { mode: AuthMode },
): Promise<{
  user: UserDto;
  org: OrgRow | null;
  providerRole: string | null;
  roleOverride: string | null;
}> {
  const fast = await syncSessionFast(session);
  if (fast) return fast;

  const now = Date.now();
  const existingUser = await maybeOne<UserDto>('SELECT id, email, name FROM x1991.users WHERE id = $1', [session.userId]);
  let user: UserDto;
  if (existingUser) {
    user = existingUser;
  } else {
    const loaded = await session.loadUser();
    user = await one<UserDto>(
      `INSERT INTO x1991.users (id, email, name, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $4)
       ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, name = EXCLUDED.name, updated_at = EXCLUDED.updated_at
       RETURNING id, email, name`,
      [session.userId, loaded.email, loaded.name, now],
    );
  }

  const effectiveOrg = session.org ?? {
    id: `org_personal_${user.id}`,
    slug: `personal-${user.id.replace(/[^a-zA-Z0-9]/g, '').slice(-10).toLowerCase() || 'user'}`,
    role: 'org:admin',
  };
  const isPersonalFallback = session.org === null;

  const orgId = effectiveOrg.id;
  const providerRole = effectiveOrg.role;

  let org = await maybeOne<OrgRow>(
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

  if (!org) {
    const loadedOrg = isPersonalFallback
      ? {
          name: `${user.name || user.email || 'Personal'} Workspace`,
          slug: effectiveOrg.slug,
        }
      : await session.loadOrg();
    const orgSlug = slugify(loadedOrg.slug || effectiveOrg.slug || loadedOrg.name || orgId);
    const orgName = loadedOrg.name || orgSlug;

    await tx(async (q) => {
      await q.exec(
        `INSERT INTO x1991.organizations (id, slug, name, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $4)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, updated_at = EXCLUDED.updated_at`,
        [orgId, orgSlug, orgName, now],
      );
      await q.exec(
        `INSERT INTO x1991.subscriptions (org_id, product, plan, status, created_at, updated_at)
         VALUES ($1, $2, 'free', 'active', $3, $3)
         ON CONFLICT (org_id, product) DO NOTHING`,
        [orgId, PRODUCT, now],
      );
    });

    org = await one<OrgRow>(
      `SELECT o.id, o.slug, o.name,
              coalesce(s.plan, 'free') AS plan,
              s.status AS subscription_status,
              s.seats,
              coalesce(s.cancel_at_period_end, false) AS cancel_at_period_end,
              s.current_period_end
         FROM x1991.organizations o
         LEFT JOIN x1991.subscriptions s ON s.org_id = o.id AND s.product = $2
        WHERE o.id = $1`,
      [orgId, PRODUCT],
    );
  }

  await exec(
    `INSERT INTO x1991.memberships (org_id, user_id, role, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $4)
     ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role, updated_at = EXCLUDED.updated_at`,
    [orgId, user.id, providerRole, now],
  );

  const override = await maybeOne<{ role: string }>(
    'SELECT role FROM toggle.member_roles WHERE org_id = $1 AND user_id = $2',
    [orgId, user.id],
  );

  // Auto-provision starter project + environments + first flag on brand-new orgs for <60s onboarding.
  await ensureStarterWorkspace(orgId, user.id);

  return {
    user,
    org,
    providerRole,
    roleOverride: override?.role ?? null,
  };
}

export async function ensureStarterWorkspace(orgId: string, actorUserId: string): Promise<void> {
  const existing = await maybeOne<{ id: string }>(
    'SELECT id FROM toggle.projects WHERE org_id = $1 LIMIT 1',
    [orgId],
  );
  if (existing) return;

  const now = Date.now();
  const projectId = newId('prj');
  const devEnvId = newId('env');
  const prodEnvId = newId('env');
  const flagId = newId('flg');

  await tx(async (q) => {
    // Re-check inside tx to keep concurrent first requests idempotent
    const check = await q.query<{ id: string }>('SELECT id FROM toggle.projects WHERE org_id = $1 LIMIT 1', [orgId]);
    if (check.length > 0) return;

    await q.exec(
      `INSERT INTO toggle.projects (id, org_id, slug, name, description, created_at, updated_at)
       VALUES ($1, $2, 'default', 'Default Project', 'Starter feature flag workspace.', $3, $3)`,
      [projectId, orgId, now],
    );

    await q.exec(
      `INSERT INTO toggle.environments (id, org_id, project_id, key, name, is_protected, sort_order, ruleset_version, created_at, updated_at)
       VALUES
         ($1, $3, $4, 'development', 'Development', false, 0, 1, $5, $5),
         ($2, $3, $4, 'production', 'Production', false, 1, 1, $5, $5)`,
      [devEnvId, prodEnvId, orgId, projectId, now],
    );

    // Starter SDK keys (server + client in development, server in production)
    for (const [envId, kind, label] of [
      [devEnvId, 'server', 'Development Server Key'],
      [devEnvId, 'client', 'Development Client Key'],
      [prodEnvId, 'server', 'Production Server Key'],
    ] as const) {
      const secret = `tgl_${kind === 'server' ? 'srv' : 'cli'}_${randomToken(16)}`;
      await q.exec(
        `INSERT INTO toggle.sdk_keys (id, org_id, environment_id, kind, label, key_prefix, key_hash, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [newId('key'), orgId, envId, kind, label, secret.slice(0, 14), sha256Hex(secret), actorUserId, now],
      );
    }

    const variations = [
      { key: 'on', value: true, name: 'Enabled' },
      { key: 'off', value: false, name: 'Disabled' },
    ];
    await q.exec(
      `INSERT INTO toggle.flags (id, org_id, project_id, key, name, description, value_type, variations, client_side_available, tags, temporary, created_by, created_at, updated_at)
       VALUES ($1, $2, $3, 'new-onboarding', 'New onboarding flow', 'Starter boolean flag to verify your Toggle SDK connection.', 'boolean', $4::jsonb, true, $5::jsonb, true, $6, $7, $7)`,
      [flagId, orgId, projectId, jsonb(variations), jsonb(['starter']), actorUserId, now],
    );

    for (const [envId, enabled] of [
      [devEnvId, true],
      [prodEnvId, false],
    ] as const) {
      await q.exec(
        `INSERT INTO toggle.flag_configs (flag_id, environment_id, org_id, enabled, off_variation, default_serve, targets, rules, prerequisites, salt, version, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, 'off', $5::jsonb, '{}'::jsonb, '[]'::jsonb, '[]'::jsonb, $6, 1, $7, $8)`,
        [flagId, envId, orgId, enabled, jsonb({ kind: 'variation', variation: 'on' }), randomToken(8), actorUserId, now],
      );
    }
  });

  // Compile initial snapshots for both starter environments outside or after creation
  const envs = await maybeOne<{ id: string }>(
    `SELECT id FROM toggle.environments WHERE project_id = $1 AND key = 'development'`,
    [projectId],
  );
  if (envs) {
    await compileAndPublishEnvironment(devEnvId);
    await compileAndPublishEnvironment(prodEnvId);
    await trackEvent('workspace.provisioned', actorUserId, {
      org_id: orgId,
      project_id: projectId,
    });
  }
}
