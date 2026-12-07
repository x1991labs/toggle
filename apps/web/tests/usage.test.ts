import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { POST as createSession } from '../src/app/api/dev/session/route.ts';
import { POST as createKey } from '../src/app/api/orgs/[org]/projects/[project]/environments/[env]/keys/route.ts';
import { GET as flagUsageRoute } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/usage/route.ts';
import { GET as projectUsageRoute } from '../src/app/api/orgs/[org]/projects/[project]/usage/route.ts';
import { POST as sdkTelemetry } from '../src/app/api/v1/sdk/telemetry/route.ts';
import { closeDb, exec, one } from '../src/server/db.ts';
import { getLastEvaluatedDates, usageDates } from '../src/server/telemetry.ts';
import { authedRequest, cookieForIdentity, ctx, resetDatabase } from './helpers.ts';

const base = 'http://localhost/api/orgs/acme/projects/default';
const FLAG = 'new-onboarding';
const admin = () => cookieForIdentity('admin');

interface FlagUsageBody {
  environment: { key: string; name: string };
  days: Array<{ date: string; total: number; byVariation: Record<string, number> }>;
  totals: { today: number; last7: number; lastN: number; byVariation: Record<string, number> };
  lastEvaluatedDate: string | null;
  variations: Array<{ key: string; name: string }>;
}

interface ProjectUsageBody {
  environment: { key: string; name: string };
  days: number;
  flags: Record<string, { last7: number; sparkline: number[] }>;
}

function flagUsage(query: string, cookie = admin(), flag = FLAG) {
  return flagUsageRoute(
    authedRequest(`${base}/flags/${flag}/usage${query}`, cookie),
    ctx({ org: 'acme', project: 'default', flag }),
  );
}

function projectUsage(query: string, cookie = admin()) {
  return projectUsageRoute(authedRequest(`${base}/usage${query}`, cookie), ctx({ org: 'acme', project: 'default' }));
}

async function mintKey(env: string): Promise<string> {
  const res = await createKey(
    authedRequest(`${base}/environments/${env}/keys`, admin(), {
      method: 'POST',
      body: JSON.stringify({ kind: 'server', label: `usage test ${env}` }),
    }),
    ctx({ org: 'acme', project: 'default', env }),
  );
  expect(res.ok).toBe(true);
  return ((await res.json()) as { secret: string }).secret;
}

/** Sends counts the way the SDK does: through the real telemetry endpoint, for today. */
async function sendTelemetry(secret: string, env: string, counts: Array<{ flagKey: string; variationKey: string; count: number }>) {
  const res = await sdkTelemetry(
    new Request('http://localhost/api/v1/sdk/telemetry', {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ environmentKey: env, rulesetVersion: 1, counts }),
    }),
    ctx({}),
  );
  expect(res.status).toBe(200);
}

async function envIds(): Promise<{ orgId: string; projectId: string; development: string; production: string }> {
  // The starter workspace is created on the first authenticated request.
  expect((await projectUsage('?env=all')).status).toBe(200);
  const env = (key: string) =>
    one<{ id: string; org_id: string; project_id: string }>(
      `SELECT e.id, e.org_id, e.project_id FROM toggle.environments e
         JOIN x1991.organizations o ON o.id = e.org_id
         JOIN toggle.projects p ON p.id = e.project_id
        WHERE o.slug = 'acme' AND p.slug = 'default' AND e.key = $1`,
      [key],
    );
  const dev = await env('development');
  const prod = await env('production');
  return { orgId: dev.org_id, projectId: dev.project_id, development: dev.id, production: prod.id };
}

