import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { POST as checkout } from '../src/app/api/orgs/[org]/billing/checkout/route.ts';
import { POST as createSession } from '../src/app/api/dev/session/route.ts';
import { GET as getAudit } from '../src/app/api/orgs/[org]/audit/route.ts';
import { POST as createFlag } from '../src/app/api/orgs/[org]/projects/[project]/flags/route.ts';
import { GET as getFlag, PATCH as patchFlag } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/route.ts';
import { PUT as putFlagEnv } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/environments/[env]/route.ts';
import { GET as listSchedules } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/schedules/route.ts';
import {
  GET as listPlansRoute,
  POST as createPlanRoute,
} from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/rollout-plans/route.ts';
import { DELETE as cancelPlanRoute } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/rollout-plans/[plan]/route.ts';
import { POST as pausePlanRoute } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/rollout-plans/[plan]/pause/route.ts';
import { POST as resumePlanRoute } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/rollout-plans/[plan]/resume/route.ts';
import { closeDb, exec, query } from '../src/server/db.ts';
import { MIN_STEP_GAP_MS, validatePlanSteps } from '../src/server/rollout-plans.ts';
import { resetScheduleThrottleForTests, runDueSchedules, runDueSchedulesForSdk } from '../src/server/schedules.ts';
import { authedRequest, cookieForIdentity, ctx, resetDatabase } from './helpers.ts';

const base = 'http://localhost/api/orgs/acme/projects/default';
const flagCtx = (flag: string) => ctx({ org: 'acme', project: 'default', flag });
const planCtx = (flag: string, plan: string) => ctx({ org: 'acme', project: 'default', flag, plan });
const admin = () => cookieForIdentity('admin');
const member = () => cookieForIdentity('member');
const viewer = () => cookieForIdentity('viewer');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

interface Plan {
  id: string;
  flagKey: string;
  environment: { key: string; name: string };
  variation: string;
  otherVariation: string;
  status: 'running' | 'paused' | 'completed' | 'cancelled';
  pausedReason: string | null;
  steps: Array<{ percentage: number; at: number; status: string; appliedAt: number | null }>;
  currentPercentage: number | null;
  nextStepAt: number | null;
  createdBy: string;
}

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

async function body<T = Record<string, unknown>>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

async function errorMessage(res: Response): Promise<string> {
  return (await body<{ error: { message: string } }>(res)).error.message;
}

async function newFlag(key = 'new-checkout', valueType = 'boolean') {
  const res = await createFlag(
    authedRequest(`${base}/flags`, admin(), {
      method: 'POST',
      body: JSON.stringify({ key, name: key, valueType }),
    }),
    ctx({ org: 'acme', project: 'default' }),
  );
  expect(res.status).toBe(201);
  return key;
}

function createPlan(flag: string, payload: unknown, cookie = admin()) {
  return createPlanRoute(
    authedRequest(`${base}/flags/${flag}/rollout-plans`, cookie, { method: 'POST', body: JSON.stringify(payload) }),
    flagCtx(flag),
  );
}

async function planOk(flag: string, payload: unknown, cookie = admin()): Promise<Plan> {
  const res = await createPlan(flag, payload, cookie);
  if (res.status !== 201) throw new Error(`expected 201, got ${res.status}: ${await res.text()}`);
  return body<Plan>(res);
}

async function listPlans(flag: string, cookie = viewer()): Promise<Plan[]> {
  const res = await listPlansRoute(authedRequest(`${base}/flags/${flag}/rollout-plans`, cookie), flagCtx(flag));
  expect(res.status).toBe(200);
  return (await body<{ plans: Plan[] }>(res)).plans;
}

function action(kind: 'pause' | 'resume' | 'cancel', flag: string, plan: string, cookie = member()) {
  if (kind === 'cancel') {
    return cancelPlanRoute(
      authedRequest(`${base}/flags/${flag}/rollout-plans/${plan}`, cookie, { method: 'DELETE' }),
      planCtx(flag, plan),
    );
  }
  const handler = kind === 'pause' ? pausePlanRoute : resumePlanRoute;
  return handler(
    authedRequest(`${base}/flags/${flag}/rollout-plans/${plan}/${kind}`, cookie, { method: 'POST' }),
    planCtx(flag, plan),
  );
}

