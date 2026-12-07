import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getAudit } from '../src/app/api/orgs/[org]/audit/route.ts';
import { POST as resendRoute } from '../src/app/api/orgs/[org]/integrations/[integration]/deliveries/[delivery]/resend/route.ts';
import {
  DELETE as deleteIntegrationRoute,
  GET as getIntegrationRoute,
  PATCH as patchIntegrationRoute,
} from '../src/app/api/orgs/[org]/integrations/[integration]/route.ts';
import { POST as rollSecretRoute } from '../src/app/api/orgs/[org]/integrations/[integration]/secret/route.ts';
import { POST as testRoute } from '../src/app/api/orgs/[org]/integrations/[integration]/test/route.ts';
import { GET as listIntegrationsRoute, POST as createIntegrationRoute } from '../src/app/api/orgs/[org]/integrations/route.ts';
import {
  DELETE as deleteEnvRoute,
  GET as getEnvRoute,
  PATCH as patchEnvRoute,
} from '../src/app/api/orgs/[org]/projects/[project]/environments/[env]/route.ts';
import { GET as listKeysRoute } from '../src/app/api/orgs/[org]/projects/[project]/environments/[env]/keys/route.ts';
import { GET as listEnvsRoute, POST as createEnvRoute } from '../src/app/api/orgs/[org]/projects/[project]/environments/route.ts';
import { POST as createFlagRoute } from '../src/app/api/orgs/[org]/projects/[project]/flags/route.ts';
import { PUT as putFlagEnv } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/environments/[env]/route.ts';
import { POST as restoreProjectRoute } from '../src/app/api/orgs/[org]/projects/[project]/restore/route.ts';
import { DELETE as archiveProjectRoute, PATCH as patchProjectRoute } from '../src/app/api/orgs/[org]/projects/[project]/route.ts';
import { GET as listProjectsRoute, POST as createProjectRoute } from '../src/app/api/orgs/[org]/projects/route.ts';
import { drainBackgroundWork } from '../src/server/background.ts';
import { closeDb, exec, query } from '../src/server/db.ts';
import {
  AUTO_DISABLE_AFTER,
  formatSlackMessage,
  openSecret,
  retryDueDeliveries,
  RETRY_BACKOFF_MS,
  sealSecret,
  signatureHeader,
  verifySignatureHeader,
  type NotificationEvent,
} from '../src/server/integrations.ts';
import { isPrivateHost, webhookUrlProblem } from '../src/server/url-guard.ts';
import { authedRequest, cookieForIdentity, ctx, resetDatabase } from './helpers.ts';

const origin = 'http://localhost';
const orgCtx = ctx({ org: 'acme' });
const projectCtx = ctx({ org: 'acme', project: 'default' });
const admin = () => cookieForIdentity('admin');

interface Integration {
  id: string;
  kind: string;
  url: string;
  enabled: boolean;
  disabled_reason: string | null;
  consecutive_failures: number;
  events: string[];
}
interface Delivery {
  id: string;
  status: string;
  attempts: number;
  response_status: number | null;
  duration_ms: number | null;
  error: string | null;
  next_attempt_at: number | null;
  event_type: string;
  manual: boolean;
}

type FetchCall = { url: string; init: RequestInit };
let calls: FetchCall[] = [];
let respond: (call: FetchCall) => Response | Promise<Response> = () => new Response('ok', { status: 200 });

beforeEach(async () => {
  await drainBackgroundWork();
  await resetDatabase();
  calls = [];
  respond = () => new Response('ok', { status: 200 });
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const call = { url: String(input), init };
    calls.push(call);
    return respond(call);
  });
  // The starter workspace is created on the first authenticated request.
  await listProjectsRoute(authedRequest(`${origin}/api/orgs/acme/projects`, admin()), orgCtx);
});

afterEach(async () => {
  await drainBackgroundWork();
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await closeDb();
});

async function body<T>(res: Response | Promise<Response>): Promise<T> {
  return (await (await res).json()) as T;
}

async function createIntegration(input: Record<string, unknown>, cookie = admin()) {
  return createIntegrationRoute(
    authedRequest(`${origin}/api/orgs/acme/integrations`, cookie, { method: 'POST', body: JSON.stringify(input) }),
    orgCtx,
  );
}

