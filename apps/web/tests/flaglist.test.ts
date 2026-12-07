import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { POST as createSession } from '../src/app/api/dev/session/route.ts';
import { PATCH as patchEnv } from '../src/app/api/orgs/[org]/projects/[project]/environments/[env]/route.ts';
import { POST as bulk } from '../src/app/api/orgs/[org]/projects/[project]/flags/bulk/route.ts';
import { PUT as putFlagEnv } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/environments/[env]/route.ts';
import { GET as listFlags, POST as createFlagRoute } from '../src/app/api/orgs/[org]/projects/[project]/flags/route.ts';
import { GET as staleFlags } from '../src/app/api/orgs/[org]/projects/[project]/flags/stale/route.ts';
import { closeDb, exec, one, query } from '../src/server/db.ts';
import { authedRequest, cookieForIdentity, ctx, resetDatabase } from './helpers.ts';

const base = 'http://localhost/api/orgs/acme/projects/default';
const projectCtx = ctx({ org: 'acme', project: 'default' });
const admin = () => cookieForIdentity('admin');

interface ListFlag {
  key: string;
  name: string;
  tags: string[];
  value_type: string;
  config: { enabled: boolean; version: number } | null;
}
interface ListBody {
  flags: ListFlag[];
  nextCursor: string | null;
  total: number;
}
interface BulkBody {
  results: Array<{ key: string; status: string; message?: string }>;
  updated: number;
  rulesetVersions: Record<string, number>;
}
interface StaleBody {
  days: number;
  telemetry: boolean;
  flags: Array<{
    key: string;
    reasons: string[];
    serving: { variation: string; value: unknown } | null;
    unchangedDays: number;
    temporary: boolean;
    evaluations: { total: number; byVariation: Record<string, number> } | null;
  }>;
}

/** A real viewer session: the dev session route records the viewer role override. */
async function viewerCookie(): Promise<string> {
  const res = await createSession(
    new Request('http://localhost/api/dev/session', {
      method: 'POST',
      headers: { origin: 'http://localhost', 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'viewer' }),
    }),
    ctx({}),
  );
  expect(res.status).toBe(200);
  return res.headers.get('set-cookie')!.split(';')[0]!;
}

async function usePro() {
  // The starter workspace and its Free subscription are created on the first authenticated request.
  await listFlags(authedRequest(`${base}/flags`, cookieForIdentity('admin')), projectCtx);
  await exec(`UPDATE x1991.subscriptions SET plan = 'pro' WHERE org_id = 'org_dev_acme' AND product = 'toggle'`);
}

async function create(
  key: string,
  extra: { name?: string; description?: string; tags?: string[]; valueType?: string; temporary?: boolean } = {},
) {
  const res = await createFlagRoute(
    authedRequest(`${base}/flags`, admin(), {
      method: 'POST',
      body: JSON.stringify({ key, name: extra.name ?? key, valueType: extra.valueType ?? 'boolean', ...extra }),
    }),
    projectCtx,
  );
  expect(res.status, `create ${key}`).toBe(201);
}

async function list(query = '', cookie = admin()): Promise<{ status: number; body: ListBody }> {
  const res = await listFlags(authedRequest(`${base}/flags${query}`, cookie), projectCtx);
  return { status: res.status, body: (await res.json()) as ListBody };
}

async function runBulk(body: unknown, cookie = admin()): Promise<{ status: number; body: BulkBody }> {
  const res = await bulk(authedRequest(`${base}/flags/bulk`, cookie, { method: 'POST', body: JSON.stringify(body) }), projectCtx);
  return { status: res.status, body: (await res.json()) as BulkBody };
}

async function rulesetVersion(envKey: string): Promise<number> {
  const row = await one<{ v: number }>(
    `SELECT e.ruleset_version AS v FROM toggle.environments e JOIN toggle.projects p ON p.id = e.project_id
      WHERE p.slug = 'default' AND p.org_id = 'org_dev_acme' AND e.key = $1`,
    [envKey],
  );
  return row.v;
}

async function setEnv(flag: string, env: string, body: unknown) {
  const res = await putFlagEnv(
    authedRequest(`${base}/flags/${flag}/environments/${env}`, admin(), { method: 'PUT', body: JSON.stringify(body) }),
    ctx({ org: 'acme', project: 'default', flag, env }),
  );
  expect(res.status, `${flag} in ${env}`).toBe(200);
}

