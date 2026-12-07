import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST as createSession } from '../src/app/api/dev/session/route.ts';
import { GET as getAudit } from '../src/app/api/orgs/[org]/audit/route.ts';
import { POST as createKey } from '../src/app/api/orgs/[org]/projects/[project]/environments/[env]/keys/route.ts';
import { POST as createSegment } from '../src/app/api/orgs/[org]/projects/[project]/environments/[env]/segments/route.ts';
import { POST as createFlag } from '../src/app/api/orgs/[org]/projects/[project]/flags/route.ts';
import { GET as getFlag, PATCH as patchFlag } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/route.ts';
import { GET as previewCopy, POST as copyFlag } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/copy/route.ts';
import { PUT as putFlagEnv } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/environments/[env]/route.ts';
import {
  GET as listSchedules,
  POST as createSchedule,
} from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/schedules/route.ts';
import { DELETE as cancelSchedule } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/schedules/[schedule]/route.ts';
import { GET as getHints } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/targeting-hints/route.ts';
import { POST as runSchedulesRoute } from '../src/app/api/internal/schedules/run/route.ts';
import { GET as sdkRuleset } from '../src/app/api/v1/sdk/ruleset/route.ts';
import { closeDb, exec, query } from '../src/server/db.ts';
import { resetScheduleThrottleForTests, runDueSchedules, runDueSchedulesForSdk } from '../src/server/schedules.ts';
import { authedRequest, cookieForIdentity, ctx, resetDatabase } from './helpers.ts';

const base = 'http://localhost/api/orgs/acme/projects/default';
const flagCtx = (flag: string) => ctx({ org: 'acme', project: 'default', flag });
const admin = () => cookieForIdentity('admin');
const member = () => cookieForIdentity('member');
const viewer = () => cookieForIdentity('viewer');

/** The viewer's read-only role lives in toggle.member_roles; the dev session route writes it. */
async function seedViewer(): Promise<void> {
  const res = await createSession(
    new Request('http://localhost/api/dev/session', {
      method: 'POST',
      headers: { origin: 'http://localhost', 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'viewer' }),
    }),
    ctx({}),
  );
  expect(res.status).toBe(200);
}

async function freshDatabase(): Promise<void> {
  await resetDatabase();
  await seedViewer();
}

async function body<T = Record<string, unknown>>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

async function newFlag(key = 'checkout-v2') {
  const res = await createFlag(
    authedRequest(`${base}/flags`, admin(), {
      method: 'POST',
      body: JSON.stringify({ key, name: 'Checkout v2', valueType: 'boolean' }),
    }),
    ctx({ org: 'acme', project: 'default' }),
  );
  expect(res.status).toBe(201);
  return key;
}

async function putEnv(flag: string, env: string, payload: unknown, cookie = admin()) {
  return putFlagEnv(
    authedRequest(`${base}/flags/${flag}/environments/${env}`, cookie, { method: 'PUT', body: JSON.stringify(payload) }),
    ctx({ org: 'acme', project: 'default', flag, env }),
  );
}

async function addSegment(env: string, key: string) {
  const res = await createSegment(
    authedRequest(`${base}/environments/${env}/segments`, admin(), {
      method: 'POST',
      body: JSON.stringify({ key, name: key, includedKeys: ['user_1'] }),
    }),
    ctx({ org: 'acme', project: 'default', env }),
  );
  expect(res.status).toBeLessThan(300);
}

async function protectProduction() {
  await exec(`UPDATE toggle.environments SET is_protected = true WHERE key = 'production'`);
}

async function config(flag: string, env: string) {
  const res = await getFlag(authedRequest(`${base}/flags/${flag}`, admin()), flagCtx(flag));
  const detail = await body<{ configs: Array<{ env_key: string; enabled: boolean; version: number; rules: unknown[]; default_serve: unknown }> }>(res);
  return detail.configs.find((c) => c.env_key === env)!;
}

async function auditSummaries(): Promise<string[]> {
  const res = await getAudit(authedRequest('http://localhost/api/orgs/acme/audit?limit=100', admin()), ctx({ org: 'acme' }));
  return (await body<{ events: Array<{ summary: string }> }>(res)).events.map((e) => e.summary);
}