async function createFlag(key: string) {
  const res = await createFlagRoute(
    authedRequest(`${origin}/api/orgs/acme/projects/default/flags`, admin(), {
      method: 'POST',
      body: JSON.stringify({ key, name: key, valueType: 'boolean' }),
    }),
    projectCtx,
  );
  expect(res.ok).toBe(true);
}

async function setFlag(key: string, env: string, enabled: boolean) {
  const res = await putFlagEnv(
    authedRequest(`${origin}/api/orgs/acme/projects/default/flags/${key}/environments/${env}`, admin(), {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    }),
    ctx({ org: 'acme', project: 'default', flag: key, env }),
  );
  expect(res.status).toBe(200);
}

async function deliveriesFor(id: string): Promise<Delivery[]> {
  const res = await getIntegrationRoute(
    authedRequest(`${origin}/api/orgs/acme/integrations/${id}`, admin()),
    ctx({ org: 'acme', integration: id }),
  );
  expect(res.status).toBe(200);
  return (await body<{ deliveries: Delivery[] }>(res)).deliveries;
}

async function integration(id: string): Promise<Integration> {
  const res = await getIntegrationRoute(
    authedRequest(`${origin}/api/orgs/acme/integrations/${id}`, admin()),
    ctx({ org: 'acme', integration: id }),
  );
  return (await body<{ integration: Integration }>(res)).integration;
}

