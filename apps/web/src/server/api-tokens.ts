import type { Role } from '../lib/api-types.ts';
import type { AuthContext, OrgAccess } from './access.ts';
import { recordAudit, type AuditInput } from './audit.ts';
import { randomToken, sha256Hex } from './crypto.ts';
import { exec, maybeOne, one, query } from './db.ts';
import { PRODUCT } from './env.ts';
import { badRequest, forbidden, notFound } from './errors.ts';
import { newId } from './ids.ts';
import type { OrgRow } from './platform.ts';

/*
 * Management API tokens.
 *
 * personal (tgl_pat_): belongs to one user in one org and acts with that
 *   user's role there at the moment of each request, so it can never do more
 *   than the user could in the dashboard, and stops working once the
 *   membership is gone.
 * service (tgl_svc_): belongs to the org, created by an admin with a fixed
 *   role and a name, for CI and other machines.
 *
 * Only a SHA-256 hash of the secret is stored, exactly like SDK keys.
 */

export type ApiTokenKind = 'personal' | 'service';

export const API_TOKEN_PREFIXES: Record<ApiTokenKind, string> = {
  personal: 'tgl_pat_',
  service: 'tgl_svc_',
};

/** Requests a token may make per minute before getting 429. */
export const API_TOKEN_RATE_LIMIT = 600;

/** last_used_at is written at most this often per token. */
const LAST_USED_RESOLUTION_MS = 60_000;

const PREFIX_LENGTH = 16;
const AUDIT_RESOURCE = 'api_token' as AuditInput['resourceType'];

export function isApiTokenSecret(value: string | null | undefined): value is string {
  return typeof value === 'string' && (value.startsWith('tgl_pat_') || value.startsWith('tgl_svc_'));
}

export interface ApiTokenRow {
  id: string;
  kind: ApiTokenKind;
  name: string;
  role: Role | null;
  token_prefix: string;
  user_id: string | null;
  user_email: string | null;
  user_name: string | null;
  created_by: string;
  created_at: number;
  last_used_at: number | null;
  expires_at: number | null;
}

const LIST_COLUMNS = `t.id, t.kind, t.name, t.role, t.token_prefix, t.user_id,
       u.email AS user_email, u.name AS user_name,
       t.created_by, t.created_at, t.last_used_at, t.expires_at`;

/**
 * Tokens the caller can see: admins see every live token in the org, everyone
 * else sees their own personal tokens.
 */
export async function listApiTokens(auth: AuthContext, access: OrgAccess): Promise<ApiTokenRow[]> {
  const now = Date.now();
  const all = access.role === 'admin';
  return query<ApiTokenRow>(
    `SELECT ${LIST_COLUMNS}
       FROM toggle.api_tokens t
       LEFT JOIN x1991.users u ON u.id = t.user_id
      WHERE t.org_id = $1
        AND t.revoked_at IS NULL
        AND (t.expires_at IS NULL OR t.expires_at > $2)
        AND ($3::boolean OR (t.kind = 'personal' AND t.user_id = $4))
      ORDER BY t.created_at DESC`,
    [access.org.id, now, all, auth.user.id],
  );
}

export interface CreateApiTokenInput {
  kind: ApiTokenKind;
  name: string;
  role?: Role;
  expiresInDays?: number | null;
}