const proRule = {
  id: 'rule_pro',
  description: 'Pro accounts',
  clauses: [{ attribute: 'plan', operator: 'eq', values: ['pro'] }],
  serve: { kind: 'variation', variation: 'on' },
};
const betaRule = {
  id: 'rule_beta',
  description: 'Beta testers',
  clauses: [{ attribute: '', operator: 'segment_match', values: ['beta-testers'] }],
  serve: { kind: 'variation', variation: 'on' },
};

function schedule(flag: string, payload: unknown, cookie = admin()) {
  return createSchedule(
    authedRequest(`${base}/flags/${flag}/schedules`, cookie, { method: 'POST', body: JSON.stringify(payload) }),
    flagCtx(flag),
  );
}

describe('flag detail: rule names', () => {
  beforeEach(freshDatabase);
  afterAll(closeDb);

  it('keeps a rule’s plain name through save and reload', async () => {
    const flag = await newFlag();
    const res = await putEnv(flag, 'development', { enabled: true, rules: [proRule] });
    expect(res.status).toBe(200);
    const cfg = await config(flag, 'development');
    expect(cfg.rules).toEqual([proRule]);
  });

  it('suggests attributes the project already uses, then common ones, and lists segments per environment', async () => {
    const flag = await newFlag();
    await addSegment('development', 'beta-testers');
    await putEnv(flag, 'development', {
      rules: [{ ...proRule, clauses: [{ attribute: 'company', operator: 'eq', values: ['acme'] }] }],
    });
    const res = await getHints(authedRequest(`${base}/flags/${flag}/targeting-hints`, viewer()), flagCtx(flag));
    const hints = await body<{ attributes: string[]; segments: Record<string, Array<{ key: string }>> }>(res);
    expect(hints.attributes[0]).toBe('company');
    expect(hints.attributes).toEqual(expect.arrayContaining(['email', 'plan', 'country', 'appVersion', 'key']));
    expect(hints.segments.development?.map((s) => s.key)).toEqual(['beta-testers']);
    expect(hints.segments.production).toBeUndefined();
  });
});

