import { createHmac } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { verifySvixSignature } from '../src/server/svix.ts';
import { POST as createSession } from '../src/app/api/dev/session/route.ts';
import { GET as getProjects } from '../src/app/api/orgs/[org]/projects/route.ts';
import { PATCH as patchEnv } from '../src/app/api/orgs/[org]/projects/[project]/environments/[env]/route.ts';
import { GET as getFlags, POST as createFlag } from '../src/app/api/orgs/[org]/projects/[project]/flags/route.ts';
import { PUT as putFlagEnv } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/environments/[env]/route.ts';
import { closeDb, exec, query } from '../src/server/db.ts';
import { resolveGates, signUpRedirect } from '../src/server/gates.ts';
import { buildPostHogProxyHeaders, resolvePostHogUpstream } from '../src/server/posthog-proxy.ts';
import { withBrowserSafeCaching } from '../src/server/build-skew.ts';
import { authedRequest, cookieForIdentity, ctx, resetDatabase } from './helpers.ts';

describe('platform, migrations, tenant isolation, roles & release gates', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterAll(async () => {
    await closeDb();
  });

  it('enables RLS on every x1991 and toggle table', async () => {
    const tables = await query<{ schemaname: string; tablename: string; rowsecurity: boolean }>(
      `SELECT schemaname, tablename, rowsecurity
         FROM pg_tables
        WHERE schemaname IN ('x1991', 'toggle')`,
    );
    expect(tables.length).toBeGreaterThanOrEqual(15);
    expect(tables.every((t) => t.rowsecurity === true)).toBe(true);
  });

  it('auto-provisions starter workspace and enforces cross-tenant 404 isolation', async () => {
    const adminCookie = cookieForIdentity('admin');
    const outsiderCookie = cookieForIdentity('outsider');

    // First call auto-provisions default project + dev/prod envs + starter flag
    const res = await getProjects(authedRequest('http://localhost/api/orgs/acme/projects', adminCookie), ctx({ org: 'acme' }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { projects: Array<{ slug: string; flag_count: number; env_count: number }> };
    expect(body.projects[0]?.slug).toBe('default');
    expect(body.projects[0]?.env_count).toBe(2);
    expect(body.projects[0]?.flag_count).toBe(1);

    // Outsider (Globex) requesting Acme returns 404, not 403
    const crossTenant = await getFlags(
      authedRequest('http://localhost/api/orgs/acme/projects/default/flags', outsiderCookie),
      ctx({ org: 'acme', project: 'default' }),
    );
    expect(crossTenant.status).toBe(404);
  });

  it('enforces viewer read-only and protected environment admin lock', async () => {
    const adminCookie = cookieForIdentity('admin');
    const memberCookie = cookieForIdentity('member');

    // Seed viewer via /api/dev/session so toggle.member_roles override is persisted
    const viewerSessionRes = await createSession(
      new Request('http://localhost/api/dev/session', {
        method: 'POST',
        headers: { origin: 'http://localhost', 'content-type': 'application/json' },
        body: JSON.stringify({ key: 'viewer' }),
      }),
      ctx({}),
    );
    expect(viewerSessionRes.status).toBe(200);
    const viewerCookie = viewerSessionRes.headers.get('set-cookie')!.split(';')[0]!;

    // Viewer cannot create flags -> 403
    const viewerCreate = await createFlag(
      authedRequest('http://localhost/api/orgs/acme/projects/default/flags', viewerCookie, {
        method: 'POST',
        body: JSON.stringify({ key: 'forbidden-flag', name: 'Forbidden', valueType: 'boolean' }),
      }),
      ctx({ org: 'acme', project: 'default' }),
    );
    expect(viewerCreate.status).toBe(403);

    // Upgrade acme to Pro so protected environments capability is active, then lock production
    await exec(`UPDATE x1991.subscriptions SET plan = 'pro' WHERE org_id = 'org_dev_acme' AND product = 'toggle'`);
    const lockRes = await patchEnv(
      authedRequest('http://localhost/api/orgs/acme/projects/default/environments/production', adminCookie, {
        method: 'PATCH',
        body: JSON.stringify({ isProtected: true }),
      }),
      ctx({ org: 'acme', project: 'default', env: 'production' }),
    );
    expect(lockRes.status).toBe(200);

    // Member cannot toggle flag in protected production -> 403
    const memberToggle = await putFlagEnv(
      authedRequest(
        'http://localhost/api/orgs/acme/projects/default/flags/new-onboarding/environments/production',
        memberCookie,
        { method: 'PUT', body: JSON.stringify({ enabled: true }) },
      ),
      ctx({ org: 'acme', project: 'default', flag: 'new-onboarding', env: 'production' }),
    );
    expect(memberToggle.status).toBe(403);

    // Admin can toggle flag in protected production -> 200
    const adminToggle = await putFlagEnv(
      authedRequest(
        'http://localhost/api/orgs/acme/projects/default/flags/new-onboarding/environments/production',
        adminCookie,
        { method: 'PUT', body: JSON.stringify({ enabled: true }) },
      ),
      ctx({ org: 'acme', project: 'default', flag: 'new-onboarding', env: 'production' }),
    );
    expect(adminToggle.status).toBe(200);
  });

  it('closes all gates in strict production unless explicitly set to 1', () => {
    expect(resolveGates({ NODE_ENV: 'production' })).toEqual({
      publicRegistration: false,
      sdkDelivery: false,
      liveBilling: false,
    });
    expect(resolveGates({ NODE_ENV: 'production', TOGGLE_PUBLIC_REGISTRATION: 'true' })).toEqual({
      publicRegistration: false,
      sdkDelivery: false,
      liveBilling: false,
    });
    expect(
      resolveGates({
        NODE_ENV: 'production',
        TOGGLE_PUBLIC_REGISTRATION: '1',
        TOGGLE_SDK_DELIVERY: '1',
      }),
    ).toEqual({
      publicRegistration: true,
      sdkDelivery: true,
      liveBilling: false,
    });
    expect(signUpRedirect('/sign-up', { NODE_ENV: 'production' })).toBe('/sign-in');
  });

  it('verifies Clerk Svix webhook signatures and rejects forged payloads', () => {
    const rawSecret = Buffer.from('toggle_svix_test_secret_key_32bytes').toString('base64');
    const secret = `whsec_${rawSecret}`;
    const id = 'msg_test_123';
    const nowSec = Math.floor(Date.now() / 1000);
    const ts = String(nowSec);
    const body = Buffer.from(JSON.stringify({ type: 'organization.updated', data: { id: 'org_1', name: 'Acme' } }));
    const validSig = createHmac('sha256', Buffer.from(rawSecret, 'base64'))
      .update(`${id}.${ts}.${body.toString('utf8')}`)
      .digest('base64');

    expect(() =>
      verifySvixSignature(body, { id, timestamp: ts, signature: `v1,${validSig}` }, secret, nowSec * 1000),
    ).not.toThrow();

    expect(() =>
      verifySvixSignature(body, { id, timestamp: ts, signature: 'v1,invalidBase64Sig==' }, secret, nowSec * 1000),
    ).toThrow(/Invalid webhook signature/);

    expect(() =>
      verifySvixSignature(body, { id: null, timestamp: ts, signature: `v1,${validSig}` }, secret, nowSec * 1000),
    ).toThrow(/Missing svix verification headers/);
  });

  it('routes PostHog assets/config to assets host and strips Cloudflare loop headers', () => {
    expect(resolvePostHogUpstream('/ingest/static/1.457.11/surveys.js', '?v=1', 'https://us.i.posthog.com')).toBe(
      'https://us-assets.i.posthog.com/static/1.457.11/surveys.js?v=1',
    );
    expect(resolvePostHogUpstream('/ingest/array/phc_abc/config', '', 'https://us.i.posthog.com')).toBe(
      'https://us-assets.i.posthog.com/array/phc_abc/config',
    );
    expect(resolvePostHogUpstream('/ingest/e/', '?ip=1', 'https://us.i.posthog.com')).toBe(
      'https://us.i.posthog.com/e/?ip=1',
    );
    expect(resolvePostHogUpstream('/ingest/static/array.js', '', 'https://eu.i.posthog.com')).toBe(
      'https://eu-assets.i.posthog.com/static/array.js',
    );

    const incoming = new Headers({
      'content-type': 'application/json',
      'user-agent': 'Mozilla/5.0',
      'cf-ray': 'abc123',
      'cdn-loop': 'cloudflare',
      'cf-connecting-ip': '203.0.113.5',
      cookie: '__session=secret',
      host: 'toggle.x1991labs.com',
      origin: 'https://toggle.x1991labs.com',
      referer: 'https://toggle.x1991labs.com/',
    });
    const sanitized = buildPostHogProxyHeaders(incoming);
    expect(sanitized.get('content-type')).toBe('application/json');
    expect(sanitized.get('user-agent')).toBe('Mozilla/5.0');
    expect(sanitized.get('x-forwarded-for')).toBe('203.0.113.5');
    expect(sanitized.get('x-forwarded-proto')).toBe('https');
    expect(sanitized.has('cf-ray')).toBe(false);
    expect(sanitized.has('cdn-loop')).toBe(false);
    expect(sanitized.has('cookie')).toBe(false);
    expect(sanitized.has('host')).toBe(false);
  });
});

describe('pages survive a deploy', () => {
  const prerendered = (type: string) =>
    new Response('<html></html>', {
      status: 200,
      headers: { 'content-type': type, 'cache-control': 's-maxage=31536000, stale-while-revalidate=2592000' },
    });

  it('tells browsers to revalidate prerendered pages and RSC payloads', () => {
    for (const type of ['text/html; charset=utf-8', 'text/x-component']) {
      const res = withBrowserSafeCaching('/pricing', prerendered(type));
      expect(res.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
      expect(res.status).toBe(200);
    }
  });

  it('leaves hashed build files, JSON and uncached pages alone', () => {
    const asset = withBrowserSafeCaching('/_next/static/chunks/a.js', prerendered('text/html'));
    expect(asset.headers.get('cache-control')).toContain('s-maxage');
    const json = withBrowserSafeCaching('/api/x', prerendered('application/json'));
    expect(json.headers.get('cache-control')).toContain('s-maxage');
    const dynamic = new Response('', { headers: { 'content-type': 'text/html', 'cache-control': 'private, no-store' } });
    expect(withBrowserSafeCaching('/app', dynamic)).toBe(dynamic);
  });
});

describe('session sync', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  const session = (role: string) => ({
    userId: 'user_sync_test',
    org: { id: 'org_sync_test', slug: 'sync-test', role },
    loadUser: async () => ({ email: 'sync@example.test', name: 'Sync Test' }),
    loadOrg: async () => ({ name: 'Sync Test Org', slug: 'sync-test' }),
  });

  it('answers repeat requests from one read without rewriting the membership', async () => {
    const { syncSession } = await import('../src/server/platform.ts');
    const first = await syncSession(session('org:admin'), { mode: 'local' });
    const [before] = await query<{ updated_at: number }>(
      "SELECT updated_at FROM x1991.memberships WHERE org_id = 'org_sync_test' AND user_id = 'user_sync_test'",
    );
    await new Promise((r) => setTimeout(r, 5));
    const second = await syncSession(session('org:admin'), { mode: 'local' });
    const [after] = await query<{ updated_at: number }>(
      "SELECT updated_at FROM x1991.memberships WHERE org_id = 'org_sync_test' AND user_id = 'user_sync_test'",
    );
    expect(second).toEqual(first);
    expect(after?.updated_at).toEqual(before?.updated_at);
  });

  it('still records a role change from the identity provider', async () => {
    const { syncSession } = await import('../src/server/platform.ts');
    await syncSession(session('org:admin'), { mode: 'local' });
    const changed = await syncSession(session('org:member'), { mode: 'local' });
    expect(changed.providerRole).toBe('org:member');
    const [row] = await query<{ role: string }>(
      "SELECT role FROM x1991.memberships WHERE org_id = 'org_sync_test' AND user_id = 'user_sync_test'",
    );
    expect(row?.role).toBe('org:member');
  });
});