describe('webhooks', () => {
  it('signs deliveries Stripe-style and sends the documented payload', async () => {
    const created = await createIntegration({
      kind: 'webhook',
      url: 'https://hooks.example.com/toggle',
      description: 'Deploy bot',
      events: ['flags'],
    });
    expect(created.status).toBe(200);
    const { integration: hook, secret } = await body<{ integration: Integration; secret: string }>(created);
    expect(secret).toMatch(/^whsec_[0-9a-f]{48}$/);
    // The secret is only shown once and never stored in plain text.
    const stored = await query<{ secret_enc: string }>('SELECT secret_enc FROM toggle.integrations WHERE id = $1', [hook.id]);
    expect(stored[0]!.secret_enc).not.toContain(secret);
    expect(JSON.stringify(await integration(hook.id))).not.toContain(secret);

    await createFlag('new-checkout');
    await drainBackgroundWork();
    await setFlag('new-checkout', 'production', true);
    await drainBackgroundWork();

    const sent = calls.filter((c) => c.url === 'https://hooks.example.com/toggle');
    // flag.created and flag.enabled; nothing else in the filter
    expect(sent.map((c) => JSON.parse(String(c.init.body)).type)).toEqual(['flag.created', 'flag.enabled']);

    const call = sent[1]!;
    const headers = new Headers(call.init.headers);
    const signature = headers.get('x-toggle-signature')!;
    expect(signature).toMatch(/^t=\d{10},v1=[0-9a-f]{64}$/);
    const raw = String(call.init.body);
    expect(verifySignatureHeader(secret, raw, signature)).toBe(true);
    expect(verifySignatureHeader(secret, `${raw} `, signature)).toBe(false);
    expect(verifySignatureHeader('whsec_wrong', raw, signature)).toBe(false);
    expect(headers.get('x-toggle-event')).toBe('flag.enabled');
    expect(headers.get('content-type')).toBe('application/json');
    expect(call.init.redirect).toBe('manual');

    const payload = JSON.parse(raw) as NotificationEvent;
    expect(payload).toMatchObject({
      type: 'flag.enabled',
      org: { id: 'org_dev_acme', slug: 'acme' },
      project: { slug: 'default' },
      environment: { key: 'production', name: 'Production' },
      actor: { email: 'ada.admin@acme.example' },
      resource: { type: 'flag_config', key: 'new-checkout' },
    });
    expect(payload.id).toMatch(/^aud_/);
    expect(new Date(payload.createdAt).toISOString()).toBe(payload.createdAt);
    expect(payload.before).toMatchObject({ enabled: false });
    expect(payload.after).toMatchObject({ enabled: true });

    const deliveries = await deliveriesFor(hook.id);
    expect(deliveries).toHaveLength(2);
    expect(deliveries[0]).toMatchObject({ status: 'succeeded', attempts: 1, response_status: 200, event_type: 'flag.enabled' });
    expect(typeof deliveries[0]!.duration_ms).toBe('number');
    expect((await integration(hook.id)).consecutive_failures).toBe(0);
  });

  it('matches the documented signature format exactly', () => {
    const header = signatureHeader('whsec_test', '{"a":1}', 1_700_000_000);
    // echo -n '1700000000.{"a":1}' | openssl dgst -sha256 -hmac whsec_test
    expect(header).toBe('t=1700000000,v1=38877139021993b830af32feea6e18a8da83eb2f6e49ee50bd9e4cf4ca4d3789');
    expect(verifySignatureHeader('whsec_test', '{"a":1}', header, { nowSeconds: 1_700_000_100 })).toBe(true);
    // Too old: outside the 5 minute tolerance
    expect(verifySignatureHeader('whsec_test', '{"a":1}', header, { nowSeconds: 1_700_000_400 })).toBe(false);
    expect(openSecret(sealSecret('whsec_round_trip'))).toBe('whsec_round_trip');
  });

  it('filters by event group and project, and never sends integration changes', async () => {
    const hook = (
      await body<{ integration: Integration }>(
        createIntegration({ kind: 'webhook', url: 'https://hooks.example.com/envs', events: ['environments'] }),
      )
    ).integration;
    await createFlag('quiet-flag');
    await drainBackgroundWork();
    expect(calls).toHaveLength(0);

    await exec(`UPDATE x1991.subscriptions SET plan = 'pro' WHERE org_id = 'org_dev_acme' AND product = 'toggle'`);
    const env = await createEnvRoute(
      authedRequest(`${origin}/api/orgs/acme/projects/default/environments`, admin(), {
        method: 'POST',
        body: JSON.stringify({ key: 'staging', name: 'Staging' }),
      }),
      projectCtx,
    );
    expect(env.status).toBe(200);
    await drainBackgroundWork();
    expect(calls.map((c) => JSON.parse(String(c.init.body)).type)).toEqual(['environment.created']);

    // Scoped to another project: changes in "default" are not sent.
    const other = await body<{ project: { id: string } }>(
      createProjectRoute(
        authedRequest(`${origin}/api/orgs/acme/projects`, admin(), {
          method: 'POST',
          body: JSON.stringify({ name: 'Mobile' }),
        }),
        orgCtx,
      ),
    );
    await drainBackgroundWork();
    calls = [];
    const patched = await patchIntegrationRoute(
      authedRequest(`${origin}/api/orgs/acme/integrations/${hook.id}`, admin(), {
        method: 'PATCH',
        body: JSON.stringify({ events: ['all'], projectId: other.project.id }),
      }),
      ctx({ org: 'acme', integration: hook.id }),
    );
    expect(patched.status).toBe(200);
    await createFlag('elsewhere');
    await drainBackgroundWork();
    expect(calls).toHaveLength(0);
  });

  it('retries failed deliveries with backoff up to five attempts', async () => {
    const { integration: hook } = await body<{ integration: Integration }>(
      createIntegration({ kind: 'webhook', url: 'https://hooks.example.com/flaky' }),
    );
    respond = () => new Response('nope', { status: 503 });
    await createFlag('flaky-flag');
    await drainBackgroundWork();

    let [delivery] = await deliveriesFor(hook.id);
    expect(delivery).toMatchObject({ status: 'retrying', attempts: 1, response_status: 503 });
    expect(delivery!.error).toMatch(/503/);
    const firstWait = delivery!.next_attempt_at! - Date.now();
    expect(firstWait).toBeGreaterThan(RETRY_BACKOFF_MS[0] - 5_000);
    expect(firstWait).toBeLessThanOrEqual(RETRY_BACKOFF_MS[0]);

    // Not due yet: nothing is sent.
    calls = [];
    expect(await retryDueDeliveries('org_dev_acme')).toBe(0);
    expect(calls).toHaveLength(0);

    for (let attempt = 2; attempt <= 5; attempt++) {
      await exec('UPDATE toggle.integration_deliveries SET next_attempt_at = $2 WHERE id = $1', [delivery!.id, Date.now() - 1]);
      expect(await retryDueDeliveries('org_dev_acme')).toBe(1);
      [delivery] = await deliveriesFor(hook.id);
      expect(delivery!.attempts).toBe(attempt);
      if (attempt < 5) {
        expect(delivery!.status).toBe('retrying');
        const wait = delivery!.next_attempt_at! - Date.now();
        expect(wait).toBeGreaterThan(RETRY_BACKOFF_MS[attempt - 1]! - 5_000);
      }
    }
    expect(delivery).toMatchObject({ status: 'failed', attempts: 5, next_attempt_at: null });
    // The same bytes went out every time, each freshly signed.
    const bodies = new Set(calls.map((c) => String(c.init.body)));
    expect(bodies.size).toBe(1);

    // Resend creates a new delivery and sends it now.
    respond = () => new Response('ok', { status: 200 });
    const resent = await body<{ delivery: Delivery }>(
      resendRoute(
        authedRequest(`${origin}/api/orgs/acme/integrations/${hook.id}/deliveries/${delivery!.id}/resend`, admin(), {
          method: 'POST',
        }),
        ctx({ org: 'acme', integration: hook.id, delivery: delivery!.id }),
      ),
    );
    expect(resent.delivery).toMatchObject({ status: 'succeeded', manual: true, event_type: 'flag.created' });
    expect((await integration(hook.id)).consecutive_failures).toBe(0);
  });

  it('turns an endpoint off after 20 failures in a row and reports why', async () => {
    const { integration: hook } = await body<{ integration: Integration }>(
      createIntegration({ kind: 'webhook', url: 'https://hooks.example.com/down' }),
    );
    respond = () => {
      throw new TypeError('fetch failed');
    };
    for (let i = 0; i < AUTO_DISABLE_AFTER; i++) {
      const res = await testRoute(
        authedRequest(`${origin}/api/orgs/acme/integrations/${hook.id}/test`, admin(), { method: 'POST' }),
        ctx({ org: 'acme', integration: hook.id }),
      );
      const { delivery } = await body<{ delivery: Delivery }>(res);
      expect(delivery.status).toBe('failed');
      expect(delivery.error).toMatch(/Could not connect/);
    }
    const disabled = await integration(hook.id);
    expect(disabled).toMatchObject({ enabled: false, disabled_reason: 'failures', consecutive_failures: AUTO_DISABLE_AFTER });

    // Disabled endpoints get nothing.
    calls = [];
    await createFlag('after-disable');
    await drainBackgroundWork();
    expect(calls).toHaveLength(0);

    // Turning it back on clears the failure count.
    const res = await patchIntegrationRoute(
      authedRequest(`${origin}/api/orgs/acme/integrations/${hook.id}`, admin(), {
        method: 'PATCH',
        body: JSON.stringify({ enabled: true }),
      }),
      ctx({ org: 'acme', integration: hook.id }),
    );
    expect((await body<{ integration: Integration }>(res)).integration).toMatchObject({
      enabled: true,
      disabled_reason: null,
      consecutive_failures: 0,
    });
  });

  it('treats a slow endpoint as a failure after 5 seconds', async () => {
    const { integration: hook } = await body<{ integration: Integration }>(
      createIntegration({ kind: 'webhook', url: 'https://hooks.example.com/slow' }),
    );
    respond = () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    };
    const { delivery } = await body<{ delivery: Delivery }>(
      testRoute(
        authedRequest(`${origin}/api/orgs/acme/integrations/${hook.id}/test`, admin(), { method: 'POST' }),
        ctx({ org: 'acme', integration: hook.id }),
      ),
    );
    expect(delivery).toMatchObject({ status: 'failed', error: 'No answer within 5 seconds.' });
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('rolls the signing secret, deletes, and is admin only', async () => {
    const { integration: hook, secret } = await body<{ integration: Integration; secret: string }>(
      createIntegration({ kind: 'webhook', url: 'https://hooks.example.com/roll' }),
    );
    const rolled = await body<{ secret: string }>(
      rollSecretRoute(
        authedRequest(`${origin}/api/orgs/acme/integrations/${hook.id}/secret`, admin(), { method: 'POST' }),
        ctx({ org: 'acme', integration: hook.id }),
      ),
    );
    expect(rolled.secret).not.toBe(secret);
    await testRoute(
      authedRequest(`${origin}/api/orgs/acme/integrations/${hook.id}/test`, admin(), { method: 'POST' }),
      ctx({ org: 'acme', integration: hook.id }),
    );
    const sig = new Headers(calls[0]!.init.headers).get('x-toggle-signature')!;
    expect(verifySignatureHeader(rolled.secret, String(calls[0]!.init.body), sig)).toBe(true);
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ type: 'integration.test', org: { slug: 'acme' } });

    for (const who of ['member', 'viewer'] as const) {
      const cookie = cookieForIdentity(who);
      expect((await listIntegrationsRoute(authedRequest(`${origin}/api/orgs/acme/integrations`, cookie), orgCtx)).status).toBe(403);
      expect((await createIntegration({ kind: 'webhook', url: 'https://hooks.example.com/x' }, cookie)).status).toBe(403);
    }
    const outsider = cookieForIdentity('outsider');
    expect(
      (
        await getIntegrationRoute(
          authedRequest(`${origin}/api/orgs/acme/integrations/${hook.id}`, outsider),
          ctx({ org: 'acme', integration: hook.id }),
        )
      ).status,
    ).toBe(404);

    const del = await deleteIntegrationRoute(
      authedRequest(`${origin}/api/orgs/acme/integrations/${hook.id}`, admin(), { method: 'DELETE' }),
      ctx({ org: 'acme', integration: hook.id }),
    );
    expect(del.status).toBe(200);
    const list = await body<{ integrations: Integration[] }>(
      listIntegrationsRoute(authedRequest(`${origin}/api/orgs/acme/integrations`, admin()), orgCtx),
    );
    expect(list.integrations).toHaveLength(0);
    expect(await query('SELECT id FROM toggle.integration_deliveries')).toHaveLength(0);
  });
});