describe('flag detail: copy setup between environments', () => {
  beforeEach(freshDatabase);
  afterAll(closeDb);

  it('previews a readable diff and copies it, with one audit entry for the copy', async () => {
    const flag = await newFlag();
    await putEnv(flag, 'development', {
      enabled: true,
      targets: { on: ['ada'] },
      rules: [proRule],
      defaultServe: { kind: 'rollout', bucketBy: 'key', weights: [{ variation: 'on', weight: 25_000 }, { variation: 'off', weight: 75_000 }] },
    });

    const preview = await previewCopy(
      authedRequest(`${base}/flags/${flag}/copy?from=development&to=production`, viewer()),
      flagCtx(flag),
    );
    expect(preview.status).toBe(200);
    const p = await body<{ changes: Array<{ field: string; before: string[]; after: string[] }>; missingSegments: string[]; blockedReason: string | null }>(preview);
    expect(p.missingSegments).toEqual([]);
    expect(p.blockedReason).toBe('Viewers can’t change targeting.');
    const byField = Object.fromEntries(p.changes.map((c) => [c.field, c]));
    expect(byField.enabled).toMatchObject({ before: ['Off'], after: ['On'] });
    expect(byField.targets?.after).toEqual(['on: ada']);
    expect(byField.rules?.after).toEqual(['Pro accounts: if plan is pro, serve on']);
    expect(byField.defaultServe?.after).toEqual(['on for 25%, off for 75%']);
    expect(byField.prerequisites).toBeUndefined();

    const res = await copyFlag(
      authedRequest(`${base}/flags/${flag}/copy`, member(), {
        method: 'POST',
        body: JSON.stringify({ from: 'development', to: 'production' }),
      }),
      flagCtx(flag),
    );
    expect(res.status).toBe(200);
    expect(await body(res)).toMatchObject({ copied: true });

    const prod = await config(flag, 'production');
    expect(prod.enabled).toBe(true);
    expect(prod.rules).toEqual([proRule]);
    const copySummaries = await auditSummaries();
    expect(copySummaries).toContain(`Copied targeting from development to production for "${flag}"`);
    expect(copySummaries.filter((s) => s.startsWith(`Enabled flag "${flag}" in production`))).toHaveLength(0);

    // Copying again changes nothing and publishes nothing.
    const again = await copyFlag(
      authedRequest(`${base}/flags/${flag}/copy`, member(), {
        method: 'POST',
        body: JSON.stringify({ from: 'development', to: 'production' }),
      }),
      flagCtx(flag),
    );
    expect(await body(again)).toMatchObject({ copied: false, changes: [] });
    expect((await config(flag, 'production')).version).toBe(prod.version);
  });

  it('copies only the parts asked for', async () => {
    const flag = await newFlag();
    await putEnv(flag, 'development', { enabled: true, rules: [proRule] });
    const res = await copyFlag(
      authedRequest(`${base}/flags/${flag}/copy`, admin(), {
        method: 'POST',
        body: JSON.stringify({ from: 'development', to: 'production', include: { enabled: false } }),
      }),
      flagCtx(flag),
    );
    expect(res.status).toBe(200);
    const prod = await config(flag, 'production');
    expect(prod.enabled).toBe(false);
    expect(prod.rules).toEqual([proRule]);
  });

  it('blocks a copy that needs segments the target environment lacks, naming them', async () => {
    const flag = await newFlag();
    await addSegment('development', 'beta-testers');
    await putEnv(flag, 'development', { enabled: true, rules: [betaRule] });

    const preview = await previewCopy(
      authedRequest(`${base}/flags/${flag}/copy?from=development&to=production`, admin()),
      flagCtx(flag),
    );
    expect((await body(preview)).missingSegments).toEqual(['beta-testers']);

    const res = await copyFlag(
      authedRequest(`${base}/flags/${flag}/copy`, admin(), {
        method: 'POST',
        body: JSON.stringify({ from: 'development', to: 'production' }),
      }),
      flagCtx(flag),
    );
    expect(res.status).toBe(409);
    const err = (await body<{ error: { message: string; missingSegments: string[] } }>(res)).error;
    expect(err.missingSegments).toEqual(['beta-testers']);
    expect(err.message).toMatch(/Production has no segment called "beta-testers"/);
    expect((await config(flag, 'production')).enabled).toBe(false);

    // Leaving rules out sidesteps the missing segment.
    const partial = await copyFlag(
      authedRequest(`${base}/flags/${flag}/copy`, admin(), {
        method: 'POST',
        body: JSON.stringify({ from: 'development', to: 'production', include: { rules: false } }),
      }),
      flagCtx(flag),
    );
    expect(partial.status).toBe(200);

    await addSegment('production', 'beta-testers');
    const full = await copyFlag(
      authedRequest(`${base}/flags/${flag}/copy`, admin(), {
        method: 'POST',
        body: JSON.stringify({ from: 'development', to: 'production' }),
      }),
      flagCtx(flag),
    );
    expect(full.status).toBe(200);
    expect((await config(flag, 'production')).rules).toEqual([betaRule]);
  });

  it('lets only admins copy into a protected environment, and only with confirmation', async () => {
    const flag = await newFlag();
    await putEnv(flag, 'development', { enabled: true });
    await protectProduction();

    const asMember = await copyFlag(
      authedRequest(`${base}/flags/${flag}/copy`, member(), {
        method: 'POST',
        body: JSON.stringify({ from: 'development', to: 'production', confirm: 'production' }),
      }),
      flagCtx(flag),
    );
    expect(asMember.status).toBe(403);
    expect((await body<{ error: { message: string } }>(asMember)).error.message).toBe('Only admins can change Production.');

    const asViewer = await copyFlag(
      authedRequest(`${base}/flags/${flag}/copy`, viewer(), {
        method: 'POST',
        body: JSON.stringify({ from: 'development', to: 'production' }),
      }),
      flagCtx(flag),
    );
    expect(asViewer.status).toBe(403);

    const unconfirmed = await copyFlag(
      authedRequest(`${base}/flags/${flag}/copy`, admin(), {
        method: 'POST',
        body: JSON.stringify({ from: 'development', to: 'production' }),
      }),
      flagCtx(flag),
    );
    expect(unconfirmed.status).toBe(400);
    expect((await body<{ error: { reason: string } }>(unconfirmed)).error.reason).toBe('confirmation_required');

    const ok = await copyFlag(
      authedRequest(`${base}/flags/${flag}/copy`, admin(), {
        method: 'POST',
        body: JSON.stringify({ from: 'development', to: 'production', confirm: 'production' }),
      }),
      flagCtx(flag),
    );
    expect(ok.status).toBe(200);
    expect((await config(flag, 'production')).enabled).toBe(true);
  });

  it('rejects copying an environment onto itself', async () => {
    const flag = await newFlag();
    const res = await copyFlag(
      authedRequest(`${base}/flags/${flag}/copy`, admin(), {
        method: 'POST',
        body: JSON.stringify({ from: 'development', to: 'development' }),
      }),
      flagCtx(flag),
    );
    expect(res.status).toBe(400);
  });
});

