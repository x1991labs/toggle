import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { POST as approveOrDeny, GET as lookupDevice } from '../src/app/api/cli/authorize/route.ts';
import { POST as startDevice } from '../src/app/api/cli/device/route.ts';
import { POST as pollToken } from '../src/app/api/cli/token/route.ts';
import { GET as getAudit } from '../src/app/api/orgs/[org]/audit/route.ts';
import { GET as getFlags, POST as createFlag } from '../src/app/api/orgs/[org]/projects/[project]/flags/route.ts';
import { GET as listProjects } from '../src/app/api/orgs/[org]/projects/route.ts';
import { DELETE as revokeToken } from '../src/app/api/orgs/[org]/tokens/[tokenId]/route.ts';
import { GET as listTokens, POST as createToken } from '../src/app/api/orgs/[org]/tokens/route.ts';
import { GET as whoami } from '../src/app/api/v1/whoami/route.ts';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { buildOpenApiSpec } from '../src/lib/agent-docs.ts';
import { API_TOKEN_RATE_LIMIT } from '../src/server/api-tokens.ts';
import { closeDb, exec, maybeOne } from '../src/server/db.ts';
import { authedRequest, cookieForIdentity, ctx, resetDatabase } from './helpers.ts';

type Identity = 'admin' | 'member' | 'viewer' | 'outsider';

const ORG = 'acme';
const flagsUrl = `http://localhost/api/orgs/${ORG}/projects/default/flags`;
const flagsCtx = (org = ORG) => ctx({ org, project: 'default' });

