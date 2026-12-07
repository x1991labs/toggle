import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { POST as createSession } from '../src/app/api/dev/session/route.ts';
import { GET as getAudit } from '../src/app/api/orgs/[org]/audit/route.ts';
import { POST as checkout } from '../src/app/api/orgs/[org]/billing/checkout/route.ts';
import { GET as listRequests } from '../src/app/api/orgs/[org]/change-requests/route.ts';
import { GET as getRequest } from '../src/app/api/orgs/[org]/change-requests/[id]/route.ts';
import { POST as approveRoute } from '../src/app/api/orgs/[org]/change-requests/[id]/approve/route.ts';
import { POST as rejectRoute } from '../src/app/api/orgs/[org]/change-requests/[id]/reject/route.ts';
import { POST as cancelRoute } from '../src/app/api/orgs/[org]/change-requests/[id]/cancel/route.ts';
import { GET as listEnvs } from '../src/app/api/orgs/[org]/projects/[project]/environments/route.ts';
import { PATCH as patchEnv } from '../src/app/api/orgs/[org]/projects/[project]/environments/[env]/route.ts';
import { POST as createFlag } from '../src/app/api/orgs/[org]/projects/[project]/flags/route.ts';
import { POST as bulkRoute } from '../src/app/api/orgs/[org]/projects/[project]/flags/bulk/route.ts';
import { GET as getFlag } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/route.ts';
import { GET as previewCopy, POST as copyFlag } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/copy/route.ts';
import { PUT as putFlagEnv } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/environments/[env]/route.ts';
import { POST as createScheduleRoute } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/schedules/route.ts';
import { POST as createRequestRoute } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/environments/[env]/change-requests/route.ts';
import { signDevSession } from '../src/server/adapters/identity/local.ts';
import type { AuthContext, EnvironmentAccess, EnvironmentRow, FlagAccess, FlagRow, ProjectRow } from '../src/server/access.ts';
import { closeDb, exec, maybeOne, one } from '../src/server/db.ts';
import { HttpError } from '../src/server/errors.ts';
import { updateFlagEnvironmentConfig } from '../src/server/flags.ts';
import { resetScheduleThrottleForTests, runDueSchedules } from '../src/server/schedules.ts';
import { formatSlackMessage, type NotificationEvent } from '../src/server/integrations.ts';
import { authedRequest, cookieForIdentity, ctx, resetDatabase } from './helpers.ts';

const base = 'http://localhost/api/orgs/acme/projects/default';
const orgBase = 'http://localhost/api/orgs/acme';
const flagCtx = (flag: string) => ctx({ org: 'acme', project: 'default', flag });
const admin = () => cookieForIdentity('admin');
const member = () => cookieForIdentity('member');
const viewer = () => cookieForIdentity('viewer');
const outsider = () => cookieForIdentity('outsider');
/** A second admin in Acme, so admin-only reviews have someone other than the author. */
const admin2 = () =>
  `toggle_dev_session=${signDevSession({
    user: { id: 'user_dev_admin2', email: 'ari.admin@acme.example', name: 'Ari Admin' },
    org: { id: 'org_dev_acme', slug: 'acme', name: 'Acme (demo workspace)' },
    role: 'org:admin',
    iat: Date.now(),
  })}`;

const REVIEW_MESSAGE = 'Changes to Production need a review. Submit them as a change request.';
const proRule = {
  id: 'rule_pro',
  description: 'Pro accounts',
  clauses: [{ attribute: 'plan', operator: 'eq', values: ['pro'] }],
  serve: { kind: 'variation', variation: 'on' },
};