/** Past days cannot come through telemetry (it only writes today), so they go straight in. */
async function seedPast(orgId: string, envId: string, flagKey: string, variationKey: string, daysAgo: number, count: number) {
  const date = usageDates(daysAgo + 1)[0]!;
  await exec(
    `INSERT INTO toggle.evaluation_rollups (org_id, environment_id, flag_key, variation_key, bucket_date, eval_count)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (environment_id, flag_key, variation_key, bucket_date)
     DO UPDATE SET eval_count = toggle.evaluation_rollups.eval_count + EXCLUDED.eval_count`,
    [orgId, envId, flagKey, variationKey, date, count],
  );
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

describe('flag usage', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterAll(async () => {
    await closeDb();
  });

  it('returns zero-filled days, oldest first, ending today', async () => {
    const res = await flagUsage('?env=production');
    expect(res.status).toBe(200);
    const body = (await res.json()) as FlagUsageBody;
    expect(body.environment).toEqual({ key: 'production', name: 'Production' });
    expect(body.variations).toEqual([
      { key: 'on', name: 'Enabled' },
      { key: 'off', name: 'Disabled' },
    ]);
    expect(body.days).toHaveLength(30);
    expect(body.days.map((d) => d.date)).toEqual(usageDates(30));
    expect(body.days.at(-1)!.date).toBe(new Date().toISOString().slice(0, 10));
    for (const day of body.days) expect(day).toEqual({ date: day.date, total: 0, byVariation: { on: 0, off: 0 } });
    expect(body.totals).toEqual({ today: 0, last7: 0, lastN: 0, byVariation: { on: 0, off: 0 } });
    expect(body.lastEvaluatedDate).toBeNull();
  });

  it('splits counts by variation and totals today, the last 7 days and the window', async () => {
    const secret = await mintKey('production');
    await sendTelemetry(secret, 'production', [
      { flagKey: FLAG, variationKey: 'on', count: 10 },
      { flagKey: FLAG, variationKey: 'off', count: 90 },
    ]);
    const { orgId, production } = await envIds();
    await seedPast(orgId, production, FLAG, 'on', 3, 5);
    await seedPast(orgId, production, FLAG, 'off', 3, 15);
    await seedPast(orgId, production, FLAG, 'on', 20, 7);
    // Another flag's counts never leak in.
    await seedPast(orgId, production, 'something-else', 'on', 1, 1000);

    const body = (await (await flagUsage('?env=production')).json()) as FlagUsageBody;
    const today = body.days.at(-1)!;
    expect(today).toMatchObject({ total: 100, byVariation: { on: 10, off: 90 } });
    expect(body.days.at(-4)).toMatchObject({ total: 20, byVariation: { on: 5, off: 15 } });
    expect(body.days.at(-21)).toMatchObject({ total: 7, byVariation: { on: 7, off: 0 } });
    expect(body.days.filter((d) => d.total > 0)).toHaveLength(3);
    expect(body.totals).toEqual({ today: 100, last7: 120, lastN: 127, byVariation: { on: 22, off: 105 } });
    expect(body.lastEvaluatedDate).toBe(today.date);

    // Development has nothing.
    const dev = (await (await flagUsage('?env=development')).json()) as FlagUsageBody;
    expect(dev.totals.lastN).toBe(0);
  });

  it('groups variations the flag no longer has under "other"', async () => {
    const { orgId, production } = await envIds();
    await seedPast(orgId, production, FLAG, 'on', 1, 4);
    await seedPast(orgId, production, FLAG, 'beta', 1, 3);
    await seedPast(orgId, production, FLAG, 'gamma', 2, 2);

    const body = (await (await flagUsage('?env=production&days=7')).json()) as FlagUsageBody;
    expect(body.days.at(-2)).toMatchObject({ total: 7, byVariation: { on: 4, off: 0, other: 3 } });
    expect(body.days.at(-3)).toMatchObject({ total: 2, byVariation: { on: 0, off: 0, other: 2 } });
    expect(body.days.at(-1)!.byVariation).toEqual({ on: 0, off: 0 });
    expect(body.totals.byVariation).toEqual({ on: 4, off: 0, other: 5 });
    expect(Object.keys(body.totals.byVariation)).not.toContain('beta');
  });

  it('sums every environment with env=all', async () => {
    const { orgId, production, development } = await envIds();
    await seedPast(orgId, production, FLAG, 'on', 0, 6);
    await seedPast(orgId, development, FLAG, 'on', 0, 4);
    await seedPast(orgId, development, FLAG, 'off', 5, 1);

    const all = (await (await flagUsage('?env=all&days=7')).json()) as FlagUsageBody;
    expect(all.environment).toEqual({ key: 'all', name: 'All environments' });
    expect(all.totals).toEqual({ today: 10, last7: 11, lastN: 11, byVariation: { on: 10, off: 1 } });

    const project = (await (await projectUsage('?env=all')).json()) as ProjectUsageBody;
    expect(project.flags[FLAG]).toEqual({ last7: 11, sparkline: [0, 1, 0, 0, 0, 0, 10] });
  });

  it('keeps days between 1 and 90, defaulting to 30', async () => {
    const { orgId, production } = await envIds();
    await seedPast(orgId, production, FLAG, 'on', 3, 9);

    for (const bad of ['0', '91', '-1', '2.5', 'many']) {
      const res = await flagUsage(`?env=production&days=${bad}`);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { message: string } }).error.message).toMatch(/1 to 90/);
    }
    expect((await flagUsage('?days=7')).status).toBe(400);
    expect((await flagUsage('?env=staging')).status).toBe(404);

    const single = (await (await flagUsage('?env=production&days=1')).json()) as FlagUsageBody;
    expect(single.days).toHaveLength(1);
    // The window is one day, but the week total still covers seven.
    expect(single.totals).toMatchObject({ today: 0, lastN: 0, last7: 9 });

    const ninety = (await (await flagUsage('?env=production&days=90')).json()) as FlagUsageBody;
    expect(ninety.days).toHaveLength(90);
    expect(ninety.days.map((d) => d.date)).toEqual(usageDates(90));
  });

  it('lets viewers read usage and hides it from outsiders', async () => {
    const viewer = await viewerCookie();
    expect((await flagUsage('?env=production', viewer)).status).toBe(200);
    expect((await projectUsage('?env=production', viewer)).status).toBe(200);

    const outsider = cookieForIdentity('outsider');
    expect((await flagUsage('?env=production', outsider)).status).toBe(404);
    expect((await projectUsage('?env=production', outsider)).status).toBe(404);
    expect((await flagUsage('?env=production', admin(), 'no-such-flag')).status).toBe(404);
  });

  it('answers the flag list in one batched request', async () => {
    const secret = await mintKey('production');
    await sendTelemetry(secret, 'production', [{ flagKey: FLAG, variationKey: 'on', count: 12 }]);
    const { orgId, production, development } = await envIds();
    await seedPast(orgId, production, FLAG, 'off', 6, 3);
    await seedPast(orgId, production, FLAG, 'on', 7, 100); // eight days ago: outside the week
    await seedPast(orgId, development, FLAG, 'on', 1, 50); // another environment
    await seedPast(orgId, production, 'deleted-flag', 'on', 1, 50); // not a flag in this project

    const res = await projectUsage('?env=production');
    expect(res.status).toBe(200);
    const body = (await res.json()) as ProjectUsageBody;
    expect(body.environment.key).toBe('production');
    expect(body.days).toBe(7);
    expect(Object.keys(body.flags)).toEqual([FLAG]);
    expect(body.flags[FLAG]).toEqual({ last7: 15, sparkline: [3, 0, 0, 0, 0, 0, 12] });

    const longer = (await (await projectUsage('?env=production&days=10')).json()) as ProjectUsageBody;
    expect(longer.flags[FLAG]!.sparkline).toEqual([0, 0, 100, 3, 0, 0, 0, 0, 0, 12]);
    expect(longer.flags[FLAG]!.last7).toBe(15);
    expect((await projectUsage('?env=production&days=91')).status).toBe(400);
  });

  it('never returns user data', async () => {
    const secret = await mintKey('production');
    await sendTelemetry(secret, 'production', [{ flagKey: FLAG, variationKey: 'on', count: 3 }]);

    const flagBody = (await (await flagUsage('?env=production')).json()) as Record<string, unknown>;
    const projectBody = (await (await projectUsage('?env=production')).json()) as Record<string, unknown>;
    expect(Object.keys(flagBody).sort()).toEqual(['days', 'environment', 'lastEvaluatedDate', 'totals', 'variations']);
    expect(Object.keys(projectBody).sort()).toEqual(['days', 'environment', 'flags']);
    for (const text of [JSON.stringify(flagBody), JSON.stringify(projectBody)]) {
      expect(text).not.toMatch(/@|user_|email|targetingKey|attributes|org_|env_/i);
      expect(text).not.toContain(secret);
    }
  });

  it('knows the last day each flag was evaluated, for cleanup', async () => {
    const { orgId, projectId, production, development } = await envIds();
    await seedPast(orgId, production, FLAG, 'on', 40, 1);
    await seedPast(orgId, development, FLAG, 'on', 2, 1);
    const prod = await getLastEvaluatedDates({ environmentId: production });
    expect(prod.get(FLAG)).toBe(usageDates(41)[0]);
    const all = await getLastEvaluatedDates({ projectId, orgId });
    expect(all.get(FLAG)).toBe(usageDates(3)[0]);

    const body = (await (await flagUsage('?env=production')).json()) as FlagUsageBody;
    expect(body.totals.lastN).toBe(0);
    expect(body.lastEvaluatedDate).toBe(usageDates(41)[0]);
  });
});