describe('Slack', () => {
  const event: NotificationEvent = {
    id: 'aud_1',
    type: 'flag.enabled',
    createdAt: '2026-12-06T10:00:00.000Z',
    org: { id: 'org_1', slug: 'acme', name: 'Acme' },
    project: { id: 'prj_1', slug: 'web', name: 'Storefront web' },
    environment: { id: 'env_1', key: 'production', name: 'Production' },
    actor: { email: 'maya@acme.example' },
    summary: 'Enabled flag "new-checkout" in production',
    resource: { type: 'flag_config', id: 'flg_1', key: 'new-checkout' },
  };

  it('writes readable messages with a link to the flag', () => {
    const msg = formatSlackMessage(event, { actorName: 'Maya', appUrl: 'https://toggle.example' });
    expect(msg.text).toBe(
      'Maya turned *<https://toggle.example/app/projects/web/flags/new-checkout|new-checkout>* on in *Production*',
    );
    expect(msg.blocks[1]).toEqual({ type: 'context', elements: [{ type: 'mrkdwn', text: 'Storefront web · Acme' }] });

    expect(formatSlackMessage({ ...event, type: 'flag.disabled' }, { actorName: 'Maya', appUrl: 'https://t.example' }).text).toBe(
      'Maya turned *<https://t.example/app/projects/web/flags/new-checkout|new-checkout>* off in *Production*',
    );
    expect(
      formatSlackMessage({ ...event, type: 'flag_config.updated' }, { actorName: 'Maya', appUrl: 'https://t.example' }).text,
    ).toBe('Maya changed targeting for *<https://t.example/app/projects/web/flags/new-checkout|new-checkout>* in *Production*');
    expect(
      formatSlackMessage(
        { ...event, type: 'segment.updated', resource: { type: 'segment', id: 'seg_1', key: 'beta-users' } },
        { actorName: 'Maya' },
      ).text,
    ).toBe('Maya updated segment *beta-users* in *Production*');
    // Anything typed by people is escaped for Slack.
    expect(formatSlackMessage({ ...event, type: 'member.role_updated', summary: 'Made <@here> & co admin' }, { actorName: 'A<b>' }).text).toBe(
      'A&lt;b&gt;: Made &lt;@here&gt; &amp; co admin',
    );
  });

  it('posts to the Slack incoming webhook when a flag changes', async () => {
    const hookUrl = 'https://hooks.slack.com/services/T0001/B0002/abcdefghijklmnop';
    const created = await createIntegration({ kind: 'slack', url: hookUrl, description: '#releases', events: ['flags'] });
    expect(created.status).toBe(200);
    const { integration: slack, secret } = await body<{ integration: Integration; secret?: string }>(created);
    expect(secret).toBeUndefined();
    expect(slack.url).toBe('hooks.slack.com/services/T0001/…/…mnop');

    await createFlag('new-checkout');
    await setFlag('new-checkout', 'production', true);
    await drainBackgroundWork();

    const posted = calls.filter((c) => c.url === hookUrl).map((c) => JSON.parse(String(c.init.body)) as { text: string });
    expect(posted).toHaveLength(2);
    expect(posted[1]!.text).toMatch(/^Ada Admin turned \*<http[^|]+\/app\/projects\/default\/flags\/new-checkout\|new-checkout>\* on in \*Production\*$/);
    expect(new Headers(calls[0]!.init.headers).get('x-toggle-signature')).toBeNull();

    const bad = await createIntegration({ kind: 'slack', url: 'https://example.com/services/T/B/C' });
    expect(bad.status).toBe(400);
    expect((await body<{ error: { message: string } }>(bad)).error.message).toMatch(/Slack incoming webhook/);
  });
});