async function body<T = Record<string, unknown>>(res: Response): Promise<T> {
  return (await res.json()) as T;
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

async function setPlan(plan: 'free' | 'pro' | 'team') {
  const res = await checkout(
    authedRequest(`${orgBase}/billing/checkout`, admin(), { method: 'POST', body: JSON.stringify({ plan }) }),
    ctx({ org: 'acme' }),
  );
  expect(res.status).toBe(200);
}

/** Pro allows one user and Acme has several, so a downgrade is written directly. */
async function forcePlan(plan: 'free' | 'pro') {
  await exec(`UPDATE x1991.subscriptions SET plan = $1 WHERE org_id = 'org_dev_acme' AND product = 'toggle'`, [plan]);
}

function patchEnvironment(env: string, payload: unknown, cookie = admin()) {
  return patchEnv(
    authedRequest(`${base}/environments/${env}`, cookie, { method: 'PATCH', body: JSON.stringify(payload) }),
    ctx({ org: 'acme', project: 'default', env }),
  );
}

async function requireReviews(env = 'production') {
  const res = await patchEnvironment(env, { requiresReview: true });
  expect(res.status).toBe(200);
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

function putEnv(flag: string, env: string, payload: unknown, cookie = admin()) {
  return putFlagEnv(
    authedRequest(`${base}/flags/${flag}/environments/${env}`, cookie, { method: 'PUT', body: JSON.stringify(payload) }),
    ctx({ org: 'acme', project: 'default', flag, env }),
  );
}

function submit(flag: string, change: unknown, cookie = member(), extra: Record<string, unknown> = {}, env = 'production') {
  return createRequestRoute(
    authedRequest(`${base}/flags/${flag}/environments/${env}/change-requests`, cookie, {
      method: 'POST',
      body: JSON.stringify({ change, ...extra }),
    }),
    ctx({ org: 'acme', project: 'default', flag, env }),
  );
}

interface RequestDto {
  id: string;
  status: string;
  title: string;
  headline: string;
  changes: Array<{ field: string; label: string; before: string[]; after: string[] }>;
  outdated: boolean;
  canReview: boolean;
  reviewBlockedReason: string | null;
  canCancel: boolean;
  requester: { id: string; name: string };
  reviewer: { id: string; name: string } | null;
  reviewComment: string | null;
  error: string | null;
}

async function submitOk(flag: string, change: unknown, cookie = member(), extra: Record<string, unknown> = {}) {
  const res = await submit(flag, change, cookie, extra);
  expect(res.status).toBe(201);
  return (await body<{ request: RequestDto }>(res)).request;
}

function act(kind: 'approve' | 'reject' | 'cancel', id: string, cookie: string, payload?: unknown, org = 'acme') {
  const handler = { approve: approveRoute, reject: rejectRoute, cancel: cancelRoute }[kind];
  return handler(
    authedRequest(`http://localhost/api/orgs/${org}/change-requests/${id}/${kind}`, cookie, {
      method: 'POST',
      ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
    }),
    ctx({ org, id }),
  );
}

async function config(flag: string, env: string) {
  const res = await getFlag(authedRequest(`${base}/flags/${flag}`, admin()), flagCtx(flag));
  const detail = await body<{
    configs: Array<{ env_key: string; enabled: boolean; version: number; rules: unknown[]; requires_review: boolean; review_enforced: boolean }>;
  }>(res);
  return detail.configs.find((c) => c.env_key === env)!;
}

async function auditEvents(): Promise<Array<{ action: string; summary: string; after_json: Record<string, unknown> | null }>> {
  const res = await getAudit(authedRequest(`${orgBase}/audit?limit=200`, admin()), ctx({ org: 'acme' }));
  return (await body<{ events: Array<{ action: string; summary: string; after_json: Record<string, unknown> | null }> }>(res)).events;
}

async function list(cookie: string, query = '') {
  const res = await listRequests(authedRequest(`${orgBase}/change-requests${query}`, cookie), ctx({ org: 'acme' }));
  expect(res.status).toBe(200);
  return body<{ requests: RequestDto[]; nextBefore: number | null; counts: { waiting: number; mine: number; pending: number } }>(res);
}

async function teamWithReviews(): Promise<string> {
  await setPlan('team');
  await requireReviews();
  return newFlag();
}

async function freshDatabase(): Promise<void> {
  await resetDatabase();
  await seedViewer();
}

describe('change approvals: the setting', () => {
  beforeEach(freshDatabase);
  afterAll(closeDb);

  it('needs Team and admin to turn on, and is listed with whether it is enforced', async () => {
    const free = await patchEnvironment('production', { requiresReview: true });
    expect(free.status).toBe(403);
    expect((await body<{ error: { code: string; requiredPlan: string } }>(free)).error).toMatchObject({
      code: 'plan_upgrade_required',
      requiredPlan: 'team',
    });

    await setPlan('team');
    expect((await patchEnvironment('production', { requiresReview: true }, member())).status).toBe(403);
    const ok = await patchEnvironment('production', { requiresReview: true });
    expect(ok.status).toBe(200);
    expect((await body<{ environment: Record<string, unknown> }>(ok)).environment).toMatchObject({
      key: 'production',
      requires_review: true,
      reviewEnforced: true,
    });

    const envs = await body<{ environments: Array<{ key: string; requires_review: boolean; reviewEnforced: boolean }> }>(
      await listEnvs(authedRequest(`${base}/environments`, viewer()), ctx({ org: 'acme', project: 'default' })),
    );
    expect(envs.environments.map((e) => [e.key, e.requires_review, e.reviewEnforced])).toEqual([
      ['development', false, false],
      ['production', true, true],
    ]);

    const audit = await auditEvents();
    expect(audit.some((e) => e.summary === 'Required reviews for changes in "Production" (production)')).toBe(true);
  });

  it('keeps the setting after a downgrade but stops enforcing it', async () => {
    const flag = await teamWithReviews();
    expect((await putEnv(flag, 'production', { enabled: true })).status).toBe(409);

    await forcePlan('pro');
    // Pro can't turn it back on.
    expect((await patchEnvironment('development', { requiresReview: true })).status).toBe(403);
    const envs = await body<{ environments: Array<{ key: string; requires_review: boolean; reviewEnforced: boolean }> }>(
      await listEnvs(authedRequest(`${base}/environments`, admin()), ctx({ org: 'acme', project: 'default' })),
    );
    expect(envs.environments.find((e) => e.key === 'production')).toMatchObject({ requires_review: true, reviewEnforced: false });
    expect(await config(flag, 'production')).toMatchObject({ requires_review: true, review_enforced: false });

    expect((await putEnv(flag, 'production', { enabled: true }, member())).status).toBe(200);
    // No review is needed now, so there is nothing to submit.
    const res = await submit(flag, { rules: [proRule] });
    expect(res.status).toBe(409);
    expect((await body<{ error: { code: string } }>(res)).error.code).toBe('review_not_required');

    // Turning it off is allowed on any plan, so the stored setting can be cleared.
    expect((await patchEnvironment('production', { requiresReview: false })).status).toBe(200);
  });
});

describe('change approvals: the gate', () => {
  beforeEach(freshDatabase);
  afterAll(closeDb);

  it('blocks direct changes through PUT for members and admins, and leaves other environments alone', async () => {
    const flag = await teamWithReviews();
    for (const cookie of [member(), admin()]) {
      const res = await putEnv(flag, 'production', { enabled: true, rules: [proRule] }, cookie);
      expect(res.status).toBe(409);
      const { error } = await body<{ error: Record<string, unknown> }>(res);
      expect(error).toMatchObject({ code: 'review_required', message: REVIEW_MESSAGE, reason: 'review_required', environment: 'production' });
    }
    expect((await config(flag, 'production')).enabled).toBe(false);
    expect((await putEnv(flag, 'development', { enabled: true }, member())).status).toBe(200);
  });

  it('blocks copying into the environment', async () => {
    const flag = await teamWithReviews();
    expect((await putEnv(flag, 'development', { enabled: true, rules: [proRule] })).status).toBe(200);

    const preview = await body<{ reviewRequired: boolean; blockedReason: string }>(
      await previewCopy(authedRequest(`${base}/flags/${flag}/copy?from=development&to=production`, member()), flagCtx(flag)),
    );
    expect(preview).toMatchObject({ reviewRequired: true, blockedReason: REVIEW_MESSAGE });

    const res = await copyFlag(
      authedRequest(`${base}/flags/${flag}/copy`, admin(), {
        method: 'POST',
        body: JSON.stringify({ from: 'development', to: 'production', confirm: 'production' }),
      }),
      flagCtx(flag),
    );
    expect(res.status).toBe(409);
    expect((await body<{ error: { code: string } }>(res)).error.code).toBe('review_required');
    expect((await config(flag, 'production')).rules).toEqual([]);
  });

  it('returns review_required per key for bulk on and applies nothing', async () => {
    const flag = await teamWithReviews();
    const res = await bulkRoute(
      authedRequest(`${base}/flags/bulk`, admin(), {
        method: 'POST',
        body: JSON.stringify({ action: 'enable', env: 'production', keys: [flag, 'new-onboarding', 'nope'] }),
      }),
      ctx({ org: 'acme', project: 'default' }),
    );
    expect(res.status).toBe(200);
    const out = await body<{ updated: number; results: Array<{ key: string; status: string; message?: string }> }>(res);
    expect(out.updated).toBe(0);
    expect(out.results.find((r) => r.key === flag)).toEqual({ key: flag, status: 'review_required', message: REVIEW_MESSAGE });
    expect(out.results.find((r) => r.key === 'nope')?.status).toBe('not_found');
    expect((await config(flag, 'production')).enabled).toBe(false);
    // No change requests are created on the caller's behalf.
    expect((await list(admin())).requests).toHaveLength(0);
  });

  it('refuses the scheduler and rollout runner unless they pass reviewed', async () => {
    const flag = await teamWithReviews();
    const loaded = await one<{ flag: FlagRow; environment: EnvironmentRow; project: ProjectRow }>(
      `SELECT to_jsonb(f) AS flag, to_jsonb(e) AS environment, to_jsonb(p) AS project
         FROM toggle.flags f JOIN toggle.projects p ON p.id = f.project_id
         JOIN toggle.environments e ON e.project_id = p.id AND e.key = 'production'
        WHERE f.key = $1`,
      [flag],
    );
    const org = { id: 'org_dev_acme', slug: 'acme', name: 'Acme', plan: 'team', subscription_status: 'active', seats: 1, cancel_at_period_end: false, current_period_end: null };
    const auth: AuthContext = {
      mode: 'local',
      user: { id: 'system_scheduler', email: 'ada.admin@acme.example', name: 'Scheduled change' },
      org,
      providerRole: null,
      role: 'admin',
    };
    const flagAccess: FlagAccess = { org, role: 'admin', project: loaded.project, flag: loaded.flag };
    const envAccess: EnvironmentAccess = { org, role: 'admin', project: loaded.project, environment: loaded.environment };

    const blocked = await updateFlagEnvironmentConfig(auth, flagAccess, envAccess, { enabled: true }).catch((e: unknown) => e);
    expect(blocked).toBeInstanceOf(HttpError);
    expect((blocked as HttpError).status).toBe(409);
    expect((blocked as HttpError).code).toBe('review_required');

    // A row built without requires_review can't sneak past: the gate reads the database.
    const { requires_review: _ignored, ...withoutFlag } = loaded.environment as EnvironmentRow & { requires_review?: boolean };
    const sneaky = await updateFlagEnvironmentConfig(auth, flagAccess, { ...envAccess, environment: withoutFlag }, { enabled: true }).catch(
      (e: unknown) => e,
    );
    expect((sneaky as HttpError).code).toBe('review_required');

    const ok = await updateFlagEnvironmentConfig(auth, flagAccess, envAccess, { enabled: true }, { reviewed: true });
    expect(ok.config).toMatchObject({ enabled: true });
  });
});

describe('change approvals: scheduled changes', () => {
  beforeEach(freshDatabase);
  afterAll(closeDb);

  const scheduleIn = (flag: string, change: unknown, cookie: string, runAt = Date.now() + 3_600_000) =>
    createScheduleRoute(
      authedRequest(`${base}/flags/${flag}/schedules`, cookie, {
        method: 'POST',
        body: JSON.stringify({ environment: 'production', runAt, change }),
      }),
      flagCtx(flag),
    );

  it('lets only admins schedule changes that skip review, and runs them', async () => {
    const flag = await teamWithReviews();
    const refused = await scheduleIn(flag, { kind: 'turn_on' }, member());
    expect(refused.status).toBe(403);
    expect(((await body<{ error: { message: string } }>(refused)).error.message)).toContain('need review');
    expect((await scheduleIn(flag, { kind: 'rollout', percentage: 10 }, member())).status).toBe(403);
    expect((await scheduleIn(flag, { kind: 'turn_off' }, member())).status).toBe(201);

    // An admin's scheduled change applies when it is due.
    expect((await scheduleIn(flag, { kind: 'turn_on' }, admin(), Date.now() - 30_000)).status).toBe(201);
    resetScheduleThrottleForTests();
    await runDueSchedules();
    const res = await getFlag(authedRequest(`${base}/flags/${flag}`, admin()), flagCtx(flag));
    const detail = await body<{ configs: Array<{ env_key: string; enabled: boolean }> }>(res);
    expect(detail.configs.find((c) => c.env_key === 'production')?.enabled).toBe(true);
  });
});

describe('change approvals: the kill switch', () => {
  beforeEach(freshDatabase);
  afterAll(closeDb);

  it('lets a member turn a flag off without review, and only off', async () => {
    const flag = await newFlag();
    await setPlan('team');
    expect((await putEnv(flag, 'production', { enabled: true })).status).toBe(200);
    await requireReviews();

    // Off plus anything else still needs a review.
    expect((await putEnv(flag, 'production', { enabled: false, rules: [proRule] }, member())).status).toBe(409);
    expect((await putEnv(flag, 'production', { enabled: false, rotateSalt: true }, member())).status).toBe(409);

    // Sending unchanged fields alongside is fine: only "off" changes.
    const res = await putEnv(flag, 'production', { enabled: false, rules: [], targets: {} }, member());
    expect(res.status).toBe(200);
    expect((await config(flag, 'production')).enabled).toBe(false);

    const entry = (await auditEvents()).find((e) => e.action === 'flag.disabled');
    expect(entry?.summary).toBe(`Turned off "${flag}" in production without review (kill switch)`);
    expect(entry?.after_json).toMatchObject({ kill_switch: true });

    // Turning back on is a change like any other.
    expect((await putEnv(flag, 'production', { enabled: true }, member())).status).toBe(409);
  });

  it('lets bulk off through as the kill switch', async () => {
    const flag = await newFlag();
    await setPlan('team');
    expect((await putEnv(flag, 'production', { enabled: true })).status).toBe(200);
    await requireReviews();

    const res = await bulkRoute(
      authedRequest(`${base}/flags/bulk`, member(), {
        method: 'POST',
        body: JSON.stringify({ action: 'disable', env: 'production', keys: [flag] }),
      }),
      ctx({ org: 'acme', project: 'default' }),
    );
    expect(res.status).toBe(200);
    expect((await body<{ results: Array<{ status: string }> }>(res)).results[0]?.status).toBe('updated');
    expect((await config(flag, 'production')).enabled).toBe(false);
    const entry = (await auditEvents()).find((e) => e.action === 'flag.disabled');
    expect(entry?.summary).toBe(`Turned off "${flag}" in production without review (kill switch, bulk change of 1)`);
    expect(entry?.after_json).toMatchObject({ kill_switch: true });
  });
});

describe('change approvals: requests', () => {
  beforeEach(freshDatabase);
  afterAll(closeDb);

  it('creates a request with a plain-English diff and lists it for the right people', async () => {
    const flag = await teamWithReviews();
    const request = await submitOk(flag, { enabled: true, rules: [proRule] }, member(), { description: 'Launching to Pro first' });
    expect(request).toMatchObject({
      status: 'pending',
      title: `Turn on and change targeting for ${flag}`,
      outdated: false,
      canReview: false,
      canCancel: true,
      reviewBlockedReason: 'You made this request, so someone else needs to review it.',
      requester: { id: 'user_dev_member', name: 'Milo Member' },
    });
    expect(request.changes.map((c) => [c.label, c.before, c.after])).toEqual([
      ['Targeting', ['Off'], ['On']],
      ['Rules', [], ['Pro accounts: if plan is pro, serve on']],
    ]);
    // Nothing changed yet.
    expect((await config(flag, 'production')).enabled).toBe(false);

    const forAdmin = await list(admin(), '?view=waiting');
    expect(forAdmin.counts).toEqual({ waiting: 1, mine: 0, pending: 1 });
    expect(forAdmin.requests[0]).toMatchObject({ id: request.id, canReview: true });

    const forMember = await list(member(), '?view=waiting');
    expect(forMember.counts).toEqual({ waiting: 0, mine: 1, pending: 1 });
    expect(forMember.requests).toHaveLength(0);
    expect((await list(member(), '?view=mine')).requests.map((r) => r.id)).toEqual([request.id]);
    expect((await list(viewer(), `?flag=${flag}&status=pending`)).requests).toHaveLength(1);
    expect((await list(viewer(), '?status=applied')).requests).toHaveLength(0);

    const detail = await getRequest(authedRequest(`${orgBase}/change-requests/${request.id}`, viewer()), ctx({ org: 'acme', id: request.id }));
    expect(detail.status).toBe(200);
    expect((await body<{ request: RequestDto }>(detail)).request).toMatchObject({ canReview: false, title: request.title });
  });

  it('refuses viewers, empty changes and changes that would not validate', async () => {
    const flag = await teamWithReviews();
    expect((await submit(flag, { enabled: true }, viewer())).status).toBe(403);
    expect((await submit(flag, {})).status).toBe(400);
    expect((await submit(flag, { enabled: false })).status).toBe(400);
    expect((await submit(flag, { offVariation: 'missing' })).status).toBe(400);
  });

  it('does not let the author approve or reject their own request', async () => {
    const flag = await teamWithReviews();
    const request = await submitOk(flag, { enabled: true }, member());
    expect((await act('approve', request.id, member())).status).toBe(403);
    expect((await act('reject', request.id, member(), { comment: 'no' })).status).toBe(403);

    const mine = await submitOk(flag, { rules: [proRule] }, admin());
    const self = await act('approve', mine.id, admin());
    expect(self.status).toBe(403);
    expect((await body<{ error: { message: string } }>(self)).error.message).toBe(
      'You made this request, so someone else needs to review it.',
    );
  });

  it('lets members approve in an unprotected environment, and only admins in a protected one', async () => {
    const flag = await teamWithReviews();
    const byAdmin = await submitOk(flag, { enabled: true }, admin());
    expect((await act('approve', byAdmin.id, viewer())).status).toBe(403);
    expect((await act('approve', byAdmin.id, member())).status).toBe(200);
    expect((await config(flag, 'production')).enabled).toBe(true);

    await exec(`UPDATE toggle.environments SET is_protected = true WHERE key = 'production'`);
    const next = await submitOk(flag, { rules: [proRule] }, member());
    const blocked = await act('approve', next.id, member(), {}, 'acme');
    expect(blocked.status).toBe(403);
    expect((await list(member(), '?view=waiting')).counts.waiting).toBe(0);

    const fromAdmin = await submitOk(flag, { rules: [] , enabled: false, offVariation: 'on' }, admin());
    // Only another admin can review an admin's request in a protected environment.
    expect((await act('approve', fromAdmin.id, member())).status).toBe(403);
    expect((await act('reject', fromAdmin.id, admin2(), { comment: 'Not this week' })).status).toBe(200);

    expect((await act('approve', next.id, admin2(), { comment: 'Ship it' })).status).toBe(200);
    expect((await config(flag, 'production')).rules).toHaveLength(1);
  });

  it('applies the change on approval, once, with one audit entry', async () => {
    const flag = await teamWithReviews();
    const request = await submitOk(flag, { enabled: true, rules: [proRule] });
    const res = await act('approve', request.id, admin(), { comment: 'Looks good' });
    expect(res.status).toBe(200);
    const out = await body<{ request: RequestDto; rulesetVersion: number }>(res);
    expect(out.request).toMatchObject({
      status: 'applied',
      reviewer: { id: 'user_dev_admin', name: 'Ada Admin' },
      reviewComment: 'Looks good',
      canReview: false,
      canCancel: false,
    });
    expect(out.rulesetVersion).toBeGreaterThan(1);
    // The diff shown after the fact is the one the reviewer approved.
    expect(out.request.changes.map((c) => c.label)).toEqual(['Targeting', 'Rules']);

    const cfg = await config(flag, 'production');
    expect(cfg).toMatchObject({ enabled: true });
    expect(cfg.rules).toHaveLength(1);

    const approved = (await auditEvents()).filter((e) => e.action === 'change_request.approved');
    expect(approved).toHaveLength(1);
    expect(approved[0]!.summary).toBe(
      `Approved change to "${flag}" in production (requested by Milo Member, approved by Ada Admin)`,
    );
    expect((await auditEvents()).some((e) => e.action === 'flag.enabled')).toBe(false);

    const again = await act('approve', request.id, admin());
    expect(again.status).toBe(409);
    expect((await body<{ error: { code: string } }>(again)).error.code).toBe('change_request_closed');
  });

  it('marks a request stale and applies nothing when the environment changed after it was made', async () => {
    const flag = await newFlag();
    await setPlan('team');
    expect((await putEnv(flag, 'production', { enabled: true })).status).toBe(200);
    await requireReviews();

    const request = await submitOk(flag, { rules: [proRule] });
    // Someone pulls the kill switch in the meantime.
    expect((await putEnv(flag, 'production', { enabled: false }, admin())).status).toBe(200);
    expect((await list(admin(), '?view=waiting')).requests[0]?.outdated).toBe(true);

    const res = await act('approve', request.id, admin());
    expect(res.status).toBe(409);
    const { error } = await body<{ error: { code: string; message: string } }>(res);
    expect(error).toMatchObject({
      code: 'change_request_stale',
      message: 'Production changed after this request was made. Ask the author to submit it again.',
    });
    const after = await getRequest(authedRequest(`${orgBase}/change-requests/${request.id}`, admin()), ctx({ org: 'acme', id: request.id }));
    expect((await body<{ request: RequestDto }>(after)).request).toMatchObject({ status: 'stale' });
    expect((await config(flag, 'production')).rules).toEqual([]);
    expect((await auditEvents()).some((e) => e.action === 'change_request.stale')).toBe(true);
  });

  it('marks a request failed when the change no longer validates', async () => {
    const flag = await teamWithReviews();
    const request = await submitOk(flag, { enabled: true });
    // The flag's variations change under the request without touching production's version.
    await exec(`UPDATE toggle.flag_configs SET off_variation = 'gone' WHERE environment_id = (SELECT id FROM toggle.environments WHERE key = 'production')`);
    const res = await act('approve', request.id, admin());
    expect(res.status).toBe(409);
    expect((await body<{ error: { code: string } }>(res)).error.code).toBe('change_request_failed');
    const row = await maybeOne<{ status: string; error: string }>('SELECT status, error FROM toggle.change_requests WHERE id = $1', [request.id]);
    expect(row?.status).toBe('failed');
    expect(row?.error).toBeTruthy();
    expect((await config(flag, 'production')).enabled).toBe(false);
  });

  it('needs a comment to reject', async () => {
    const flag = await teamWithReviews();
    const request = await submitOk(flag, { enabled: true });
    expect((await act('reject', request.id, admin(), { comment: '   ' })).status).toBe(400);
    expect((await act('reject', request.id, admin(), {})).status).toBe(400);
    const res = await act('reject', request.id, admin(), { comment: 'Wait for the launch email' });
    expect(res.status).toBe(200);
    expect((await body<{ request: RequestDto }>(res)).request).toMatchObject({
      status: 'rejected',
      reviewComment: 'Wait for the launch email',
    });
    expect((await config(flag, 'production')).enabled).toBe(false);
  });

  it('lets only the author cancel, while it is pending', async () => {
    const flag = await teamWithReviews();
    const request = await submitOk(flag, { enabled: true });
    expect((await act('cancel', request.id, admin())).status).toBe(403);
    const res = await act('cancel', request.id, member());
    expect(res.status).toBe(200);
    expect((await body<{ request: RequestDto }>(res)).request.status).toBe('cancelled');
    expect((await act('cancel', request.id, member())).status).toBe(409);
    expect((await act('approve', request.id, admin())).status).toBe(409);
  });

  it('allows at most 20 pending requests per flag and environment', async () => {
    const flag = await teamWithReviews();
    for (let i = 0; i < 20; i++) await submitOk(flag, { enabled: true }, member(), { title: `Try ${i}` });
    const res = await submit(flag, { enabled: true });
    expect(res.status).toBe(409);
    expect((await body<{ error: { code: string; message: string } }>(res)).error).toMatchObject({
      code: 'too_many_pending',
      message: `${flag} already has 20 changes waiting for review in Production. Review or cancel some first.`,
    });
    // Other flags are unaffected.
    expect((await submit('new-onboarding', { enabled: true })).status).toBe(201);

    const page = await list(admin(), '?limit=15');
    expect(page.requests).toHaveLength(15);
    expect(page.nextBefore).not.toBeNull();
  });

  it('records every step in the audit log', async () => {
    const flag = await teamWithReviews();
    const a = await submitOk(flag, { enabled: true });
    const b = await submitOk(flag, { rules: [proRule] });
    const c = await submitOk(flag, { offVariation: 'on' });
    expect((await act('reject', b.id, admin(), { comment: 'Not yet' })).status).toBe(200);
    expect((await act('cancel', c.id, member())).status).toBe(200);
    expect((await act('approve', a.id, admin())).status).toBe(200);

    const events = await auditEvents();
    const actions = events.map((e) => e.action);
    expect(actions.filter((x) => x === 'change_request.created')).toHaveLength(3);
    for (const action of ['change_request.rejected', 'change_request.cancelled', 'change_request.approved']) {
      expect(actions).toContain(action);
    }
    expect(events.find((e) => e.action === 'change_request.created')?.summary).toMatch(/^Asked for a review to /);
    expect(events.find((e) => e.action === 'change_request.rejected')?.summary).toBe(
      `Rejected Milo Member’s change to "${flag}" in production: Not yet`,
    );
    expect(events.find((e) => e.action === 'change_request.cancelled')?.summary).toBe(
      `Cancelled their request to change targeting for "${flag}" in production`,
    );
  });

  it('answers 404 across orgs', async () => {
    const flag = await teamWithReviews();
    const request = await submitOk(flag, { enabled: true });
    const other = await getRequest(
      authedRequest(`http://localhost/api/orgs/acme/change-requests/${request.id}`, outsider()),
      ctx({ org: 'acme', id: request.id }),
    );
    expect(other.status).toBe(404);
    const viaOwnOrg = await getRequest(
      authedRequest(`http://localhost/api/orgs/globex/change-requests/${request.id}`, outsider()),
      ctx({ org: 'globex', id: request.id }),
    );
    expect(viaOwnOrg.status).toBe(404);
    expect((await act('approve', request.id, outsider(), {}, 'globex')).status).toBe(404);
    expect((await act('approve', request.id, outsider(), {}, 'acme')).status).toBe(404);
    expect((await config(flag, 'production')).enabled).toBe(false);
  });
});

describe('change approvals: Slack text', () => {
  const event = (type: string, after: Record<string, unknown>): NotificationEvent => ({
    id: 'aud_1',
    type,
    createdAt: new Date(0).toISOString(),
    org: { id: 'org_1', slug: 'acme', name: 'Acme' },
    project: { id: 'prj_1', slug: 'default', name: 'Storefront' },
    environment: { id: 'env_1', key: 'production', name: 'Production' },
    actor: { email: 'sam@acme.example' },
    summary: 'x',
    resource: { type: 'flag_config', id: 'flg_1', key: 'new-checkout' },
    after,
  });
  const text = (type: string, after: Record<string, unknown>, actorName = 'Sam') =>
    formatSlackMessage(event(type, after), { actorName, appUrl: 'https://toggle.test' }).text;
  const link = '*<https://toggle.test/app/projects/default/flags/new-checkout|new-checkout>*';

  it('describes each step in plain words', () => {
    expect(text('change_request.created', { verb: 'turn on' })).toBe(`Sam asked for a review: turn on ${link} in *Production*`);
    expect(text('change_request.approved', { requesterName: 'Sam' }, 'Ada')).toBe(
      `Ada approved Sam’s change to ${link} in *Production*. It’s live now.`,
    );
    expect(text('change_request.rejected', { requesterName: 'Sam', comment: 'Wait for <launch>' }, 'Ada')).toBe(
      `Ada rejected Sam’s change to ${link} in *Production*: “Wait for &lt;launch&gt;”`,
    );
    expect(text('change_request.cancelled', {})).toBe(`Sam withdrew their change to ${link} in *Production*`);
    expect(text('change_request.stale', { requesterName: 'Sam' }, 'Ada')).toBe(
      `Sam’s change to ${link} in *Production* wasn’t applied: Production changed after it was made. It needs to be submitted again.`,
    );
    expect(text('flag.disabled', { kill_switch: true })).toBe(`Sam turned ${link} off in *Production* without review (kill switch)`);
    expect(text('flag.disabled', {})).toBe(`Sam turned ${link} off in *Production*`);
  });
});
