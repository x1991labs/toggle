import type { AuthContext, EnvironmentAccess } from './access.ts';
import { recordAudit } from './audit.ts';
import { randomToken, sha256Hex } from './crypto.ts';
import { exec, maybeOne, one, query } from './db.ts';
import { notFound } from './errors.ts';
import { newId } from './ids.ts';

export interface ResolvedSdkKey {
  id: string;
  orgId: string;
  environmentId: string;
  projectId: string;
  kind: 'server' | 'client';
  plan: string;
}

export async function listSdkKeys(environmentId: string, orgId: string) {
  return query<{
    id: string;
    environment_id: string;
    kind: 'server' | 'client';
    label: string;
    key_prefix: string;
    last_used_at: number | null;
    revoked_at: number | null;
    created_at: number;
  }>(
    `SELECT id, environment_id, kind, label, key_prefix, last_used_at, revoked_at, created_at
       FROM toggle.sdk_keys
      WHERE environment_id = $1 AND org_id = $2
      ORDER BY created_at DESC`,
    [environmentId, orgId],
  );
}

export async function createSdkKey(
  auth: AuthContext,
  access: EnvironmentAccess,
  input: { kind: 'server' | 'client'; label: string },
) {
  const secret = `tgl_${input.kind === 'server' ? 'srv' : 'cli'}_${randomToken(16)}`;
  const keyPrefix = secret.slice(0, 14);
  const keyHash = sha256Hex(secret);
  const id = newId('key');
  const now = Date.now();

  const row = await one(
    `INSERT INTO toggle.sdk_keys (id, org_id, environment_id, kind, label, key_prefix, key_hash, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id, environment_id, kind, label, key_prefix, last_used_at, revoked_at, created_at`,
    [id, access.org.id, access.environment.id, input.kind, input.label.trim(), keyPrefix, keyHash, auth.user.id, now],
  );

  await recordAudit({
    orgId: access.org.id,
    projectId: access.project.id,
    environmentId: access.environment.id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'sdk_key.created',
    resourceType: 'sdk_key',
    resourceId: id,
    summary: `Created ${input.kind} SDK key "${input.label.trim()}" (${keyPrefix}...)`,
  });

  // Full secret is returned once at creation and never stored in plaintext.
  return { key: row, secret };
}

export async function revokeSdkKey(auth: AuthContext, access: EnvironmentAccess, keyId: string) {
  const existing = await maybeOne<{ id: string; label: string; key_prefix: string }>(
    'SELECT id, label, key_prefix FROM toggle.sdk_keys WHERE id = $1 AND environment_id = $2 AND org_id = $3',
    [keyId, access.environment.id, access.org.id],
  );
  if (!existing) throw notFound('SDK key not found');

  const now = Date.now();
  await exec('UPDATE toggle.sdk_keys SET revoked_at = $2 WHERE id = $1', [keyId, now]);

  await recordAudit({
    orgId: access.org.id,
    projectId: access.project.id,
    environmentId: access.environment.id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'sdk_key.revoked',
    resourceType: 'sdk_key',
    resourceId: keyId,
    summary: `Revoked SDK key "${existing.label}" (${existing.key_prefix}...)`,
  });
}

export async function resolveSdkKey(rawSecret: string): Promise<ResolvedSdkKey | null> {
  if (!rawSecret || (!rawSecret.startsWith('tgl_srv_') && !rawSecret.startsWith('tgl_cli_'))) {
    return null;
  }
  const hash = sha256Hex(rawSecret.trim());
  const row = await maybeOne<{
    id: string;
    org_id: string;
    environment_id: string;
    project_id: string;
    kind: 'server' | 'client';
    plan: string;
  }>(
    `SELECT k.id, k.org_id, k.environment_id, e.project_id, k.kind,
            coalesce(s.plan, 'free') AS plan
       FROM toggle.sdk_keys k
       JOIN toggle.environments e ON e.id = k.environment_id
       JOIN x1991.organizations o ON o.id = k.org_id
       LEFT JOIN x1991.subscriptions s ON s.org_id = k.org_id AND s.product = 'toggle'
      WHERE k.key_hash = $1
        AND k.revoked_at IS NULL
        AND o.deleted_at IS NULL`,
    [hash],
  );
  if (!row) return null;

  // Best-effort touch last_used_at without failing delivery if throttled
  void exec('UPDATE toggle.sdk_keys SET last_used_at = $2 WHERE id = $1', [row.id, Date.now()]).catch(() => {});

  return {
    id: row.id,
    orgId: row.org_id,
    environmentId: row.environment_id,
    projectId: row.project_id,
    kind: row.kind,
    plan: row.plan,
  };
}