describe('outgoing URL guard', () => {
  it('rejects private, local and non-https targets in production', () => {
    const production = { production: true };
    for (const url of [
      'http://example.com/hook',
      'ftp://example.com/hook',
      'https://localhost/hook',
      'https://api.localhost/hook',
      'https://127.0.0.1/hook',
      'https://2130706433/hook',
      'https://0x7f.1/hook',
      'https://10.1.2.3/hook',
      'https://172.20.0.1/hook',
      'https://192.168.1.10/hook',
      'https://169.254.169.254/latest/meta-data',
      'https://100.64.0.1/hook',
      'https://0.0.0.0/hook',
      'https://[::1]/hook',
      'https://[::ffff:127.0.0.1]/hook',
      'https://[fd00::1]/hook',
      'https://[fe80::1]/hook',
      'https://metadata.google.internal/hook',
      'https://printer.local/hook',
      'https://intranet/hook',
      'https://user:pass@example.com/hook',
      'not a url',
    ]) {
      expect(webhookUrlProblem(url, production), url).not.toBeNull();
    }
    for (const url of ['https://example.com/hook', 'https://hooks.example.com:8443/toggle?x=1', 'https://8.8.8.8/hook', 'https://[2606:4700::1111]/hook']) {
      expect(webhookUrlProblem(url, production), url).toBeNull();
    }
    expect(isPrivateHost('[::ffff:a00:1]')).toBe(true);
  });

  it('allows plain http to localhost only during development', () => {
    expect(webhookUrlProblem('http://localhost:4000/hook', { production: false })).toBeNull();
    expect(webhookUrlProblem('http://127.0.0.1:4000/hook', { production: false })).toBeNull();
    expect(webhookUrlProblem('http://example.com/hook', { production: false })).not.toBeNull();
    expect(webhookUrlProblem('http://localhost:4000/hook', { production: true })).not.toBeNull();
  });

  it('refuses bad URLs when creating an integration', async () => {
    const res = await createIntegration({ kind: 'webhook', url: 'http://example.com/hook' });
    expect(res.status).toBe(400);
    expect((await body<{ error: { message: string } }>(res)).error.message).toMatch(/https/);
  });
});

