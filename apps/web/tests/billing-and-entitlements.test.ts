import { createHmac } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { POST as checkout } from '../src/app/api/orgs/[org]/billing/checkout/route.ts';
import { POST as createEnv } from '../src/app/api/orgs/[org]/projects/[project]/environments/route.ts';
import { POST as createProject } from '../src/app/api/orgs/[org]/projects/route.ts';
import { POST as stripeWebhook } from '../src/app/api/stripe/webhook/route.ts';
import { assertKeyPermitted, createStripeApi } from '../src/server/adapters/billing/stripe.ts';
import { closeDb, query } from '../src/server/db.ts';
import { authedRequest, cookieForIdentity, ctx, resetDatabase } from './helpers.ts';

describe('billing, entitlements & stripe webhook safety', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterAll(async () => {
    await closeDb();
  });

  it('enforces Free plan limits and lifts them after upgrading to Pro via local checkout', async () => {
    const adminCookie = cookieForIdentity('admin');

    // Free plan allows 1 project (starter 'default' already exists) -> 2nd project returns 402
    const blockedProj = await createProject(
      authedRequest('http://localhost/api/orgs/acme/projects', adminCookie, {
        method: 'POST',
        body: JSON.stringify({ name: 'Second App' }),
      }),
      ctx({ org: 'acme' }),
    );
    expect(blockedProj.status).toBe(402);

    // Free plan allows 2 environments -> 3rd env returns 402
    const blockedEnv = await createEnv(
      authedRequest('http://localhost/api/orgs/acme/projects/default/environments', adminCookie, {
        method: 'POST',
        body: JSON.stringify({ key: 'staging', name: 'Staging' }),
      }),
      ctx({ org: 'acme', project: 'default' }),
    );
    expect(blockedEnv.status).toBe(402);

    // Upgrade to Pro via local checkout
    const upg = await checkout(
      authedRequest('http://localhost/api/orgs/acme/billing/checkout', adminCookie, {
        method: 'POST',
        body: JSON.stringify({ plan: 'pro' }),
      }),
      ctx({ org: 'acme' }),
    );
    expect(upg.status).toBe(200);

    // Now creating a 2nd project and 3rd environment succeeds
    const okProj = await createProject(
      authedRequest('http://localhost/api/orgs/acme/projects', adminCookie, {
        method: 'POST',
        body: JSON.stringify({ name: 'Second App' }),
      }),
      ctx({ org: 'acme' }),
    );
    expect(okProj.status).toBe(200);

    const okEnv = await createEnv(
      authedRequest('http://localhost/api/orgs/acme/projects/default/environments', adminCookie, {
        method: 'POST',
        body: JSON.stringify({ key: 'staging', name: 'Staging' }),
      }),
      ctx({ org: 'acme', project: 'default' }),
    );
    expect(okEnv.status).toBe(200);
  });

  it('refuses sk_live_ Stripe keys unless TOGGLE_ALLOW_LIVE_BILLING=1 and verifies webhook idempotency', async () => {
    delete process.env.TOGGLE_ALLOW_LIVE_BILLING;
    expect(() => assertKeyPermitted('sk_test_123')).not.toThrow();
    expect(() => assertKeyPermitted('sk_live_123')).toThrow(/live keys are not permitted/);

    // Ensure org_dev_acme exists first
    const adminCookie = cookieForIdentity('admin');
    await createProject(
      authedRequest('http://localhost/api/orgs/acme/projects', adminCookie, {
        method: 'POST',
        body: JSON.stringify({ name: 'Should fail on free' }),
      }),
      ctx({ org: 'acme' }),
    );

    const webhookSecret = 'whsec_test_secret';
    process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;
    process.env.STRIPE_PRICE_TEAM = 'price_team_test';

    const payload = JSON.stringify({
      id: 'evt_toggle_1',
      type: 'customer.subscription.updated',
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      data: {
        object: {
          id: 'sub_1',
          customer: 'cus_1',
          status: 'active',
          current_period_end: Math.floor(Date.now() / 1000) + 86400,
          cancel_at_period_end: false,
          items: { data: [{ quantity: 3, price: { id: 'price_team_test' } }] },
          metadata: { org_id: 'org_dev_acme', product: 'toggle' },
        },
      },
    });
    const ts = Math.floor(Date.now() / 1000);
    const sig = createHmac('sha256', webhookSecret).update(`${ts}.${payload}`).digest('hex');

    const res1 = await stripeWebhook(
      new Request('http://localhost/api/stripe/webhook', {
        method: 'POST',
        headers: { 'stripe-signature': `t=${ts},v1=${sig}`, 'content-type': 'application/json' },
        body: payload,
      }),
      ctx({}),
    );
    expect(res1.status).toBe(200);
    expect(await res1.json()).toEqual({ received: true });

    const subs = await query<{ plan: string; seats: number }>(
      `SELECT plan, seats FROM x1991.subscriptions WHERE org_id = 'org_dev_acme' AND product = 'toggle'`,
    );
    expect(subs[0]).toEqual({ plan: 'team', seats: 3 });

    // Replay returns duplicate: true
    const res2 = await stripeWebhook(
      new Request('http://localhost/api/stripe/webhook', {
        method: 'POST',
        headers: { 'stripe-signature': `t=${ts},v1=${sig}`, 'content-type': 'application/json' },
        body: payload,
      }),
      ctx({}),
    );
    expect(res2.status).toBe(200);
    expect(await res2.json()).toEqual({ received: true, duplicate: true });
  });

  it('sends only documented Stripe params on checkout session creation', async () => {
    let capturedBody = '';
    const api = createStripeApi('sk_test_mock_key', async (_url, init) => {
      capturedBody = String(init.body ?? '');
      return new Response(JSON.stringify({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const session = await api.createCheckoutSession({
      customer: 'cus_123',
      price: 'price_pro_123',
      quantity: 1,
      orgId: 'org_123',
      product: 'toggle',
      successUrl: 'https://toggle.x1991labs.com/app/settings?billing=success',
      cancelUrl: 'https://toggle.x1991labs.com/app/settings?billing=cancelled',
    });

    expect(session.id).toBe('cs_test_1');
    const params = new URLSearchParams(capturedBody);
    expect(params.get('mode')).toBe('subscription');
    expect(params.get('customer')).toBe('cus_123');
    expect(params.get('line_items[0][price]')).toBe('price_pro_123');
    expect(params.has('integration_identifier')).toBe(false);
  });
});