/** Signs the identity in once so its user, org and membership exist, like a first dashboard visit. */
async function signIn(key: Identity): Promise<string> {
  const cookie = cookieForIdentity(key);
  const org = key === 'outsider' ? 'globex' : ORG;
  const res = await listProjects(authedRequest(`http://localhost/api/orgs/${org}/projects`, cookie), ctx({ org }));
  expect(res.status).toBe(200);
  if (key === 'viewer') {
    await exec(
      `INSERT INTO toggle.member_roles (org_id, user_id, role, updated_at) VALUES ('org_dev_acme', 'user_dev_viewer', 'viewer', $1)
       ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [Date.now()],
    );
  }
  return cookie;
}

async function mintToken(
  cookie: string,
  body: Record<string, unknown>,
  org = ORG,
): Promise<{ status: number; secret: string; id: string; json: Record<string, unknown> }> {
  const res = await createToken(
    authedRequest(`http://localhost/api/orgs/${org}/tokens`, cookie, { method: 'POST', body: JSON.stringify(body) }),
    ctx({ org }),
  );
  const json = (await res.json()) as { secret?: string; token?: { id: string } };
  return { status: res.status, secret: json.secret ?? '', id: json.token?.id ?? '', json: json as Record<string, unknown> };
}

/** A request the way a script sends it: bearer token, no cookie, no Origin. */
function tokenRequest(url: string, token: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${token}`);
  if (init.body) headers.set('content-type', 'application/json');
  return new Request(url, { ...init, headers });
}

function newFlag(key: string): RequestInit {
  return { method: 'POST', body: JSON.stringify({ key, name: key, valueType: 'boolean' }) };
}

async function errorCode(res: Response): Promise<string> {
  return ((await res.json()) as { error: { code: string } }).error.code;
}

describe('management API tokens', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterAll(async () => {
    await closeDb();
  });

  it('reads and writes with a personal token and no Origin header', async () => {
    const admin = await signIn('admin');
    const { status, secret, json } = await mintToken(admin, { kind: 'personal', name: 'laptop' });
    expect(status).toBe(201);
    expect(secret).toMatch(/^tgl_pat_[0-9a-f]{48}$/);
    expect(JSON.stringify(json)).not.toContain('token_hash');

    const read = await getFlags(tokenRequest(flagsUrl, secret), flagsCtx());
    expect(read.status).toBe(200);

    const write = await createFlag(tokenRequest(flagsUrl, secret, newFlag('from-token')), flagsCtx());
    expect(write.status).toBe(201);

    // The secret is never stored, only its hash.
    const stored = await maybeOne<{ n: number }>(
      'SELECT count(*)::int AS n FROM toggle.api_tokens WHERE token_hash = $1 OR token_prefix = $1',
      [secret],
    );
    expect(stored?.n).toBe(0);

    // last_used_at is recorded.
    const used = await maybeOne<{ last_used_at: number | null }>('SELECT last_used_at FROM toggle.api_tokens LIMIT 1');
    expect(used?.last_used_at).toBeGreaterThan(0);

    // Creation is audited.
    const audit = await getAudit(authedRequest(`http://localhost/api/orgs/${ORG}/audit`, admin), ctx({ org: ORG }));
    const events = ((await audit.json()) as { events: Array<{ action: string }> }).events;
    expect(events.some((e) => e.action === 'api_token.created')).toBe(true);
  });

  it('still rejects cookie writes without an Origin header', async () => {
    const admin = await signIn('admin');
    const res = await createFlag(
      new Request(flagsUrl, {
        ...newFlag('csrf-test'),
        headers: { cookie: admin, 'content-type': 'application/json' },
      }),
      flagsCtx(),
    );
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe('csrf_failed');
  });

  it('judges a token request by the token alone, ignoring cookies', async () => {
    const admin = await signIn('admin');
    const res = await getFlags(
      new Request(flagsUrl, { headers: { cookie: admin, authorization: 'Bearer tgl_pat_not-a-real-token' } }),
      flagsCtx(),
    );
    expect(res.status).toBe(401);
  });

  it('refuses revoked and expired tokens with 401', async () => {
    const admin = await signIn('admin');
    const revoked = await mintToken(admin, { kind: 'personal', name: 'to revoke' });
    const del = await revokeToken(
      authedRequest(`http://localhost/api/orgs/${ORG}/tokens/${revoked.id}`, admin, { method: 'DELETE' }),
      ctx({ org: ORG, tokenId: revoked.id }),
    );
    expect(del.status).toBe(200);
    const afterRevoke = await getFlags(tokenRequest(flagsUrl, revoked.secret), flagsCtx());
    expect(afterRevoke.status).toBe(401);
    expect(await errorCode(afterRevoke)).toBe('unauthorized');

    const expiring = await mintToken(admin, { kind: 'personal', name: 'short', expiresInDays: 1 });
    expect((await getFlags(tokenRequest(flagsUrl, expiring.secret), flagsCtx())).status).toBe(200);
    await exec('UPDATE toggle.api_tokens SET expires_at = $2 WHERE id = $1', [expiring.id, Date.now() - 1]);
    expect((await getFlags(tokenRequest(flagsUrl, expiring.secret), flagsCtx())).status).toBe(401);

    // Revoked and expired tokens drop out of the list.
    const list = await listTokens(authedRequest(`http://localhost/api/orgs/${ORG}/tokens`, admin), ctx({ org: ORG }));
    const tokens = ((await list.json()) as { tokens: Array<{ id: string }> }).tokens.map((t) => t.id);
    expect(tokens).not.toContain(revoked.id);
    expect(tokens).not.toContain(expiring.id);
  });

  it('keeps a token inside its own org', async () => {
    const admin = await signIn('admin');
    await signIn('outsider');
    const { secret } = await mintToken(admin, { kind: 'service', name: 'ci', role: 'admin' });
    const other = await getFlags(
      tokenRequest('http://localhost/api/orgs/globex/projects/default/flags', secret),
      flagsCtx('globex'),
    );
    expect(other.status).toBe(404);
    expect((await getFlags(tokenRequest(flagsUrl, secret), flagsCtx())).status).toBe(200);
  });

  it('gives a personal token the owner\'s current role, and nothing once they leave', async () => {
    await signIn('admin');
    const member = await signIn('member');
    const { secret } = await mintToken(member, { kind: 'personal', name: 'member laptop' });
    expect((await createFlag(tokenRequest(flagsUrl, secret, newFlag('as-member')), flagsCtx())).status).toBe(201);

    await exec(
      `INSERT INTO toggle.member_roles (org_id, user_id, role, updated_at) VALUES ('org_dev_acme', 'user_dev_member', 'viewer', $1)`,
      [Date.now()],
    );
    const demoted = await createFlag(tokenRequest(flagsUrl, secret, newFlag('as-viewer')), flagsCtx());
    expect(demoted.status).toBe(403);
    expect((await getFlags(tokenRequest(flagsUrl, secret), flagsCtx())).status).toBe(200);

    await exec(`DELETE FROM x1991.memberships WHERE org_id = 'org_dev_acme' AND user_id = 'user_dev_member'`);
    expect((await getFlags(tokenRequest(flagsUrl, secret), flagsCtx())).status).toBe(401);
  });

  it('enforces the role of a service token and who may create one', async () => {
    const admin = await signIn('admin');
    const member = await signIn('member');
    const viewer = await signIn('viewer');

    expect((await mintToken(member, { kind: 'service', name: 'nope', role: 'viewer' })).status).toBe(403);
    expect((await mintToken(viewer, { kind: 'service', name: 'nope', role: 'viewer' })).status).toBe(403);
    // Viewers may create personal tokens, which act as viewers.
    const viewerToken = await mintToken(viewer, { kind: 'personal', name: 'viewer script' });
    expect(viewerToken.status).toBe(201);
    expect((await createFlag(tokenRequest(flagsUrl, viewerToken.secret, newFlag('v')), flagsCtx())).status).toBe(403);
    // Personal tokens cannot ask for a role.
    expect((await mintToken(viewer, { kind: 'personal', name: 'sneaky', role: 'admin' })).status).toBe(400);

    const readOnly = await mintToken(admin, { kind: 'service', name: 'dashboards', role: 'viewer' });
    expect(readOnly.status).toBe(201);
    expect(readOnly.secret).toMatch(/^tgl_svc_/);
    expect((await getFlags(tokenRequest(flagsUrl, readOnly.secret), flagsCtx())).status).toBe(200);
    expect((await createFlag(tokenRequest(flagsUrl, readOnly.secret, newFlag('ro')), flagsCtx())).status).toBe(403);

    const writer = await mintToken(admin, { kind: 'service', name: 'deploys', role: 'member' });
    expect((await createFlag(tokenRequest(flagsUrl, writer.secret, newFlag('svc')), flagsCtx())).status).toBe(201);
    // A member-role service token cannot create admin-only things such as service tokens.
    const escalate = await createToken(
      tokenRequest(`http://localhost/api/orgs/${ORG}/tokens`, writer.secret, {
        method: 'POST',
        body: JSON.stringify({ kind: 'service', name: 'escalate', role: 'admin' }),
      }),
      ctx({ org: ORG }),
    );
    expect(escalate.status).toBe(403);

    // Non-admins only see their own tokens; admins see all.
    const viewerList = await listTokens(authedRequest(`http://localhost/api/orgs/${ORG}/tokens`, viewer), ctx({ org: ORG }));
    const viewerTokens = ((await viewerList.json()) as { tokens: Array<{ id: string }> }).tokens;
    expect(viewerTokens.map((t) => t.id)).toEqual([viewerToken.id]);
    const adminList = await listTokens(authedRequest(`http://localhost/api/orgs/${ORG}/tokens`, admin), ctx({ org: ORG }));
    expect(((await adminList.json()) as { tokens: unknown[] }).tokens).toHaveLength(3);

    // A viewer cannot revoke someone else's token.
    const denied = await revokeToken(
      authedRequest(`http://localhost/api/orgs/${ORG}/tokens/${writer.id}`, viewer, { method: 'DELETE' }),
      ctx({ org: ORG, tokenId: writer.id }),
    );
    expect(denied.status).toBe(404);
  });

  it('answers whoami for personal, service and session callers', async () => {
    const admin = await signIn('admin');
    const personal = await mintToken(admin, { kind: 'personal', name: 'laptop' });
    const service = await mintToken(admin, { kind: 'service', name: 'ci', role: 'member' });

    const me = await whoami(tokenRequest('http://localhost/api/v1/whoami', personal.secret), ctx({}));
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({
      kind: 'personal',
      org: { slug: 'acme' },
      role: 'admin',
      user: { email: 'ada.admin@acme.example' },
      tokenName: 'laptop',
    });

    const svc = (await (await whoami(tokenRequest('http://localhost/api/v1/whoami', service.secret), ctx({}))).json()) as Record<string, unknown>;
    expect(svc).toMatchObject({ kind: 'service', role: 'member', tokenName: 'ci', org: { slug: 'acme' } });
    expect(svc.user).toBeUndefined();

    const session = await whoami(authedRequest('http://localhost/api/v1/whoami', admin), ctx({}));
    expect(await session.json()).toMatchObject({ kind: 'session', role: 'admin', tokenName: null });

    expect((await whoami(new Request('http://localhost/api/v1/whoami'), ctx({}))).status).toBe(401);
  });

  it('rate limits a token with 429 and Retry-After', async () => {
    const admin = await signIn('admin');
    const { secret } = await mintToken(admin, { kind: 'personal', name: 'busy' });
    let last: Response | null = null;
    for (let i = 0; i <= API_TOKEN_RATE_LIMIT; i++) {
      last = await whoami(tokenRequest('http://localhost/api/v1/whoami', secret), ctx({}));
      if (last.status !== 200) break;
    }
    expect(last!.status).toBe(429);
    expect(Number(last!.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await errorCode(last!)).toBe('rate_limited');
  });
});