async function putEnv(flag: string, env: string, payload: unknown, cookie = admin()) {
  return putFlagEnv(
    authedRequest(`${base}/flags/${flag}/environments/${env}`, cookie, { method: 'PUT', body: JSON.stringify(payload) }),
    ctx({ org: 'acme', project: 'default', flag, env }),
  );
}

async function config(flag: string, env: string) {
  const res = await getFlag(authedRequest(`${base}/flags/${flag}`, admin()), flagCtx(flag));
  const detail = await body<{ configs: Array<{ env_key: string; version: number; default_serve: unknown }> }>(res);
  return detail.configs.find((c) => c.env_key === env)!;
}

async function auditSummaries(): Promise<string[]> {
  const res = await getAudit(authedRequest('http://localhost/api/orgs/acme/audit?limit=100', admin()), ctx({ org: 'acme' }));
  return (await body<{ events: Array<{ summary: string }> }>(res)).events.map((e) => e.summary);
}

const rollout = (on: number, onKey = 'on', offKey = 'off') => ({
  kind: 'rollout',
  bucketBy: 'key',
  weights: [
    { variation: onKey, weight: on * 1000 },
    { variation: offKey, weight: (100 - on) * 1000 },
  ],
});

/** Step statuses, e.g. "applied applied pending". */
const statuses = (plan: Plan) => plan.steps.map((s) => s.status).join(' ');