describe('projects', () => {
  it('lists archived projects and restores them within plan limits', async () => {
    // Free allows one active project, so the only project cannot be archived.
    const lone = await archiveProjectRoute(
      authedRequest(`${origin}/api/orgs/acme/projects/default`, admin(), { method: 'DELETE' }),
      projectCtx,
    );
    expect(lone.status).toBe(409);

    await exec(`UPDATE x1991.subscriptions SET plan = 'pro' WHERE org_id = 'org_dev_acme' AND product = 'toggle'`);
    const mobile = await body<{ project: { id: string; slug: string } }>(
      createProjectRoute(
        authedRequest(`${origin}/api/orgs/acme/projects`, admin(), { method: 'POST', body: JSON.stringify({ name: 'Mobile' }) }),
        orgCtx,
      ),
    );

    // Members cannot archive or rename.
    const asMember = await archiveProjectRoute(
      authedRequest(`${origin}/api/orgs/acme/projects/mobile`, cookieForIdentity('member'), { method: 'DELETE' }),
      ctx({ org: 'acme', project: 'mobile' }),
    );
    expect(asMember.status).toBe(403);

    const renamed = await patchProjectRoute(
      authedRequest(`${origin}/api/orgs/acme/projects/mobile`, admin(), { method: 'PATCH', body: JSON.stringify({ name: 'Mobile apps' }) }),
      ctx({ org: 'acme', project: 'mobile' }),
    );
    expect((await body<{ project: { name: string } }>(renamed)).project.name).toBe('Mobile apps');

    expect(
      (
        await archiveProjectRoute(
          authedRequest(`${origin}/api/orgs/acme/projects/mobile`, admin(), { method: 'DELETE' }),
          ctx({ org: 'acme', project: 'mobile' }),
        )
      ).status,
    ).toBe(200);

    const active = await body<{ projects: Array<{ slug: string }> }>(
      listProjectsRoute(authedRequest(`${origin}/api/orgs/acme/projects`, admin()), orgCtx),
    );
    expect(active.projects.map((p) => p.slug)).toEqual(['default']);
    const archived = await body<{ projects: Array<{ slug: string; archived_at: number }> }>(
      listProjectsRoute(authedRequest(`${origin}/api/orgs/acme/projects?archived=true`, admin()), orgCtx),
    );
    expect(archived.projects.map((p) => p.slug)).toEqual(['mobile']);
    expect(archived.projects[0]!.archived_at).toBeGreaterThan(0);

    // Back on Free, restoring would make two active projects.
    await exec(`UPDATE x1991.subscriptions SET plan = 'free' WHERE org_id = 'org_dev_acme' AND product = 'toggle'`);
    const blocked = await restoreProjectRoute(
      authedRequest(`${origin}/api/orgs/acme/projects/mobile/restore`, admin(), { method: 'POST' }),
      ctx({ org: 'acme', project: 'mobile' }),
    );
    expect(blocked.status).toBe(402);
    expect((await body<{ error: { message: string } }>(blocked)).error.message).toMatch(/Archive one or upgrade/);

    await exec(`UPDATE x1991.subscriptions SET plan = 'pro' WHERE org_id = 'org_dev_acme' AND product = 'toggle'`);
    expect(
      (
        await restoreProjectRoute(
          authedRequest(`${origin}/api/orgs/acme/projects/mobile/restore`, cookieForIdentity('member'), { method: 'POST' }),
          ctx({ org: 'acme', project: 'mobile' }),
        )
      ).status,
    ).toBe(403);
    const restored = await restoreProjectRoute(
      authedRequest(`${origin}/api/orgs/acme/projects/${mobile.project.id}/restore`, admin(), { method: 'POST' }),
      ctx({ org: 'acme', project: mobile.project.id }),
    );
    expect(restored.status).toBe(200);
    expect((await body<{ project: { archived_at: number | null } }>(restored)).project.archived_at).toBeNull();

    // Restoring something that is not archived is a 404.
    expect(
      (
        await restoreProjectRoute(
          authedRequest(`${origin}/api/orgs/acme/projects/mobile/restore`, admin(), { method: 'POST' }),
          ctx({ org: 'acme', project: 'mobile' }),
        )
      ).status,
    ).toBe(404);
  });
});

