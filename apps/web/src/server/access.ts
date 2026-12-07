import type { AuthMode, Role } from '../lib/api-types.ts';
import { getIdentityProvider, type IdentitySession } from './adapters/identity/index.ts';
import { checkRateLimit } from './adapters/ratelimit/index.ts';
import {
  API_TOKEN_RATE_LIMIT,
  apiTokenRateKey,
  resolveApiToken,
  type ApiTokenKind,
} from './api-tokens.ts';
import { maybeOne } from './db.ts';
import { defaultRoleFor } from './entitlements.ts';
import { config } from './env.ts';
import { forbidden, notFound, organizationRequired, rateLimited, unauthorized } from './errors.ts';
import { apiTokenFromRequest } from './http.ts';
import { syncSession, type OrgRow, type UserDto } from './platform.ts';

export type { OrgRow } from './platform.ts';

export const ROLE_RANK: Record<Role, number> = { viewer: 0, member: 1, admin: 2 };
const ROLES = Object.keys(ROLE_RANK);

export interface AuthContext {
  mode: AuthMode;
  user: UserDto;
  org: OrgRow | null;
  providerRole: string | null;
  role: Role | null;
  /** Set when the request was authenticated with a management API token instead of a session. */
  token?: { id: string; kind: ApiTokenKind; name: string };
}

export function effectiveRole(providerRole: string | null, override: string | null): Role {
  if (override && ROLES.includes(override)) return override as Role;
  return defaultRoleFor(providerRole);
}

export async function authFromSession(session: IdentitySession, mode: AuthMode = config.authMode): Promise<AuthContext> {
  const state = await syncSession(session, { mode });
  return {
    mode,
    user: state.user,
    org: state.org,
    providerRole: state.providerRole,
    role: state.org ? effectiveRole(state.providerRole, state.roleOverride) : null,
  };
}

/**
 * Builds the same context a session gets, from a management API token. The
 * context is pinned to the token's org, so every other org answers 404.
 * Personal tokens take the owner's current role in that org on every request.
 */
export async function authFromApiToken(secret: string): Promise<AuthContext | null> {
  const rl = await checkRateLimit('sdk', apiTokenRateKey(secret), API_TOKEN_RATE_LIMIT, 60_000);
  if (!rl.allowed) throw rateLimited(rl.retryAfterSeconds);

  const token = await resolveApiToken(secret);
  if (!token) return null;
  const info = { id: token.id, kind: token.kind, name: token.name };
  if (token.kind === 'personal' && token.user) {
    return {
      mode: config.authMode,
      user: token.user,
      org: token.org,
      providerRole: token.membershipRole,
      role: effectiveRole(token.membershipRole, token.roleOverride),
      token: info,
    };
  }
  return {
    mode: config.authMode,
    // Service tokens act as themselves: no email, so nothing is ever mailed to them.
    user: { id: token.id, email: '', name: `Service token "${token.name}"` },
    org: token.org,
    providerRole: null,
    role: token.role ?? 'viewer',
    token: info,
  };
}

export async function authenticate(req: Request): Promise<AuthContext | null> {
  // A request carrying an API token is judged by the token alone, never by cookies.
  const secret = apiTokenFromRequest(req);
  if (secret) return authFromApiToken(secret);
  const session = await getIdentityProvider().authenticate(req);
  return session ? authFromSession(session) : null;
}

export async function requireAuth(req: Request): Promise<AuthContext> {
  const auth = await authenticate(req);
  if (!auth) {
    throw apiTokenFromRequest(req)
      ? unauthorized('This API token is invalid, expired or revoked. Create a new one in Settings > API tokens.')
      : unauthorized();
  }
  return auth;
}

/** For routes only a signed-in person may use, such as approving a CLI sign-in. */
export async function requireSession(req: Request): Promise<AuthContext> {
  if (apiTokenFromRequest(req)) throw forbidden('This action needs a signed-in browser session, not an API token');
  return requireAuth(req);
}