describe('CLI device login', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  async function start(clientName = 'ada-macbook'): Promise<{ deviceCode: string; userCode: string; verificationUrl: string; expiresIn: number; interval: number }> {
    const res = await startDevice(
      new Request('http://localhost/api/cli/device', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ clientName }),
      }),
      ctx({}),
    );
    expect(res.status).toBe(200);
    return res.json();
  }

  const poll = (deviceCode: string) =>
    pollToken(
      new Request('http://localhost/api/cli/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ deviceCode }),
      }),
      ctx({}),
    );

  const decide = (cookie: string, code: string, decision: 'approve' | 'deny') =>
    approveOrDeny(
      authedRequest('http://localhost/api/cli/authorize', cookie, {
        method: 'POST',
        body: JSON.stringify({ code, decision }),
      }),
      ctx({}),
    );

  it('runs the full flow: pending, approve, token once, then spent', async () => {
    const admin = await signIn('admin');
    const started = await start();
    expect(started.userCode).toMatch(/^[A-Z]{4}-[A-Z]{4}$/);
    expect(started.verificationUrl).toBe(`http://localhost/cli/authorize?code=${started.userCode}`);
    expect(started.expiresIn).toBe(600);
    expect(started.interval).toBe(2);

    const pending = await poll(started.deviceCode);
    expect(pending.status).toBe(428);
    expect(await errorCode(pending)).toBe('authorization_pending');

    // The approval page sees the request; lower-case codes without the dash work too.
    const look = await lookupDevice(
      authedRequest(`http://localhost/api/cli/authorize?code=${started.userCode.replace('-', '').toLowerCase()}`, admin),
      ctx({}),
    );
    expect(look.status).toBe(200);
    expect(await look.json()).toMatchObject({
      request: { clientName: 'ada-macbook', status: 'pending', userCode: started.userCode },
      org: { slug: 'acme' },
    });

    expect((await decide(admin, started.userCode, 'approve')).status).toBe(200);
    // Answering twice is refused.
    expect((await decide(admin, started.userCode, 'deny')).status).toBe(409);

    const done = await poll(started.deviceCode);
    expect(done.status).toBe(200);
    const body = (await done.json()) as { token: string; org: { slug: string; name: string }; role: string };
    expect(body.token).toMatch(/^tgl_pat_/);
    expect(body.org.slug).toBe('acme');
    expect(body.role).toBe('admin');

    const me = await whoami(tokenRequest('http://localhost/api/v1/whoami', body.token), ctx({}));
    expect(await me.json()).toMatchObject({ kind: 'personal', tokenName: 'CLI on ada-macbook' });

    const again = await poll(started.deviceCode);
    expect(again.status).toBe(410);
    expect(await errorCode(again)).toBe('expired_token');

    // Codes are stored hashed.
    const raw = await maybeOne<{ n: number }>(
      'SELECT count(*)::int AS n FROM toggle.cli_device_codes WHERE device_code_hash = $1 OR user_code_hash = $2',
      [started.deviceCode, started.userCode],
    );
    expect(raw?.n).toBe(0);
  });

  it('reports a denied sign-in as access_denied', async () => {
    const admin = await signIn('admin');
    const started = await start();
    expect((await decide(admin, started.userCode, 'deny')).status).toBe(200);
    const res = await poll(started.deviceCode);
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe('access_denied');
  });

  it('expires codes after ten minutes', async () => {
    const admin = await signIn('admin');
    const started = await start();
    await exec('UPDATE toggle.cli_device_codes SET expires_at = $1', [Date.now() - 1]);
    const res = await poll(started.deviceCode);
    expect(res.status).toBe(410);
    expect(await errorCode(res)).toBe('expired_token');
    const late = await decide(admin, started.userCode, 'approve');
    expect(late.status).toBe(410);
  });

  it('needs a browser session to approve, not a token or nothing', async () => {
    const admin = await signIn('admin');
    const started = await start();
    const { secret } = await mintToken(admin, { kind: 'personal', name: 'laptop' });
    const viaToken = await approveOrDeny(
      tokenRequest('http://localhost/api/cli/authorize', secret, {
        method: 'POST',
        body: JSON.stringify({ code: started.userCode, decision: 'approve' }),
      }),
      ctx({}),
    );
    expect(viaToken.status).toBe(403);
    const unknown = await lookupDevice(authedRequest('http://localhost/api/cli/authorize?code=ZZZZ-ZZZZ', admin), ctx({}));
    expect(unknown.status).toBe(200);
    expect(await unknown.json()).toMatchObject({ request: null, message: expect.stringContaining('No sign-in') });
    const anonymous = await lookupDevice(new Request(`http://localhost/api/cli/authorize?code=${started.userCode}`), ctx({}));
    expect(anonymous.status).toBe(401);
    expect((await poll(started.deviceCode)).status).toBe(428);
  });

  it('gives a viewer a token that acts as a viewer', async () => {
    const viewer = await signIn('viewer');
    const started = await start('ci-box');
    expect((await decide(viewer, started.userCode, 'approve')).status).toBe(200);
    const body = (await (await poll(started.deviceCode)).json()) as { token: string; role: string };
    expect(body.role).toBe('viewer');
    expect((await createFlag(tokenRequest(flagsUrl, body.token, newFlag('nope')), flagsCtx())).status).toBe(403);
  });

  it('rate limits starting device sign-ins', async () => {
    let status = 200;
    for (let i = 0; i < 40 && status === 200; i++) {
      const res = await startDevice(
        new Request('http://localhost/api/cli/device', {
          method: 'POST',
          headers: { 'x-forwarded-for': '203.0.113.9' },
        }),
        ctx({}),
      );
      status = res.status;
      if (status === 429) expect(res.headers.get('retry-after')).toBeTruthy();
    }
    expect(status).toBe(429);
  });
});

describe('OpenAPI spec', () => {
  function routeFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) return routeFiles(full);
      return name === 'route.ts' ? [full] : [];
    });
  }

  it('documents every management route and method', async () => {
    const spec = buildOpenApiSpec() as unknown as { paths: Record<string, Record<string, unknown>> };
    const apiDir = path.join(__dirname, '../src/app/api');
    const missing: string[] = [];
    for (const file of routeFiles(path.join(apiDir, 'orgs'))) {
      const rel = path.relative(apiDir, path.dirname(file)).split(path.sep).join('/');
      const specPath = `/api/${rel.replace(/\[([^\]]+)\]/g, '{$1}')}`;
      const source = (await import('node:fs')).readFileSync(file, 'utf8');
      for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
        if (new RegExp(`export const ${method}\\b`).test(source) && !spec.paths[specPath]?.[method.toLowerCase()]) {
          missing.push(`${method} ${specPath}`);
        }
      }
    }
    expect(missing).toEqual([]);
    expect(spec.paths['/api/v1/whoami']).toBeDefined();
    expect(spec.paths['/api/cli/device']).toBeDefined();
    expect(spec.paths['/api/cli/token']).toBeDefined();
  });
});