describe('environments', () => {
  const envCtx = (env: string) => ctx({ org: 'acme', project: 'default', env });
  const del = (env: string, cookie: string, confirm?: string) =>
    deleteEnvRoute(
      authedRequest(`${origin}/api/orgs/acme/projects/default/environments/${env}`, cookie, {
        method: 'DELETE',
        ...(confirm !== undefined ? { body: JSON.stringify({ confirm }) } : {}),
      }),
      envCtx(env),
    );

  it('renames, guards deletes, and removes keys and configs with the environment', async () => {
    const renamed = await patchEnvRoute(
      authedRequest(`${origin}/api/orgs/acme/projects/default/environments/development`, admin(), {
        method: 'PATCH',
        body: JSON.stringify({ name: 'Dev' }),
      }),
      envCtx('development'),
    );
    expect((await body<{ environment: { name: string; signing_public_key: unknown } }>(renamed)).environment).toMatchObject({
      name: 'Dev',
    });

    const listed = await body<{ environments: Array<Record<string, unknown>> }>(
      listEnvsRoute(authedRequest(`${origin}/api/orgs/acme/projects/default/environments`, admin()), projectCtx),
    );
    // Public fields only, and the signing key field exists whether or not it is set yet.
    expect(Object.keys(listed.environments[0]!)).toContain('signing_public_key');
    expect(Object.keys(listed.environments[0]!).some((k) => /private|secret/.test(k))).toBe(false);
    const one = await body<{ environment: Record<string, unknown> }>(
      getEnvRoute(authedRequest(`${origin}/api/orgs/acme/projects/default/environments/production`, admin()), envCtx('production')),
    );
    expect(one.environment).toHaveProperty('signing_public_key');

    expect((await del('development', cookieForIdentity('member'))).status).toBe(403);

    // Production needs its key typed.
    const unconfirmed = await del('production', admin());
    expect(unconfirmed.status).toBe(400);
    expect((await body<{ error: { message: string } }>(unconfirmed)).error.message).toMatch(/Type the environment key "production"/);
    expect((await del('production', admin(), 'Production')).status).toBe(400);

    const prodId = (listed.environments.find((e) => e.key === 'production') as { id: string }).id;
    const keysBefore = await query('SELECT id FROM toggle.sdk_keys WHERE environment_id = $1', [prodId]);
    expect(keysBefore.length).toBeGreaterThan(0);

    const deleted = await del('production', admin(), 'production');
    expect(deleted.status).toBe(200);
    expect(await body<{ removedKeys: number }>(deleted)).toMatchObject({ deleted: true, removedKeys: keysBefore.length });
    expect(await query('SELECT id FROM toggle.sdk_keys WHERE environment_id = $1', [prodId])).toHaveLength(0);
    expect(await query('SELECT flag_id FROM toggle.flag_configs WHERE environment_id = $1', [prodId])).toHaveLength(0);
    expect(
      (await listKeysRoute(authedRequest(`${origin}/api/orgs/acme/projects/default/environments/production/keys`, admin()), envCtx('production')))
        .status,
    ).toBe(404);

    // The last environment stays.
    const last = await del('development', admin());
    expect(last.status).toBe(409);
    expect((await body<{ error: { message: string } }>(last)).error.message).toMatch(/at least one environment/);

    const audit = await body<{ events: Array<{ action: string; summary: string; before_json: Record<string, unknown> }> }>(
      getAudit(authedRequest(`${origin}/api/orgs/acme/audit?resourceType=environment`, admin()), orgCtx),
    );
    expect(audit.events[0]!.action).toBe('environment.deleted');
    expect(audit.events[0]!.summary).toMatch(/Deleted environment "Production" \(production\)/);
    expect(audit.events.find((e) => e.action === 'environment.updated')!.summary).toBe(
      'Renamed environment "Development" to "Dev" (development)',
    );
  });

  it('deletes a non-production environment without typing its key', async () => {
    await exec(`UPDATE x1991.subscriptions SET plan = 'pro' WHERE org_id = 'org_dev_acme' AND product = 'toggle'`);
    await createEnvRoute(
      authedRequest(`${origin}/api/orgs/acme/projects/default/environments`, admin(), {
        method: 'POST',
        body: JSON.stringify({ key: 'staging', name: 'Staging' }),
      }),
      projectCtx,
    );
    expect((await del('staging', admin())).status).toBe(200);
  });
});