export interface ProjectRow {
  id: string;
  org_id: string;
  slug: string;
  name: string;
  description: string;
  archived_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface EnvironmentRow {
  id: string;
  org_id: string;
  project_id: string;
  key: string;
  name: string;
  is_protected: boolean;
  sort_order: number;
  ruleset_version: number;
  created_at: number;
  updated_at: number;
}

export interface FlagRow {
  id: string;
  org_id: string;
  project_id: string;
  key: string;
  name: string;
  description: string;
  value_type: 'boolean' | 'string' | 'number' | 'json';
  variations: Array<{ key: string; value: unknown; name?: string; description?: string }>;
  client_side_available: boolean;
  tags: string[];
  temporary: boolean;
  archived_at: number | null;
  created_by: string;
  created_at: number;
  updated_at: number;
}

export interface OrgAccess {
  org: OrgRow;
  role: Role;
}
export interface ProjectAccess extends OrgAccess {
  project: ProjectRow;
}
export interface EnvironmentAccess extends ProjectAccess {
  environment: EnvironmentRow;
}
export interface FlagAccess extends ProjectAccess {
  flag: FlagRow;
}

export function requireOrg(auth: AuthContext, orgRef: string, minRole: Role = 'viewer'): OrgAccess {
  if (!auth.org || !auth.role) throw organizationRequired();
  if (orgRef !== auth.org.id && orgRef !== auth.org.slug) throw notFound();
  if (ROLE_RANK[auth.role] < ROLE_RANK[minRole]) throw forbidden();
  return { org: auth.org, role: auth.role };
}

export async function requireProject(
  auth: AuthContext,
  orgRef: string,
  projectRef: string,
  minRole: Role = 'viewer',
): Promise<ProjectAccess> {
  const access = requireOrg(auth, orgRef);
  const row = await maybeOne<{ project: ProjectRow }>(
    `SELECT to_jsonb(p) AS project FROM toggle.projects p
      WHERE p.org_id = $1 AND p.archived_at IS NULL AND (p.id = $2 OR p.slug = $2)
      ORDER BY (p.id = $2) DESC LIMIT 1`,
    [access.org.id, projectRef],
  );
  if (!row) throw notFound();
  if (ROLE_RANK[access.role] < ROLE_RANK[minRole]) throw forbidden();
  return { ...access, project: row.project };
}

export async function requireEnvironment(
  auth: AuthContext,
  orgRef: string,
  projectRef: string,
  envRef: string,
  minRole: Role = 'viewer',
): Promise<EnvironmentAccess> {
  const access = await requireProject(auth, orgRef, projectRef);
  const row = await maybeOne<{ environment: EnvironmentRow }>(
    `SELECT to_jsonb(e) - 'signing_private_key_enc' AS environment FROM toggle.environments e
      WHERE e.org_id = $1 AND e.project_id = $2 AND (e.id = $3 OR e.key = $3)
      ORDER BY (e.id = $3) DESC LIMIT 1`,
    [access.org.id, access.project.id, envRef],
  );
  if (!row) throw notFound();
  if (ROLE_RANK[access.role] < ROLE_RANK[minRole]) throw forbidden();
  return { ...access, environment: row.environment };
}

export async function requireFlag(
  auth: AuthContext,
  orgRef: string,
  projectRef: string,
  flagRef: string,
  minRole: Role = 'viewer',
  options: { archived?: boolean } = {},
): Promise<FlagAccess> {
  const access = await requireProject(auth, orgRef, projectRef);
  // Archived flags are gone from every route except restore, which asks for them explicitly.
  const row = await maybeOne<{ flag: FlagRow }>(
    `SELECT to_jsonb(f) AS flag FROM toggle.flags f
      WHERE f.org_id = $1 AND f.project_id = $2 AND (f.id = $3 OR f.key = $3)
        AND f.archived_at IS ${options.archived ? 'NOT NULL' : 'NULL'}
      ORDER BY (f.id = $3) DESC LIMIT 1`,
    [access.org.id, access.project.id, flagRef],
  );
  if (!row) throw notFound();
  if (ROLE_RANK[access.role] < ROLE_RANK[minRole]) throw forbidden();
  return { ...access, flag: row.flag };
}
