import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { GET as getAudit } from '../src/app/api/orgs/[org]/audit/route.ts';
import { POST as evaluateInDashboard } from '../src/app/api/orgs/[org]/projects/[project]/environments/[env]/evaluate/route.ts';
import { POST as createKey } from '../src/app/api/orgs/[org]/projects/[project]/environments/[env]/keys/route.ts';
import { GET as getFlags, POST as createFlag } from '../src/app/api/orgs/[org]/projects/[project]/flags/route.ts';
import {
  DELETE as archiveFlag,
  GET as getFlag,
  PATCH as patchFlag,
} from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/route.ts';
import { PUT as putFlagEnv } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/environments/[env]/route.ts';
import { POST as restoreFlag } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/restore/route.ts';
import { GET as getUsage } from '../src/app/api/orgs/[org]/usage/route.ts';
import { GET as sdkRuleset, OPTIONS as sdkRulesetPreflight } from '../src/app/api/v1/sdk/ruleset/route.ts';
import { POST as sdkTelemetry } from '../src/app/api/v1/sdk/telemetry/route.ts';
import { closeDb } from '../src/server/db.ts';
import { authedRequest, cookieForIdentity, ctx, resetDatabase } from './helpers.ts';

const base = 'http://localhost/api/orgs/acme/projects/default';
const flagCtx = (flag: string) => ctx({ org: 'acme', project: 'default', flag });

async function mintKey(cookie: string, kind: 'server' | 'client'): Promise<string> {
  const res = await createKey(
    authedRequest(`${base}/environments/development/keys`, cookie, {
      method: 'POST',
      body: JSON.stringify({ kind, label: `test ${kind}` }),
    }),
    ctx({ org: 'acme', project: 'default', env: 'development' }),
  );
  return ((await res.json()) as { secret: string }).secret;
}