export async function createApiToken(
  auth: AuthContext,
  access: OrgAccess,
  input: CreateApiTokenInput,
  options: { via?: string } = {},
): Promise<{ token: ApiTokenRow; secret: string }> {
  const name = input.name.trim();
  if (!name) throw badRequest('Give the token a name so you can recognise it later');

  let userId: string | null = null;
  let role: Role | null = null;
  if (input.kind === 'personal') {
    // A token acting for a service-token caller would have no person behind it.
    if (auth.token?.kind === 'service') throw forbidden('Service tokens cannot create personal tokens');
    userId = auth.user.id;
    if (input.role) throw badRequest('Personal tokens always act with your own role; leave role out');
  } else {
    if (access.role !== 'admin') throw forbidden('Only admins can create service tokens');
    if (!input.role) throw badRequest('Choose a role for the service token: viewer, member or admin');
    role = input.role;
  }

  const now = Date.now();
  const expiresAt = input.expiresInDays ? now + input.expiresInDays * 24 * 60 * 60 * 1000 : null;
  const secret = `${API_TOKEN_PREFIXES[input.kind]}${randomToken(24)}`;
  const tokenPrefix = secret.slice(0, PREFIX_LENGTH);
  const id = newId('tok');

  await exec(
    `INSERT INTO toggle.api_tokens
       (id, org_id, kind, user_id, role, name, token_prefix, token_hash, created_by, created_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [id, access.org.id, input.kind, userId, role, name, tokenPrefix, sha256Hex(secret), auth.user.id, now, expiresAt],
  );

  await recordAudit({
    orgId: access.org.id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'api_token.created',
    resourceType: AUDIT_RESOURCE,
    resourceId: id,
    summary:
      input.kind === 'service'
        ? `Created ${role} service token "${name}" (${tokenPrefix}...)`
        : `Created personal API token "${name}" (${tokenPrefix}...)${options.via ? ` ${options.via}` : ''}`,
    after: { kind: input.kind, name, role, expiresAt },
  });

  const token = await one<ApiTokenRow>(
    `SELECT ${LIST_COLUMNS} FROM toggle.api_tokens t LEFT JOIN x1991.users u ON u.id = t.user_id WHERE t.id = $1`,
    [id],
  );
  // The secret is returned once, here, and never stored in plaintext.
  return { token, secret };
}

export async function revokeApiToken(auth: AuthContext, access: OrgAccess, tokenId: string): Promise<void> {
  const existing = await maybeOne<{ id: string; kind: ApiTokenKind; name: string; user_id: string | null; token_prefix: string }>(
    `SELECT id, kind, name, user_id, token_prefix FROM toggle.api_tokens
      WHERE id = $1 AND org_id = $2 AND revoked_at IS NULL`,
    [tokenId, access.org.id],
  );
  const ownsIt = existing?.kind === 'personal' && existing.user_id === auth.user.id;
  // Someone else's token is reported as missing rather than forbidden, so ids are not probeable.
  if (!existing || (!ownsIt && access.role !== 'admin')) throw notFound('API token not found');

  await exec('UPDATE toggle.api_tokens SET revoked_at = $2 WHERE id = $1', [tokenId, Date.now()]);

  await recordAudit({
    orgId: access.org.id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'api_token.revoked',
    resourceType: AUDIT_RESOURCE,
    resourceId: tokenId,
    summary: `Revoked ${existing.kind} API token "${existing.name}" (${existing.token_prefix}...)`,
  });
}

export interface ResolvedApiToken {
  id: string;
  kind: ApiTokenKind;
  name: string;
  org: OrgRow;
  /** Fixed role for service tokens. */
  role: Role | null;
  /** For personal tokens: the user and their membership in the token's org. */
  user: { id: string; email: string; name: string } | null;
  membershipRole: string | null;
  roleOverride: string | null;
}

/**
 * Looks up a live token. Returns null for unknown, revoked or expired tokens,
 * tokens whose org is deleted, and personal tokens whose owner is no longer a
 * member of the org.
 */
export async function resolveApiToken(secret: string): Promise<ResolvedApiToken | null> {
  if (!isApiTokenSecret(secret)) return null;
  const now = Date.now();
  const row = await maybeOne<{
    id: string;
    kind: ApiTokenKind;
    name: string;
    role: Role | null;
    last_used_at: number | null;
    user_id: string | null;
    user_email: string | null;
    user_name: string | null;
    membership_role: string | null;
    role_override: string | null;
    org_id: string;
    org_slug: string;
    org_name: string;
    plan: string;
    subscription_status: string | null;
    seats: number | null;
    cancel_at_period_end: boolean;
    current_period_end: number | null;
  }>(
    `SELECT t.id, t.kind, t.name, t.role, t.last_used_at, t.user_id,
            u.email AS user_email, u.name AS user_name,
            m.role AS membership_role, r.role AS role_override,
            o.id AS org_id, o.slug AS org_slug, o.name AS org_name,
            coalesce(s.plan, 'free') AS plan,
            s.status AS subscription_status,
            s.seats,
            coalesce(s.cancel_at_period_end, false) AS cancel_at_period_end,
            s.current_period_end
       FROM toggle.api_tokens t
       JOIN x1991.organizations o ON o.id = t.org_id AND o.deleted_at IS NULL
       LEFT JOIN x1991.subscriptions s ON s.org_id = o.id AND s.product = $3
       LEFT JOIN x1991.users u ON u.id = t.user_id
       LEFT JOIN x1991.memberships m ON m.org_id = t.org_id AND m.user_id = t.user_id
       LEFT JOIN toggle.member_roles r ON r.org_id = t.org_id AND r.user_id = t.user_id
      WHERE t.token_hash = $1
        AND t.revoked_at IS NULL
        AND (t.expires_at IS NULL OR t.expires_at > $2)`,
    [sha256Hex(secret.trim()), now, PRODUCT],
  );
  if (!row) return null;
  if (row.kind === 'personal' && (!row.user_id || !row.membership_role)) return null;

  if (row.last_used_at === null || now - row.last_used_at >= LAST_USED_RESOLUTION_MS) {
    await exec(
      'UPDATE toggle.api_tokens SET last_used_at = $2 WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < $3)',
      [row.id, now, now - LAST_USED_RESOLUTION_MS],
    ).catch(() => 0);
  }

  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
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
    role: row.role,
    user:
      row.kind === 'personal' && row.user_id
        ? { id: row.user_id, email: row.user_email ?? '', name: row.user_name ?? '' }
        : null,
    membershipRole: row.membership_role,
    roleOverride: row.role_override,
  };
}

/** Rate-limit bucket for a token secret, derived without a database lookup. */
export function apiTokenRateKey(secret: string): string {
  return `api_token:${sha256Hex(secret.trim()).slice(0, 32)}`;
}