describe('flag list: search, filters and pagination', () => {
  beforeEach(async () => {
    await resetDatabase();
    await usePro();
  });

  afterAll(async () => {
    await closeDb();
  });

  it('searches key, name, description and tags, and filters by tag, type and state', async () => {
    await create('checkout-v2', { name: 'New checkout', tags: ['payments'] });
    await create('dark-mode', { name: 'Dark mode', description: 'Night theme for the dashboard' });
    await create('pricing-copy', { name: 'Pricing copy', valueType: 'string', tags: ['growth', 'payments'] });
    await setEnv('dark-mode', 'development', { enabled: true });

    const byKey = await list('?env=development&q=CHECKOUT');
    expect(byKey.body.flags.map((f) => f.key)).toEqual(['checkout-v2']);
    expect((await list('?env=development&q=night theme')).body.flags.map((f) => f.key)).toEqual(['dark-mode']);
    expect((await list('?q=pricing')).body.flags.map((f) => f.key)).toEqual(['pricing-copy']);
    // Tags match by substring in q, exactly in tag=.
    expect((await list('?q=grow')).body.flags.map((f) => f.key)).toEqual(['pricing-copy']);
    expect((await list('?tag=payments')).body.flags.map((f) => f.key).sort()).toEqual(['checkout-v2', 'pricing-copy']);
    expect((await list('?tag=pay')).body.flags).toEqual([]);
    expect((await list('?type=string')).body.flags.map((f) => f.key)).toEqual(['pricing-copy']);
    // LIKE wildcards in the query are literal.
    expect((await list('?q=%25')).body.flags).toEqual([]);
    expect((await list('?q=_')).body.flags).toEqual([]);

    // The seeded starter flag is on in development; dark-mode was just turned on.
    const on = await list('?env=development&state=on');
    expect(on.body.flags.map((f) => f.key).sort()).toEqual(['dark-mode', 'new-onboarding']);
    expect(on.body.total).toBe(2);
    expect(on.body.flags.every((f) => f.config?.enabled)).toBe(true);
    const off = await list('?env=development&state=off');
    expect(off.body.flags.map((f) => f.key).sort()).toEqual(['checkout-v2', 'pricing-copy']);
    // Filters combine.
    expect((await list('?env=development&state=off&tag=payments&type=boolean')).body.flags.map((f) => f.key)).toEqual([
      'checkout-v2',
    ]);

    const noEnv = await list('?state=on');
    expect(noEnv.status).toBe(400);
    expect((await list('?type=yaml')).status).toBe(400);
  });

  it('pages with a stable cursor and keeps unpaged callers whole', async () => {
    for (let i = 0; i < 12; i++) await create(`flag-${String(i).padStart(2, '0')}`);
    // Two flags share a created_at so the id tiebreak is exercised.
    await exec(`UPDATE toggle.flags SET created_at = 1000 WHERE key IN ('flag-03', 'flag-04')`);

    const all = await list('?env=development');
    expect(all.status).toBe(200);
    expect(all.body.flags).toHaveLength(13);
    expect(all.body.nextCursor).toBeNull();
    expect(all.body.total).toBe(13);
    expect(all.body.flags[0]!.config).not.toBeNull();

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: { status: number; body: ListBody } = await list(
        `?env=development&limit=5${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      expect(page.status).toBe(200);
      expect(page.body.total).toBe(13);
      seen.push(...page.body.flags.map((f) => f.key));
      cursor = page.body.nextCursor;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toEqual(all.body.flags.map((f) => f.key));
    expect(new Set(seen).size).toBe(13);

    // A cursor carries over when filters are added; the default page size is 50.
    const first = await list('?limit=2&q=flag-');
    expect(first.body.flags).toHaveLength(2);
    expect(first.body.total).toBe(12);
    const rest = await list(`?q=flag-&cursor=${encodeURIComponent(first.body.nextCursor!)}`);
    expect(rest.body.flags).toHaveLength(10);
    expect(rest.body.nextCursor).toBeNull();

    expect((await list('?cursor=not-a-cursor')).status).toBe(400);
    expect((await list('?limit=0')).status).toBe(400);
    expect((await list('?limit=201')).status).toBe(400);

    // Archived flags page too.
    await runBulk({ action: 'archive', keys: ['flag-00', 'flag-01', 'flag-02'] });
    const archived1 = await list('?archived=true&limit=2');
    const archived2 = await list(`?archived=true&limit=2&cursor=${encodeURIComponent(archived1.body.nextCursor!)}`);
    expect([...archived1.body.flags, ...archived2.body.flags].map((f) => f.key).sort()).toEqual([
      'flag-00',
      'flag-01',
      'flag-02',
    ]);
    expect(archived2.body.nextCursor).toBeNull();
  });

  it('lets viewers read the list but not outsiders', async () => {
    expect((await list('?env=development', await viewerCookie())).status).toBe(200);
    expect((await list('?env=development', cookieForIdentity('outsider'))).status).toBe(404);
  });
});

describe('bulk flag actions', () => {
  beforeEach(async () => {
    await resetDatabase();
    await usePro();
    for (const key of ['alpha', 'bravo', 'charlie', 'delta']) await create(key);
  });

  it('turns many flags on with one publish and one audit entry per flag', async () => {
    const before = await rulesetVersion('development');
    const prodBefore = await rulesetVersion('production');
    const res = await runBulk({ action: 'enable', env: 'development', keys: ['alpha', 'bravo', 'charlie', 'ghost', 'new-onboarding'] });
    expect(res.status).toBe(200);
    expect(res.body.results).toEqual([
      { key: 'alpha', status: 'updated' },
      { key: 'bravo', status: 'updated' },
      { key: 'charlie', status: 'updated' },
      { key: 'ghost', status: 'not_found', message: expect.any(String) },
      // Already on in development.
      { key: 'new-onboarding', status: 'unchanged' },
    ]);
    expect(res.body.updated).toBe(3);
    expect(await rulesetVersion('development')).toBe(before + 1);
    expect(res.body.rulesetVersions).toEqual({ development: before + 1 });
    expect(await rulesetVersion('production')).toBe(prodBefore);

    const audits = await query<{ summary: string }>(
      `SELECT summary FROM toggle.audit_log WHERE action = 'flag.enabled' AND org_id = 'org_dev_acme'`,
    );
    expect(audits).toHaveLength(3);

    const on = await list('?env=development&state=on');
    expect(on.body.flags.map((f) => f.key).sort()).toEqual(['alpha', 'bravo', 'charlie', 'new-onboarding']);
    expect(on.body.flags.find((f) => f.key === 'alpha')!.config!.version).toBe(2);

    // Nothing to change: no publish, no audit.
    const again = await runBulk({ action: 'enable', env: 'development', keys: ['alpha', 'bravo'] });
    expect(again.body.results.map((r) => r.status)).toEqual(['unchanged', 'unchanged']);
    expect(await rulesetVersion('development')).toBe(before + 1);

    const off = await runBulk({ action: 'disable', env: 'development', keys: ['alpha', 'bravo'] });
    expect(off.body.updated).toBe(2);
    expect(await rulesetVersion('development')).toBe(before + 2);
  });

  it('enforces roles and protected environments', async () => {
    const member = cookieForIdentity('member');
    const viewer = await viewerCookie();

    expect((await runBulk({ action: 'enable', env: 'development', keys: ['alpha'] }, viewer)).status).toBe(403);
    expect((await runBulk({ action: 'enable', env: 'development', keys: ['alpha'] }, member)).status).toBe(200);
    expect((await runBulk({ action: 'archive', keys: ['alpha'] }, member)).status).toBe(403);
    expect((await runBulk({ action: 'restore', keys: ['alpha'] }, member)).status).toBe(403);
    expect((await runBulk({ action: 'enable', keys: ['alpha'] })).status).toBe(400);
    expect((await runBulk({ action: 'enable', env: 'staging', keys: ['alpha'] })).status).toBe(404);
    expect((await runBulk({ action: 'explode', env: 'development', keys: ['alpha'] })).status).toBe(400);
    expect((await runBulk({ action: 'enable', env: 'development', keys: [] })).status).toBe(400);
    const tooMany = Array.from({ length: 101 }, (_, i) => `k-${i}`);
    expect((await runBulk({ action: 'enable', env: 'development', keys: tooMany })).status).toBe(400);
    expect(
      (await runBulk({ action: 'enable', env: 'development', keys: ['alpha'] }, cookieForIdentity('outsider'))).status,
    ).toBe(404);

    const lock = await patchEnv(
      authedRequest(`${base}/environments/production`, admin(), { method: 'PATCH', body: JSON.stringify({ isProtected: true }) }),
      ctx({ org: 'acme', project: 'default', env: 'production' }),
    );
    expect(lock.status).toBe(200);
    const prodBefore = await rulesetVersion('production');
    expect((await runBulk({ action: 'enable', env: 'production', keys: ['alpha', 'bravo'] }, member)).status).toBe(403);
    expect(await rulesetVersion('production')).toBe(prodBefore);
    const adminRes = await runBulk({ action: 'enable', env: 'production', keys: ['alpha', 'bravo'] });
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.updated).toBe(2);
    expect(await rulesetVersion('production')).toBe(prodBefore + 1);
  });

  it('archives and restores, publishing every environment once', async () => {
    const dev = await rulesetVersion('development');
    const prod = await rulesetVersion('production');
    const archived = await runBulk({ action: 'archive', keys: ['alpha', 'bravo', 'charlie'] });
    expect(archived.status).toBe(200);
    expect(archived.body.updated).toBe(3);
    expect(await rulesetVersion('development')).toBe(dev + 1);
    expect(await rulesetVersion('production')).toBe(prod + 1);
    expect((await list('?env=development')).body.flags.map((f) => f.key).sort()).toEqual(['delta', 'new-onboarding']);
    const audits = await query(`SELECT id FROM toggle.audit_log WHERE action = 'flag.archived'`);
    expect(audits).toHaveLength(3);

    // Archiving again finds nothing active; restoring an active flag finds nothing archived.
    const twice = await runBulk({ action: 'archive', keys: ['alpha'] });
    expect(twice.body.results[0]!.status).toBe('not_found');
    expect(await rulesetVersion('development')).toBe(dev + 1);

    const restored = await runBulk({ action: 'restore', keys: ['alpha', 'bravo', 'delta'] });
    expect(restored.body.results.map((r) => r.status)).toEqual(['updated', 'updated', 'not_found']);
    expect(await rulesetVersion('development')).toBe(dev + 2);
    expect((await list('?archived=true')).body.flags.map((f) => f.key)).toEqual(['charlie']);
  });

  it('restores only as many flags as the plan has room for', async () => {
    await exec(`UPDATE x1991.subscriptions SET plan = 'free' WHERE org_id = 'org_dev_acme' AND product = 'toggle'`);
    // 5 active now (4 + the starter flag); Free allows 10.
    for (const key of ['e1', 'e2', 'e3', 'e4', 'e5']) await create(key);
    await runBulk({ action: 'archive', keys: ['alpha', 'bravo', 'charlie'] });
    for (const key of ['f1', 'f2']) await create(key);
    // 9 active, room for one.
    const res = await runBulk({ action: 'restore', keys: ['charlie', 'alpha', 'bravo'] });
    expect(res.body.results.map((r) => r.status)).toEqual(['updated', 'quota_exceeded', 'quota_exceeded']);
    expect(res.body.results[1]!.message).toMatch(/Free plan allows up to 10/);
  });
});

describe('stale flag detection', () => {
  const DAY = 86_400_000;

  beforeEach(async () => {
    await resetDatabase();
    await usePro();
  });

  async function stale(query = ''): Promise<StaleBody> {
    const res = await staleFlags(authedRequest(`${base}/flags/stale${query}`, await viewerCookie()), projectCtx);
    expect(res.status).toBe(200);
    return (await res.json()) as StaleBody;
  }

  it('finds flags serving one value everywhere, unused flags and old temporary flags', async () => {
    await create('rolled-out', { temporary: true });
    await create('killed', { temporary: false });
    await create('half-rollout');
    await create('kept-switch', { temporary: false });
    await create('fresh');
    for (const env of ['development', 'production']) {
      await setEnv('rolled-out', env, { enabled: true });
      await setEnv('fresh', env, { enabled: true });
      await setEnv('half-rollout', env, {
        enabled: true,
        defaultServe: { kind: 'rollout', weights: [{ variation: 'on', weight: 50_000 }, { variation: 'off', weight: 50_000 }] },
      });
      // 100% to one variation through a rollout still serves one value to everyone.
      await setEnv('kept-switch', env, {
        enabled: true,
        defaultServe: { kind: 'rollout', weights: [{ variation: 'on', weight: 100_000 }, { variation: 'off', weight: 0 }] },
      });
    }
    await setEnv('kept-switch', 'production', { targets: { off: ['user-1'] } });
    await exec(
      `UPDATE toggle.flag_configs SET updated_at = $1
        WHERE flag_id IN (SELECT id FROM toggle.flags WHERE key <> 'fresh')`,
      [Date.now() - 41 * DAY],
    );

    const none = await stale('?days=60');
    expect(none.flags).toEqual([]);

    const res = await stale();
    expect(res.days).toBe(30);
    expect(res.telemetry).toBe(false);
    const byKey = Object.fromEntries(res.flags.map((f) => [f.key, f]));
    expect(Object.keys(byKey).sort()).toEqual(['half-rollout', 'killed', 'new-onboarding', 'rolled-out']);
    expect(byKey['rolled-out']!.reasons).toEqual(['Serving on to everyone in all environments for 41 days']);
    expect(byKey['rolled-out']!.serving).toEqual({ variation: 'on', value: true, name: 'Enabled' });
    expect(byKey['rolled-out']!.evaluations).toBeNull();
    expect(byKey['killed']!.reasons).toEqual(['Serving off to everyone in all environments for 41 days']);
    expect(byKey['killed']!.serving).toMatchObject({ variation: 'off', value: false });
    expect(byKey['killed']!.temporary).toBe(false);
    // On in development, off in production: no single value, but it is temporary and untouched.
    expect(byKey['new-onboarding']!.serving).toBeNull();
    expect(byKey['new-onboarding']!.reasons).toEqual(['Temporary flag, unchanged for 41 days']);
    expect(byKey['half-rollout']!.reasons).toEqual(['Temporary flag, unchanged for 41 days']);
    // Strong signals sort first.
    expect(res.flags.slice(0, 2).map((f) => f.key).sort()).toEqual(['killed', 'rolled-out']);

    // Once the project reports telemetry, flags with no evaluations say so and rank first.
    const today = new Date().toISOString().slice(0, 10);
    await exec(
      `INSERT INTO toggle.evaluation_rollups (org_id, environment_id, flag_key, variation_key, bucket_date, eval_count)
       SELECT 'org_dev_acme', e.id, 'rolled-out', 'on', $1, 1200
         FROM toggle.environments e JOIN toggle.projects p ON p.id = e.project_id
        WHERE p.slug = 'default' AND p.org_id = 'org_dev_acme'`,
      [today],
    );
    await exec(
      `INSERT INTO toggle.evaluation_rollups (org_id, environment_id, flag_key, variation_key, bucket_date, eval_count)
       SELECT 'org_dev_acme', e.id, 'half-rollout', 'off', $1, 7
         FROM toggle.environments e JOIN toggle.projects p ON p.id = e.project_id
        WHERE p.slug = 'default' AND p.org_id = 'org_dev_acme' AND e.key = 'production'`,
      [new Date(Date.now() - 45 * DAY).toISOString().slice(0, 10)],
    );
    const withTelemetry = await stale('?days=30');
    expect(withTelemetry.telemetry).toBe(true);
    const t = Object.fromEntries(withTelemetry.flags.map((f) => [f.key, f]));
    expect(withTelemetry.flags[0]!.key).toBe('killed');
    expect(t['killed']!.reasons).toEqual(['Serving off to everyone in all environments for 41 days', 'Not evaluated in 30 days']);
    expect(t['rolled-out']!.evaluations).toEqual({ total: 2400, byVariation: { on: 2400 } });
    expect(t['rolled-out']!.reasons).toEqual(['Serving on to everyone in all environments for 41 days']);
    // Evaluations older than 30 days do not count.
    expect(t['half-rollout']!.reasons).toEqual(['Not evaluated in 30 days']);

    const bad = await staleFlags(authedRequest(`${base}/flags/stale?days=0`, admin()), projectCtx);
    expect(bad.status).toBe(400);
  });
});