describe('audit log', () => {
  it('pages with the before cursor and filters by actor', async () => {
    for (let i = 0; i < 5; i++) {
      await createFlag(`paged-${i}`);
      await new Promise((r) => setTimeout(r, 2));
    }
    const first = await body<{ events: Array<{ id: string; created_at: number }>; nextBefore: number | null }>(
      getAudit(authedRequest(`${origin}/api/orgs/acme/audit?resourceType=flag&limit=2`, admin()), orgCtx),
    );
    expect(first.events).toHaveLength(2);
    expect(first.nextBefore).toBe(first.events[1]!.created_at);

    const seen = new Set(first.events.map((e) => e.id));
    let before = first.nextBefore;
    while (before) {
      const page = await body<{ events: Array<{ id: string; created_at: number }>; nextBefore: number | null }>(
        getAudit(authedRequest(`${origin}/api/orgs/acme/audit?resourceType=flag&limit=2&before=${before}`, admin()), orgCtx),
      );
      for (const e of page.events) {
        expect(seen.has(e.id)).toBe(false);
        seen.add(e.id);
      }
      before = page.nextBefore;
    }
    // The starter flag is seeded without an audit entry, so only the five created here.
    expect(seen.size).toBe(5);

    const { listAuditEvents } = await import('../src/server/audit.ts');
    expect(await listAuditEvents('org_dev_acme', { actorId: 'user_dev_member' })).toHaveLength(0);
    const mine = await listAuditEvents('org_dev_acme', { actorId: 'user_dev_admin', resourceType: 'flag' });
    expect(mine.length).toBe(5);
  });
});