describe('flag detail: scheduled changes', () => {
  beforeEach(async () => {
    await freshDatabase();
    resetScheduleThrottleForTests();
  });
  afterEach(() => {
    delete process.env.TOGGLE_CRON_SECRET;
  });
  afterAll(closeDb);

  it('creates, lists and cancels a scheduled change', async () => {
    const flag = await newFlag();
    const runAt = Date.now() + 3 * 24 * 60 * 60 * 1000;
    const res = await schedule(flag, { environment: 'production', runAt, change: { kind: 'turn_on' } }, member());
    expect(res.status).toBe(201);
    const created = (await body<{ schedule: { id: string; summary: string; status: string; envName: string; runAt: number } }>(res)).schedule;
    expect(created).toMatchObject({ summary: 'Turn on', status: 'pending', envName: 'Production', runAt });

    const iso = await schedule(flag, {
      environment: 'development',
      runAt: new Date(runAt + 60_000).toISOString(),
      change: { kind: 'rollout', percentage: 25 },
    });
    expect(iso.status).toBe(201);

    const list = await listSchedules(authedRequest(`${base}/flags/${flag}/schedules`, viewer()), flagCtx(flag));
    const listed = (await body<{ schedules: Array<{ id: string; summary: string }> }>(list)).schedules;
    expect(listed.map((s) => s.summary)).toEqual(['Turn on', 'Set rollout to 25%']);

    const viewerCancel = await cancelSchedule(
      authedRequest(`${base}/flags/${flag}/schedules/${created.id}`, viewer(), { method: 'DELETE' }),
      ctx({ org: 'acme', project: 'default', flag, schedule: created.id }),
    );
    expect(viewerCancel.status).toBe(403);

    const cancel = await cancelSchedule(
      authedRequest(`${base}/flags/${flag}/schedules/${created.id}`, member(), { method: 'DELETE' }),
      ctx({ org: 'acme', project: 'default', flag, schedule: created.id }),
    );
    expect(cancel.status).toBe(200);
    expect((await body<{ schedule: { status: string } }>(cancel)).schedule.status).toBe('cancelled');

    const twice = await cancelSchedule(
      authedRequest(`${base}/flags/${flag}/schedules/${created.id}`, member(), { method: 'DELETE' }),
      ctx({ org: 'acme', project: 'default', flag, schedule: created.id }),
    );
    expect(twice.status).toBe(409);

    const after = await listSchedules(authedRequest(`${base}/flags/${flag}/schedules`, viewer()), flagCtx(flag));
    expect((await body<{ schedules: unknown[] }>(after)).schedules).toHaveLength(1);

    const summaries = await auditSummaries();
    expect(summaries.some((s) => s.startsWith(`Scheduled "Turn on" for "${flag}" in production`))).toBe(true);
    expect(summaries).toContain(`Cancelled scheduled "Turn on" for "${flag}" in production`);
  });

  it('refuses times in the past, viewers, members on protected environments, and invalid drafts', async () => {
    const flag = await newFlag();
    const past = await schedule(flag, { environment: 'development', runAt: Date.now() - 10 * 60_000, change: { kind: 'turn_on' } });
    expect(past.status).toBe(400);
    expect((await body<{ error: { message: string } }>(past)).error.message).toMatch(/already passed/);

    const asViewer = await schedule(flag, { environment: 'development', runAt: Date.now() + 60_000, change: { kind: 'turn_on' } }, viewer());
    expect(asViewer.status).toBe(403);

    await protectProduction();
    const asMember = await schedule(flag, { environment: 'production', runAt: Date.now() + 60_000, change: { kind: 'turn_on' } }, member());
    expect(asMember.status).toBe(403);
    expect((await body<{ error: { message: string } }>(asMember)).error.message).toBe('Only admins can change Production');

    const badDraft = await schedule(flag, {
      environment: 'development',
      runAt: Date.now() + 60_000,
      change: { kind: 'draft', draft: { rules: [betaRule] } },
    });
    expect(badDraft.status).toBe(400);
    expect((await body<{ error: { message: string } }>(badDraft)).error.message).toMatch(/Unknown segment "beta-testers"/);
  });

  it('applies a due change exactly once, however many callers race for it', async () => {
    const flag = await newFlag();
    const key = await createKey(
      authedRequest(`${base}/environments/production/keys`, admin(), {
        method: 'POST',
        body: JSON.stringify({ kind: 'server', label: 'test' }),
      }),
      ctx({ org: 'acme', project: 'default', env: 'production' }),
    );
    const secret = (await body<{ secret: string }>(key)).secret;
    const before = await config(flag, 'production');

    // Due 30 seconds ago (within the grace window), so it is due right away.
    const res = await schedule(flag, { environment: 'production', runAt: Date.now() - 30_000, change: { kind: 'turn_on' } }, member());
    expect(res.status).toBe(201);

    const sdk = () =>
      sdkRuleset(new Request('http://localhost/api/v1/sdk/ruleset', { headers: { authorization: `Bearer ${secret}` } }), ctx({}));
    const results = await Promise.all([
      runDueSchedules(),
      runDueSchedules(),
      runDueSchedules({ flagId: undefined }),
      sdk(),
      sdk(),
      listSchedules(authedRequest(`${base}/flags/${flag}/schedules`, viewer()), flagCtx(flag)),
      getFlag(authedRequest(`${base}/flags/${flag}`, viewer()), flagCtx(flag)),
    ]);
    const direct = results.slice(0, 3) as Array<{ claimed: number }>;
    expect(direct.reduce((n, r) => n + r.claimed, 0)).toBeLessThanOrEqual(1);

    const rows = await query<{ status: string; applied_at: number | null }>(
      'SELECT status, applied_at FROM toggle.scheduled_flag_changes',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('applied');

    const after = await config(flag, 'production');
    expect(after.enabled).toBe(true);
    expect(after.version).toBe(before.version + 1);

    const summaries = await auditSummaries();
    expect(summaries.filter((s) => s.startsWith('Scheduler published "Turn on"'))).toHaveLength(1);
    // One entry per change: the scheduler's run replaces the plain "Enabled flag" entry.
    expect(summaries.filter((s) => s.startsWith(`Enabled flag "${flag}" in production`))).toHaveLength(0);

    // SDKs see the change straight away.
    const ruleset = await body<{ flags: Record<string, { enabled: boolean }> }>(await sdk());
    expect(ruleset.flags[flag]?.enabled).toBe(true);

    // Nothing left to do.
    expect((await runDueSchedules()).claimed).toBe(0);
  });

  it('throttles the SDK check per environment', async () => {
    const flag = await newFlag();
    const envId = (await query<{ id: string }>(`SELECT id FROM toggle.environments WHERE key = 'development'`))[0]!.id;
    const t0 = Date.now();
    expect(await runDueSchedulesForSdk(envId, t0)).toMatchObject({ claimed: 0 });
    await schedule(flag, { environment: 'development', runAt: t0 - 1000, change: { kind: 'turn_on' } });
    expect(await runDueSchedulesForSdk(envId, t0 + 5_000)).toBeNull();
    expect(await runDueSchedulesForSdk(envId, t0 + 16_000)).toMatchObject({ claimed: 1, applied: 1 });
  });

  it('publishes a scheduled draft with the rules as they were edited', async () => {
    const flag = await newFlag();
    await schedule(flag, {
      environment: 'development',
      runAt: Date.now() - 1_000,
      change: { kind: 'draft', draft: { enabled: true, rules: [proRule] } },
    });
    expect(await runDueSchedules()).toMatchObject({ applied: 1, failed: 0 });
    const cfg = await config(flag, 'development');
    expect(cfg.enabled).toBe(true);
    expect(cfg.rules).toEqual([proRule]);
  });

  it('marks a change failed, with a reason, when it can no longer publish', async () => {
    const flag = await newFlag();
    const res = await schedule(flag, {
      environment: 'development',
      runAt: Date.now() + 60_000,
      change: { kind: 'draft', draft: { enabled: true, rules: [proRule] } },
    });
    expect(res.status).toBe(201);

    // The "on" variation is renamed before the change is due.
    const patch = await patchFlag(
      authedRequest(`${base}/flags/${flag}`, admin(), {
        method: 'PATCH',
        body: JSON.stringify({
          variations: [
            { key: 'enabled', value: true },
            { key: 'off', value: false },
          ],
        }),
      }),
      flagCtx(flag),
    );
    expect(patch.status).toBe(200);

    expect(await runDueSchedules({ now: Date.now() + 120_000 })).toMatchObject({ claimed: 1, applied: 0, failed: 1 });
    const list = await listSchedules(authedRequest(`${base}/flags/${flag}/schedules`, viewer()), flagCtx(flag));
    const [failed] = (await body<{ schedules: Array<{ status: string; error: string }> }>(list)).schedules;
    expect(failed).toMatchObject({ status: 'failed' });
    expect(failed!.error).toMatch(/Unknown/);
    expect((await auditSummaries()).some((s) => s.includes('failed:'))).toBe(true);
    expect((await config(flag, 'development')).enabled).toBe(false);
  });

  it('marks claims interrupted mid-publish as failed instead of running them twice', async () => {
    const flag = await newFlag();
    await schedule(flag, { environment: 'development', runAt: Date.now() + 60_000, change: { kind: 'turn_on' } });
    await exec(`UPDATE toggle.scheduled_flag_changes SET status = 'running', claimed_at = $1`, [Date.now() - 11 * 60_000]);
    expect(await runDueSchedules()).toMatchObject({ claimed: 0 });
    const [row] = await query<{ status: string; error: string }>('SELECT status, error FROM toggle.scheduled_flag_changes');
    expect(row).toMatchObject({ status: 'failed' });
    expect(row!.error).toMatch(/interrupted/);
  });

  it('runs due changes from the internal route only with the cron secret', async () => {
    const flag = await newFlag();
    await schedule(flag, { environment: 'development', runAt: Date.now() - 1_000, change: { kind: 'turn_on' } });
    const call = (headers: Record<string, string>) =>
      runSchedulesRoute(new Request('http://localhost/api/internal/schedules/run', { method: 'POST', headers }), ctx({}));

    expect((await call({})).status).toBe(401);
    expect((await call({ 'x-toggle-cron-secret': 'nope' })).status).toBe(401);
    // An unset or short secret never matches, not even an empty header.
    process.env.TOGGLE_CRON_SECRET = 'short';
    expect((await call({ 'x-toggle-cron-secret': 'short' })).status).toBe(401);

    process.env.TOGGLE_CRON_SECRET = 'a-long-enough-cron-secret-for-tests';
    const ok = await call({ 'x-toggle-cron-secret': 'a-long-enough-cron-secret-for-tests' });
    expect(ok.status).toBe(200);
    expect(await body(ok)).toMatchObject({ ok: true, claimed: 1, applied: 1 });
    expect((await config(flag, 'development')).enabled).toBe(true);

    const bearer = await call({ authorization: 'Bearer a-long-enough-cron-secret-for-tests' });
    expect(await body(bearer)).toMatchObject({ claimed: 0 });
  });
});