function telemetry(secret: string, body: unknown): Request {
  return new Request('http://localhost/api/v1/sdk/telemetry', {
    method: 'POST',
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('API hardening', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterAll(async () => {
    await closeDb();
  });

  it('lets browsers call SDK endpoints from any origin', async () => {
    const admin = cookieForIdentity('admin');
    const secret = await mintKey(admin, 'client');

    const preflight = sdkRulesetPreflight();
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
    expect(preflight.headers.get('access-control-allow-headers')).toMatch(/Authorization/);

    const ok = await sdkRuleset(
      new Request('http://localhost/api/v1/sdk/ruleset', {
        headers: { authorization: `Bearer ${secret}`, origin: 'https://example.com' },
      }),
      ctx({}),
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get('access-control-allow-origin')).toBe('*');
    expect(ok.headers.get('access-control-expose-headers')).toMatch(/ETag/);

    // Errors carry the headers too, so the browser can read why it failed.
    const denied = await sdkRuleset(
      new Request('http://localhost/api/v1/sdk/ruleset', { headers: { authorization: 'Bearer tgl_cli_nope' } }),
      ctx({}),
    );
    expect(denied.status).toBe(401);
    expect(denied.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('only counts telemetry for real flags in the key’s own environment', async () => {
    const admin = cookieForIdentity('admin');
    const secret = await mintKey(admin, 'client');

    const wrongEnv = await sdkTelemetry(
      telemetry(secret, {
        environmentKey: 'production',
        rulesetVersion: 1,
        counts: [{ flagKey: 'new-onboarding', variationKey: 'on', count: 1 }],
      }),
      ctx({}),
    );
    expect(wrongEnv.status).toBe(400);

    const mixed = await sdkTelemetry(
      telemetry(secret, {
        environmentKey: 'development',
        rulesetVersion: 1,
        counts: [
          { flagKey: 'new-onboarding', variationKey: 'on', count: 9_999_999 },
          { flagKey: 'made-up', variationKey: 'on', count: 5 },
          { flagKey: 'new-onboarding', variationKey: 'nope', count: 5 },
        ],
      }),
      ctx({}),
    );
    expect(mixed.status).toBe(200);
    expect(await mixed.json()).toMatchObject({ accepted: 1, ignored: 2 });

    const usage = (await (await getUsage(authedRequest('http://localhost/api/orgs/acme/usage', admin), ctx({ org: 'acme' }))).json()) as {
      evaluations: number;
    };
    // A public browser key cannot inflate usage by millions in one flush.
    expect(usage.evaluations).toBe(100_000);
  });

  it('treats archived flags as gone until restored, and frees nothing by accident', async () => {
    const admin = cookieForIdentity('admin');
    const created = await createFlag(
      authedRequest(`${base}/flags`, admin, {
        method: 'POST',
        body: JSON.stringify({ key: 'old-banner', name: 'Old banner', valueType: 'boolean' }),
      }),
      ctx({ org: 'acme', project: 'default' }),
    );
    expect(created.status).toBe(201);

    const archived = await archiveFlag(authedRequest(`${base}/flags/old-banner`, admin, { method: 'DELETE' }), flagCtx('old-banner'));
    expect(archived.status).toBe(200);

    expect((await getFlag(authedRequest(`${base}/flags/old-banner`, admin), flagCtx('old-banner'))).status).toBe(404);
    expect(
      (
        await patchFlag(
          authedRequest(`${base}/flags/old-banner`, admin, { method: 'PATCH', body: JSON.stringify({ name: 'x' }) }),
          flagCtx('old-banner'),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await putFlagEnv(
          authedRequest(`${base}/flags/old-banner/environments/development`, admin, {
            method: 'PUT',
            body: JSON.stringify({ enabled: true }),
          }),
          ctx({ org: 'acme', project: 'default', flag: 'old-banner', env: 'development' }),
        )
      ).status,
    ).toBe(404);
    expect(
      (await archiveFlag(authedRequest(`${base}/flags/old-banner`, admin, { method: 'DELETE' }), flagCtx('old-banner'))).status,
    ).toBe(404);

    const recreate = await createFlag(
      authedRequest(`${base}/flags`, admin, {
        method: 'POST',
        body: JSON.stringify({ key: 'old-banner', name: 'Again', valueType: 'boolean' }),
      }),
      ctx({ org: 'acme', project: 'default' }),
    );
    expect(recreate.status).toBe(409);
    expect(((await recreate.json()) as { error: { message: string } }).error.message).toMatch(/archived/);

    const list = (await (await getFlags(authedRequest(`${base}/flags?archived=true`, admin), ctx({ org: 'acme', project: 'default' }))).json()) as {
      flags: Array<{ key: string }>;
    };
    expect(list.flags.map((f) => f.key)).toEqual(['old-banner']);

    const member = cookieForIdentity('member');
    expect(
      (await restoreFlag(authedRequest(`${base}/flags/old-banner/restore`, member, { method: 'POST' }), flagCtx('old-banner'))).status,
    ).toBe(403);
    const restored = await restoreFlag(authedRequest(`${base}/flags/old-banner/restore`, admin, { method: 'POST' }), flagCtx('old-banner'));
    expect(restored.status).toBe(200);
    expect((await getFlag(authedRequest(`${base}/flags/old-banner`, admin), flagCtx('old-banner'))).status).toBe(200);

    const history = (await (
      await getAudit(authedRequest('http://localhost/api/orgs/acme/audit?resourceType=flag&limit=5', admin), ctx({ org: 'acme' }))
    ).json()) as { events: Array<{ action: string }> };
    expect(history.events.map((e) => e.action)).toContain('flag.restored');
  });

  it('rejects a bad audit limit instead of failing', async () => {
    const admin = cookieForIdentity('admin');
    for (const limit of ['abc', '1.5', '0', '1000']) {
      const res = await getAudit(authedRequest(`http://localhost/api/orgs/acme/audit?limit=${limit}`, admin), ctx({ org: 'acme' }));
      expect(res.status).toBe(400);
    }
  });

  it('returns one flag’s history, including per-environment changes', async () => {
    const admin = cookieForIdentity('admin');
    await putFlagEnv(
      authedRequest(`${base}/flags/new-onboarding/environments/development`, admin, {
        method: 'PUT',
        body: JSON.stringify({ enabled: false }),
      }),
      ctx({ org: 'acme', project: 'default', flag: 'new-onboarding', env: 'development' }),
    );
    const detail = (await (await getFlag(authedRequest(`${base}/flags/new-onboarding`, admin), flagCtx('new-onboarding'))).json()) as {
      flag: { id: string };
    };
    const res = await getAudit(
      authedRequest(`http://localhost/api/orgs/acme/audit?resourceId=${detail.flag.id}`, admin),
      ctx({ org: 'acme' }),
    );
    const body = (await res.json()) as { events: Array<{ resource_id: string }> };
    expect(body.events.length).toBeGreaterThan(0);
    expect(body.events.every((e) => e.resource_id.startsWith(detail.flag.id))).toBe(true);
  });

  it('evaluates unsaved edits in the debugger without publishing them', async () => {
    const admin = cookieForIdentity('admin');
    const evaluate = (draft?: unknown) =>
      evaluateInDashboard(
        authedRequest(`${base}/environments/development/evaluate`, admin, {
          method: 'POST',
          body: JSON.stringify({ flagKey: 'new-onboarding', defaultValue: false, draft, context: { key: 'u1' } }),
        }),
        ctx({ org: 'acme', project: 'default', env: 'development' }),
      );

    const published = (await (await evaluate()).json()) as { result: { reason: string } };
    const withDraft = (await (await evaluate({ enabled: false })).json()) as { draft: boolean; result: { reason: string; value: unknown } };
    expect(withDraft.draft).toBe(true);
    expect(withDraft.result.reason).toBe('OFF');
    expect(withDraft.result.value).toBe(false);
    expect(published.result.reason).not.toBe('OFF');

    // Still published as before.
    expect(((await (await evaluate()).json()) as { result: { reason: string } }).result.reason).toBe(published.result.reason);

    const bad = await evaluate({ offVariation: 'nope' });
    expect(bad.status).toBe(400);
  });
});