describe('gradual rollouts', () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedViewer();
    resetScheduleThrottleForTests();
  });
  afterAll(closeDb);

  it('validates steps: order, times, count and percentages', () => {
    const now = Date.now();
    expect(() => validatePlanSteps([], now)).toThrow(/at least one step/);
    expect(() =>
      validatePlanSteps(
        Array.from({ length: 11 }, (_, i) => ({ percentage: i * 10, at: i === 0 ? ('now' as const) : now + i * HOUR })),
        now,
      ),
    ).toThrow(/at most 10 steps/);
    expect(() =>
      validatePlanSteps(
        [
          { percentage: 50, at: 'now' },
          { percentage: 10, at: now + HOUR },
        ],
        now,
      ),
    ).toThrow('Step 2 goes down from 50% to 10%. Percentages in a plan can only stay the same or go up.');
    expect(() => validatePlanSteps([{ percentage: 10, at: now - 10 * 60_000 }], now)).toThrow(/already passed/);
    expect(() =>
      validatePlanSteps(
        [
          { percentage: 10, at: now + 2 * HOUR },
          { percentage: 20, at: now + HOUR },
        ],
        now,
      ),
    ).toThrow('Step 2 must come after step 1');
    expect(() =>
      validatePlanSteps(
        [
          { percentage: 10, at: 'now' },
          { percentage: 20, at: now + 5 * 60_000 },
        ],
        now,
      ),
    ).toThrow(/at least 15 minutes/);
    expect(() =>
      validatePlanSteps(
        [
          { percentage: 10, at: now + HOUR },
          { percentage: 20, at: 'now' },
        ],
        now,
      ),
    ).toThrow(/only the first step can start now/);
    expect(() => validatePlanSteps([{ percentage: 120, at: 'now' }], now)).toThrow(/from 0 to 100/);
    expect(() => validatePlanSteps([{ percentage: 0.0001, at: 'now' }], now)).toThrow(/three decimal places/);
    expect(() => validatePlanSteps([{ percentage: 10, at: now + 400 * DAY }], now)).toThrow(/up to a year/);

    // Ten steps, equal percentages and fractions are fine; "now" means now.
    const ok = validatePlanSteps(
      Array.from({ length: 10 }, (_, i) => ({ percentage: i < 2 ? 0.5 : i * 10, at: i === 0 ? ('now' as const) : now + i * HOUR })),
      now,
    );
    expect(ok).toHaveLength(10);
    expect(ok[0]).toEqual({ weight: 500, runAt: now });
  });

  it('rejects invalid plans over the API with a readable message', async () => {
    const flag = await newFlag();
    const now = Date.now();
    const down = await createPlan(flag, {
      environment: 'production',
      steps: [
        { percentage: 50, at: 'now' },
        { percentage: 10, at: now + DAY },
      ],
    });
    expect(down.status).toBe(400);
    expect(await errorMessage(down)).toMatch(/goes down from 50% to 10%/);

    const past = await createPlan(flag, { environment: 'production', steps: [{ percentage: 10, at: now - HOUR }] });
    expect(past.status).toBe(400);
    expect(await errorMessage(past)).toMatch(/already passed/);

    const tooMany = await createPlan(flag, {
      environment: 'production',
      steps: Array.from({ length: 11 }, (_, i) => ({ percentage: i * 10, at: now + (i + 1) * HOUR })),
    });
    expect(tooMany.status).toBe(400);
    expect(await errorMessage(tooMany)).toMatch(/at most 10 steps/);

    const unknownEnv = await createPlan(flag, { environment: 'staging', steps: [{ percentage: 10, at: 'now' }] });
    expect(unknownEnv.status).toBe(404);

    const badVariation = await createPlan(flag, { environment: 'production', variation: 'maybe', steps: [{ percentage: 10, at: 'now' }] });
    expect(badVariation.status).toBe(400);

    // Nothing was created.
    expect(await listPlans(flag)).toEqual([]);
  });

  it('applies a "now" first step straight away and keeps steps out of the scheduled changes list', async () => {
    const flag = await newFlag();
    const before = await config(flag, 'production');
    const now = Date.now();
    const plan = await planOk(
      flag,
      {
        environment: 'production',
        steps: [
          { percentage: 1, at: 'now' },
          { percentage: 10, at: now + DAY },
          { percentage: 50, at: now + 3 * DAY },
          { percentage: 100, at: now + 7 * DAY },
        ],
      },
      member(),
    );
    expect(plan).toMatchObject({
      flagKey: flag,
      environment: { key: 'production', name: 'Production' },
      variation: 'on',
      otherVariation: 'off',
      status: 'running',
      pausedReason: null,
      currentPercentage: 1,
      createdBy: expect.stringContaining('@'),
    });
    expect(statuses(plan)).toBe('applied pending pending pending');
    expect(plan.steps.map((s) => s.percentage)).toEqual([1, 10, 50, 100]);
    expect(plan.nextStepAt).toBe(now + DAY);

    const after = await config(flag, 'production');
    expect(after.default_serve).toEqual(rollout(1));
    expect(after.version).toBe(before.version + 1);

    const schedules = await listSchedules(authedRequest(`${base}/flags/${flag}/schedules`, viewer()), flagCtx(flag));
    expect((await body<{ schedules: unknown[] }>(schedules)).schedules).toEqual([]);
  });

  it('applies each step exactly once, in order, however many runners race, then completes', async () => {
    const flag = await newFlag();
    const t0 = Date.now();
    const plan = await planOk(flag, {
      environment: 'production',
      steps: [
        { percentage: 10, at: t0 + HOUR },
        { percentage: 50, at: t0 + 2 * HOUR },
        { percentage: 100, at: t0 + 3 * HOUR },
      ],
    });
    expect(statuses(plan)).toBe('pending pending pending');
    expect(plan.currentPercentage).toBeNull();
    const v0 = (await config(flag, 'production')).version;

    // Not due yet.
    expect((await runDueSchedules()).rollouts).toMatchObject({ claimed: 0 });

    const envId = (await query<{ id: string }>(`SELECT id FROM toggle.environments WHERE key = 'production'`))[0]!.id;
    const at1 = t0 + HOUR + 1000;
    const results = await Promise.all([
      runDueSchedules({ now: at1 }),
      runDueSchedules({ now: at1 }),
      runDueSchedules({ now: at1, flagId: undefined }),
      runDueSchedulesForSdk(envId, at1),
      runDueSchedules({ now: at1, environmentId: envId }),
    ]);
    const claimed = results.reduce((sum, r) => sum + (r?.rollouts?.claimed ?? 0), 0);
    expect(claimed).toBe(1);
    expect(results.reduce((sum, r) => sum + (r?.rollouts?.paused ?? 0), 0)).toBe(0);

    let [current] = await listPlans(flag);
    expect(statuses(current!)).toBe('applied pending pending');
    expect((await config(flag, 'production')).version).toBe(v0 + 1);
    expect((await config(flag, 'production')).default_serve).toEqual(rollout(10));

    // Both remaining steps are due at once: only the next one applies, and the one after waits 15 minutes.
    const late = t0 + 5 * HOUR;
    expect((await runDueSchedules({ now: late })).rollouts).toMatchObject({ claimed: 1, applied: 1 });
    expect((await runDueSchedules({ now: late + 60_000 })).rollouts).toMatchObject({ claimed: 0 });
    [current] = await listPlans(flag);
    expect(statuses(current!)).toBe('applied applied pending');
    expect(current!.nextStepAt).toBe(late + MIN_STEP_GAP_MS);

    const final = await Promise.all([
      runDueSchedules({ now: late + MIN_STEP_GAP_MS }),
      runDueSchedules({ now: late + MIN_STEP_GAP_MS }),
    ]);
    expect(final.reduce((sum, r) => sum + (r.rollouts?.applied ?? 0), 0)).toBe(1);

    [current] = await listPlans(flag);
    expect(current).toMatchObject({ status: 'completed', currentPercentage: 100, nextStepAt: null });
    expect(statuses(current!)).toBe('applied applied applied');
    const cfg = await config(flag, 'production');
    expect(cfg.default_serve).toEqual({ kind: 'variation', variation: 'on' });
    expect(cfg.version).toBe(v0 + 3);

    // A completed plan does nothing more.
    expect((await runDueSchedules({ now: late + DAY })).rollouts).toMatchObject({ claimed: 0 });

    const summaries = await auditSummaries();
    const moves = summaries.filter((s) => s.startsWith('Rollout plan moved'));
    expect(moves).toHaveLength(3);
    expect(moves).toContain(`Rollout plan moved "${flag}" to 10% in production (step 1 of 3, planned by ada.admin@acme.example)`);
    expect(summaries.filter((s) => s.startsWith(`Gradual rollout of "${flag}" in production finished`))).toHaveLength(1);
    expect(summaries.some((s) => s.startsWith(`Planned a gradual rollout of "${flag}" in production: 10% at `))).toBe(true);
    // One entry per step: the plan's entry replaces the plain "Updated targeting" one.
    expect(summaries.filter((s) => s.startsWith(`Updated targeting rules for "${flag}"`))).toHaveLength(0);

    // ...and a new plan can be planned.
    await planOk(flag, { environment: 'production', steps: [{ percentage: 50, at: Date.now() + DAY }] });
  });

  it('keeps users who already have the variation as the percentage grows', async () => {
    const flag = await newFlag();
    const t0 = Date.now();
    await planOk(flag, {
      environment: 'development',
      steps: [
        { percentage: 10, at: 'now' },
        { percentage: 50, at: t0 + HOUR },
      ],
    });
    const first = (await config(flag, 'development')).default_serve as ReturnType<typeof rollout>;
    await runDueSchedules({ now: t0 + 2 * HOUR });
    const second = (await config(flag, 'development')).default_serve as ReturnType<typeof rollout>;
    // The rolled-out variation stays first, so its bucket range only grows.
    expect(first.weights[0]).toEqual({ variation: 'on', weight: 10_000 });
    expect(second.weights[0]).toEqual({ variation: 'on', weight: 50_000 });
  });

  it('pauses, then resumes with overdue steps applying one at a time', async () => {
    const flag = await newFlag();
    const t0 = Date.now();
    const plan = await planOk(flag, {
      environment: 'production',
      steps: [
        { percentage: 1, at: 'now' },
        { percentage: 10, at: t0 + HOUR },
        { percentage: 50, at: t0 + 2 * HOUR },
        { percentage: 100, at: t0 + 3 * HOUR },
      ],
    });

    const viewerPause = await action('pause', flag, plan.id, viewer());
    expect(viewerPause.status).toBe(403);

    const paused = await body<Plan>(await action('pause', flag, plan.id));
    expect(paused).toMatchObject({ status: 'paused', nextStepAt: null });
    expect(paused.pausedReason).toMatch(/^Paused by /);
    expect((await action('pause', flag, plan.id)).status).toBe(409);

    // Time passes while paused: nothing moves, nothing already applied changes.
    expect((await runDueSchedules({ now: t0 + 4 * HOUR })).rollouts).toMatchObject({ claimed: 0 });
    expect((await config(flag, 'production')).default_serve).toEqual(rollout(1));

    // Move the plan into the past so the steps are overdue in real time.
    await exec(`UPDATE toggle.rollout_plan_steps SET run_at = run_at - $1 WHERE plan_id = $2 AND status = 'pending'`, [
      4 * HOUR,
      plan.id,
    ]);
    await exec(`UPDATE toggle.rollout_plans SET last_step_at = last_step_at - $1 WHERE id = $2`, [4 * HOUR, plan.id]);

    const resumed = await body<Plan>(await action('resume', flag, plan.id));
    expect(resumed.status).toBe('running');
    expect(resumed.pausedReason).toBeNull();
    // Only the next step went live; the rest kept their times and wait their turn.
    expect(statuses(resumed)).toBe('applied applied pending pending');
    expect((await config(flag, 'production')).default_serve).toEqual(rollout(10));
    expect((await action('resume', flag, plan.id)).status).toBe(409);

    const now = Date.now();
    expect((await runDueSchedules({ now })).rollouts).toMatchObject({ claimed: 0 });
    expect((await runDueSchedules({ now: now + MIN_STEP_GAP_MS + 1000 })).rollouts).toMatchObject({ applied: 1 });
    let [current] = await listPlans(flag);
    expect(statuses(current!)).toBe('applied applied applied pending');
    expect((await runDueSchedules({ now: now + 2 * MIN_STEP_GAP_MS + 2000 })).rollouts).toMatchObject({ applied: 1 });
    [current] = await listPlans(flag);
    expect(current!.status).toBe('completed');

    const summaries = await auditSummaries();
    expect(summaries).toContain(`Paused the gradual rollout of "${flag}" in production`);
    expect(summaries).toContain(`Resumed the gradual rollout of "${flag}" in production`);
  });

  it('pauses itself when someone changes "everyone else" by hand, and resumes from there', async () => {
    const flag = await newFlag();
    const t0 = Date.now();
    const plan = await planOk(flag, {
      environment: 'development',
      steps: [
        { percentage: 5, at: 'now' },
        { percentage: 25, at: t0 + HOUR },
        { percentage: 100, at: t0 + 2 * HOUR },
      ],
    });

    // Editing rules alone leaves the plan running.
    expect((await putEnv(flag, 'development', { enabled: true })).status).toBe(200);
    let [current] = await listPlans(flag);
    expect(current!.status).toBe('running');

    expect((await putEnv(flag, 'development', { defaultServe: rollout(40) }, member())).status).toBe(200);
    [current] = await listPlans(flag);
    expect(current!.status).toBe('paused');
    expect(current!.pausedReason).toBe(
      '“Everyone else” in Development was changed outside this plan, so it paused. Resume to carry on from the next step, which replaces that change.',
    );

    // The hand edit stays while the plan is paused.
    await runDueSchedules({ now: t0 + 3 * HOUR });
    expect((await config(flag, 'development')).default_serve).toEqual(rollout(40));
    expect((await auditSummaries()).some((s) => s.includes('“everyone else” was changed outside the plan'))).toBe(true);

    // Resuming takes the current setting as the new starting point; the next step replaces it.
    const resumed = await body<Plan>(await action('resume', flag, plan.id));
    expect(resumed.status).toBe('running');
    expect(statuses(resumed)).toBe('applied pending pending');
    await runDueSchedules({ now: t0 + HOUR + 1000 });
    expect((await config(flag, 'development')).default_serve).toEqual(rollout(25));
    [current] = await listPlans(flag);
    expect(current!.status).toBe('running');
  });

  it('pauses with a reason when a step can no longer publish', async () => {
    const flag = await newFlag();
    const t0 = Date.now();
    const plan = await planOk(flag, {
      environment: 'development',
      steps: [
        { percentage: 10, at: t0 + HOUR },
        { percentage: 20, at: t0 + 2 * HOUR },
      ],
    });
    const patch = await patchFlag(
      authedRequest(`${base}/flags/${flag}`, admin(), {
        method: 'PATCH',
        body: JSON.stringify({ variations: [{ key: 'enabled', value: true }, { key: 'off', value: false }] }),
      }),
      flagCtx(flag),
    );
    expect(patch.status).toBe(200);
    expect((await runDueSchedules({ now: t0 + HOUR + 1000 })).rollouts).toMatchObject({ claimed: 1, failed: 1 });
    const [current] = await listPlans(flag);
    expect(current).toMatchObject({ id: plan.id, status: 'paused' });
    expect(statuses(current!)).toBe('failed pending');
    expect(current!.pausedReason).toMatch(/^Step 1 \(10%\) couldn’t be published: .*Unknown variation/);
    expect((await auditSummaries()).some((s) => s.startsWith(`Rollout plan couldn’t move "${flag}" to 10%`))).toBe(true);
  });

  it('cancels: remaining steps are skipped and what was applied stays', async () => {
    const flag = await newFlag();
    const t0 = Date.now();
    const plan = await planOk(flag, {
      environment: 'production',
      steps: [
        { percentage: 10, at: 'now' },
        { percentage: 50, at: t0 + HOUR },
        { percentage: 100, at: t0 + 2 * HOUR },
      ],
    });
    expect((await action('cancel', flag, plan.id, viewer())).status).toBe(403);
    const res = await action('cancel', flag, plan.id);
    expect(res.status).toBe(200);
    const cancelled = await body<Plan>(res);
    expect(cancelled.status).toBe('cancelled');
    expect(statuses(cancelled)).toBe('applied skipped skipped');

    await runDueSchedules({ now: t0 + 3 * HOUR });
    expect((await config(flag, 'production')).default_serve).toEqual(rollout(10));
    expect((await action('cancel', flag, plan.id)).status).toBe(409);
    expect(await errorMessage(await action('resume', flag, plan.id))).toBe('This rollout was cancelled');
    expect(
      (await auditSummaries()).includes(`Cancelled the gradual rollout of "${flag}" in production; 2 remaining steps won’t run`),
    ).toBe(true);

    // A cancelled plan no longer blocks a new one.
    await planOk(flag, { environment: 'production', steps: [{ percentage: 20, at: t0 + DAY }] });
  });

  it('allows one active plan per flag and environment', async () => {
    const flag = await newFlag();
    const later = Date.now() + DAY;
    const first = await planOk(flag, { environment: 'production', steps: [{ percentage: 10, at: later }] });
    const again = await createPlan(flag, { environment: 'production', steps: [{ percentage: 20, at: later }] });
    expect(again.status).toBe(409);
    expect(await errorMessage(again)).toBe('This flag already has a rollout plan in Production. Cancel it before planning another.');

    // A paused plan still counts.
    await action('pause', flag, first.id);
    expect((await createPlan(flag, { environment: 'production', steps: [{ percentage: 20, at: later }] })).status).toBe(409);

    // Other environments are independent.
    await planOk(flag, { environment: 'development', steps: [{ percentage: 10, at: later }] });
    const plans = await listPlans(flag);
    expect(plans.map((p) => p.environment.key)).toEqual(['development', 'production']);
  });

  it('checks roles: viewers, protected environments and environments that need review', async () => {
    const flag = await newFlag();
    const payload = { environment: 'production', steps: [{ percentage: 10, at: Date.now() + DAY }] };

    expect((await createPlan(flag, payload, viewer())).status).toBe(403);

    await exec(`UPDATE toggle.environments SET is_protected = true WHERE key = 'production'`);
    const asMember = await createPlan(flag, payload, member());
    expect(asMember.status).toBe(403);
    expect(await errorMessage(asMember)).toBe('Only admins can change Production');
    const byAdmin = await planOk(flag, payload, admin());
    expect((await action('pause', flag, byAdmin.id, member())).status).toBe(403);
    expect((await action('cancel', flag, byAdmin.id, member())).status).toBe(403);
    expect((await action('pause', flag, byAdmin.id, admin())).status).toBe(200);

    await exec(`UPDATE toggle.environments SET requires_review = true WHERE key = 'development'`);
    // Review is only enforced on plans that include change approvals.
    const upgraded = await checkout(
      authedRequest('http://localhost/api/orgs/acme/billing/checkout', admin(), { method: 'POST', body: JSON.stringify({ plan: 'team' }) }),
      ctx({ org: 'acme' }),
    );
    expect(upgraded.status).toBe(200);
    const reviewMember = await createPlan(flag, { ...payload, environment: 'development' }, member());
    expect(reviewMember.status).toBe(403);
    expect(await errorMessage(reviewMember)).toMatch(/need review, so only admins can plan rollouts/);
    const reviewAdmin = await planOk(flag, { ...payload, environment: 'development' }, admin());
    // Members can still pause and resume there; only creating needs an admin.
    expect((await action('pause', flag, reviewAdmin.id, member())).status).toBe(200);
    expect((await action('resume', flag, reviewAdmin.id, member())).status).toBe(200);

    // Viewers can read plans.
    expect(await listPlans(flag, viewer())).toHaveLength(2);
  });

  it('rolls out a chosen variation of a non-boolean flag', async () => {
    const flag = await newFlag('checkout-copy', 'string');
    const missing = await createPlan(flag, { environment: 'development', steps: [{ percentage: 10, at: 'now' }] });
    expect(missing.status).toBe(400);
    expect(await errorMessage(missing)).toMatch(/Choose which variation to roll out/);

    const plan = await planOk(flag, { environment: 'development', variation: 'variant-a', steps: [{ percentage: 30, at: 'now' }] });
    // The rest get the off variation by default.
    expect(plan).toMatchObject({ variation: 'variant-a', otherVariation: 'variant-b', status: 'completed' });
    expect((await config(flag, 'development')).default_serve).toEqual(rollout(30, 'variant-a', 'variant-b'));

    const other = await planOk(flag, {
      environment: 'production',
      variation: 'variant-b',
      steps: [{ percentage: 20, at: Date.now() + HOUR }],
    });
    expect(other.otherVariation).toBe('variant-a');

    const same = await createPlan(flag, {
      environment: 'development',
      variation: 'variant-a',
      otherVariation: 'variant-a',
      steps: [{ percentage: 30, at: 'now' }],
    });
    expect(same.status).toBe(400);
  });

  it('lists newest first and fails interrupted steps instead of running them twice', async () => {
    const flag = await newFlag();
    const t0 = Date.now();
    const before = (await config(flag, 'development')).default_serve;
    const plan = await planOk(flag, { environment: 'development', steps: [{ percentage: 10, at: t0 + HOUR }] });
    await exec(`UPDATE toggle.rollout_plan_steps SET status = 'running', claimed_at = $1 WHERE plan_id = $2`, [
      t0 - 11 * 60_000,
      plan.id,
    ]);
    await runDueSchedules({ now: t0 + 2 * HOUR });
    const [current] = await listPlans(flag);
    expect(current).toMatchObject({ status: 'paused' });
    expect(statuses(current!)).toBe('failed');
    expect(current!.pausedReason).toMatch(/interrupted/);
    expect((await config(flag, 'development')).default_serve).toEqual(before);

    const second = await planOk(flag, { environment: 'production', steps: [{ percentage: 10, at: t0 + HOUR }] });
    expect((await listPlans(flag)).map((p) => p.id)).toEqual([second.id, plan.id]);
  });
});
