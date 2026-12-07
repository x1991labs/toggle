import type { AuthContext } from './access.ts';
import { trackEvent } from './adapters/analytics/index.ts';
import { billingNotConfigured, billingStatus, getStripe, type ProviderSubscription } from './adapters/billing/index.ts';
import { verifyStripeWebhook, type StripeEvent } from './adapters/billing/stripe.ts';
import { recordAudit } from './audit.ts';
import { exec, maybeOne, one, tx } from './db.ts';
import { getPlanDefinitions, normalizePlan, type PlanId } from './entitlements.ts';
import { config, PRODUCT } from './env.ts';
import { badRequest, conflict, HttpError } from './errors.ts';

export async function getBillingOverview(orgId: string) {
  const sub = await maybeOne<{
    plan: string;
    status: string | null;
    seats: number | null;
    provider: string | null;
    provider_subscription_id: string | null;
    current_period_end: number | null;
    cancel_at_period_end: boolean;
  }>(
    `SELECT plan, status, seats, provider, provider_subscription_id, current_period_end, cancel_at_period_end
       FROM x1991.subscriptions
      WHERE org_id = $1 AND product = $2`,
    [orgId, PRODUCT],
  );

  const memberCount = await one<{ count: number }>(
    'SELECT count(*)::int AS count FROM x1991.memberships WHERE org_id = $1',
    [orgId],
  );

  return {
    status: billingStatus(),
    plans: Object.values(getPlanDefinitions()),
    subscription: {
      plan: normalizePlan(sub?.plan),
      status: sub?.status ?? 'active',
      seats: sub?.seats ?? Math.max(1, memberCount.count),
      cancelAtPeriodEnd: sub?.cancel_at_period_end ?? false,
      currentPeriodEnd: sub?.current_period_end ?? null,
    },
    memberCount: memberCount.count,
  };
}

export async function startCheckout(
  auth: AuthContext,
  input: { plan: 'free' | 'pro' | 'team'; seats?: number; returnOrigin: string },
) {
  const org = auth.org!;
  const status = billingStatus();
  if (!status.configured) throw billingNotConfigured(status);

  const now = Date.now();
  const memberCount = (await one<{ count: number }>('SELECT count(*)::int AS count FROM x1991.memberships WHERE org_id = $1', [org.id])).count;
  const seats = input.plan === 'team' ? Math.max(input.seats ?? 1, memberCount, 1) : 1;

  if (input.plan === 'pro' && memberCount > 1) {
    throw conflict(`Pro supports one user; your workspace currently has ${memberCount} members. Choose Team instead.`);
  }

  if (status.provider === 'local') {
    await exec(
      `INSERT INTO x1991.subscriptions (org_id, product, plan, status, seats, provider, current_period_end, cancel_at_period_end, last_event_at, created_at, updated_at)
       VALUES ($1, $2, $3, 'active', $4, 'local', $5, false, $6, $6, $6)
       ON CONFLICT (org_id, product)
       DO UPDATE SET plan = EXCLUDED.plan, status = 'active', seats = EXCLUDED.seats, provider = 'local', current_period_end = EXCLUDED.current_period_end, cancel_at_period_end = false, updated_at = EXCLUDED.updated_at`,
      [org.id, PRODUCT, input.plan, seats, now + 30 * 86_400_000, now],
    );
    await recordAudit({
      orgId: org.id,
      actorId: auth.user.id,
      actorEmail: auth.user.email,
      action: 'billing.plan_changed',
      resourceType: 'billing',
      resourceId: org.id,
      summary: `Switched workspace plan to ${input.plan} (local billing)`,
      after: { plan: input.plan, seats },
    });
    return { mode: 'local', url: `${input.returnOrigin}/app/settings?billing=updated&plan=${input.plan}` };
  }

  if (input.plan === 'free') {
    throw badRequest('Use the billing portal to cancel a paid subscription');
  }

  const price = input.plan === 'pro' ? config.stripe.pricePro : config.stripe.priceTeam;
  if (!price) throw billingNotConfigured({ provider: 'stripe', configured: false, reason: 'missing_price' });

  const stripe = getStripe();
  let customerRow = await maybeOne<{ provider_customer_id: string }>(
    `SELECT provider_customer_id FROM x1991.billing_customers WHERE org_id = $1 AND provider = 'stripe'`,
    [org.id],
  );
  if (!customerRow) {
    const customer = await stripe.createCustomer({
      email: auth.user.email || undefined,
      name: org.name,
      orgId: org.id,
    });
    await exec(
      `INSERT INTO x1991.billing_customers (org_id, provider, provider_customer_id, created_at)
       VALUES ($1, 'stripe', $2, $3)
       ON CONFLICT (org_id, provider) DO NOTHING`,
      [org.id, customer.id, now],
    );
    customerRow = { provider_customer_id: customer.id };
  }

  const session = await stripe.createCheckoutSession({
    customer: customerRow.provider_customer_id,
    price,
    quantity: seats,
    // Team also pays for evaluations above its allowance, through a metered price.
    ...(input.plan === 'team' && config.stripe.priceTeamEvaluations ? { meteredPrice: config.stripe.priceTeamEvaluations } : {}),
    orgId: org.id,
    product: PRODUCT,
    successUrl: `${input.returnOrigin}/app/settings?billing=success`,
    cancelUrl: `${input.returnOrigin}/app/settings?billing=cancelled`,
  });

  if (!session.url) throw new HttpError(502, 'billing_unavailable', 'Stripe did not return a checkout URL');
  return { mode: 'stripe', url: session.url };
}

export async function createBillingPortal(auth: AuthContext, returnOrigin: string) {
  const org = auth.org!;
  const status = billingStatus();
  if (!status.configured) throw billingNotConfigured(status);
  if (status.provider === 'local') {
    return { mode: 'local', url: `${returnOrigin}/app/settings` };
  }
  const customerRow = await maybeOne<{ provider_customer_id: string }>(
    `SELECT provider_customer_id FROM x1991.billing_customers WHERE org_id = $1 AND provider = 'stripe'`,
    [org.id],
  );
  if (!customerRow) {
    throw badRequest('No billing customer exists for this organisation yet');
  }
  const session = await getStripe().createPortalSession({
    customer: customerRow.provider_customer_id,
    returnUrl: `${returnOrigin}/app/settings`,
  });
  return { mode: 'stripe', url: session.url };
}

function planFromPriceId(priceId: string | undefined): PlanId {
  if (priceId && priceId === config.stripe.priceTeam) return 'team';
  if (priceId && priceId === config.stripe.pricePro) return 'pro';
  return 'free';
}

export async function handleStripeWebhook(rawBody: Buffer, signatureHeader: string | null): Promise<{ received: true; duplicate?: boolean }> {
  const secret = config.stripe.webhookSecret;
  if (!secret) throw billingNotConfigured({ provider: 'stripe', configured: false, reason: 'missing_webhook_secret' });

  const event: StripeEvent = verifyStripeWebhook(rawBody, signatureHeader, secret);
  if (event.livemode && !config.stripe.allowLive) {
    throw new HttpError(403, 'live_billing_disabled', 'Live Stripe webhook events are refused in this build');
  }

  const now = Date.now();
  const eventMs = event.created * 1000;

  return tx(async (q) => {
    const inserted = await q.query<{ event_id: string }>(
      `INSERT INTO x1991.webhook_events (provider, event_id, type, received_at)
       VALUES ('stripe', $1, $2, $3)
       ON CONFLICT (provider, event_id) DO NOTHING
       RETURNING event_id`,
      [event.id, event.type, now],
    );
    if (inserted.length === 0) {
      return { received: true, duplicate: true };
    }

    async function syncSubscription(sub: ProviderSubscription) {
      if (sub.metadata?.product && sub.metadata.product !== PRODUCT) {
        return;
      }
      const orgId = sub.metadata?.org_id;
      if (!orgId) return;

      // A Team subscription has two items, seats and metered evaluations, in no set order.
      const items = sub.items?.data ?? [];
      const item = items.find((i) => planFromPriceId(i.price?.id) !== 'free') ?? items[0];
      const plan: PlanId =
        event.type === 'customer.subscription.deleted' || sub.status === 'canceled'
          ? 'free'
          : planFromPriceId(item?.price?.id);
      const seats = item?.quantity ?? 1;
      const rawPeriodEnd = sub.current_period_end ?? item?.current_period_end;
      const periodEnd = rawPeriodEnd ? rawPeriodEnd * 1000 : null;

      await q.exec(
        `INSERT INTO x1991.subscriptions (org_id, product, plan, status, seats, provider, provider_subscription_id, current_period_end, cancel_at_period_end, last_event_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, 'stripe', $6, $7, $8, $9, $10, $10)
         ON CONFLICT (org_id, product)
         DO UPDATE SET plan = CASE WHEN x1991.subscriptions.last_event_at <= $9 THEN EXCLUDED.plan ELSE x1991.subscriptions.plan END,
                       status = CASE WHEN x1991.subscriptions.last_event_at <= $9 THEN EXCLUDED.status ELSE x1991.subscriptions.status END,
                       seats = CASE WHEN x1991.subscriptions.last_event_at <= $9 THEN EXCLUDED.seats ELSE x1991.subscriptions.seats END,
                       provider = 'stripe',
                       provider_subscription_id = EXCLUDED.provider_subscription_id,
                       current_period_end = EXCLUDED.current_period_end,
                       cancel_at_period_end = EXCLUDED.cancel_at_period_end,
                       last_event_at = greatest(x1991.subscriptions.last_event_at, $9),
                       updated_at = $10`,
        [orgId, PRODUCT, plan, sub.status, seats, sub.id, periodEnd, Boolean(sub.cancel_at_period_end), eventMs, now],
      );
      await trackEvent('billing.subscription_synced', orgId, {
        org_id: orgId,
        plan,
        status: sub.status,
        seats,
      });
    }

    if (
      event.type === 'customer.subscription.created' ||
      event.type === 'customer.subscription.updated' ||
      event.type === 'customer.subscription.deleted'
    ) {
      await syncSubscription(event.data.object as unknown as ProviderSubscription);
    } else if (event.type === 'checkout.session.completed') {
      const session = event.data.object as {
        mode?: string;
        customer?: string;
        subscription?: string;
        client_reference_id?: string;
        metadata?: Record<string, string>;
      };
      const orgId = session.metadata?.org_id ?? session.client_reference_id;
      const product = session.metadata?.product;
      if (product && product !== PRODUCT) {
        return { received: true };
      }
      if (orgId && typeof session.customer === 'string') {
        await q.exec(
          `INSERT INTO x1991.billing_customers (org_id, provider, provider_customer_id, created_at)
           VALUES ($1, 'stripe', $2, $3)
           ON CONFLICT (org_id, provider) DO NOTHING`,
          [orgId, session.customer, now],
        );
      }
      if (session.mode === 'subscription' && typeof session.subscription === 'string' && billingStatus().configured) {
        const sub = await getStripe().retrieveSubscription(session.subscription);
        if (!sub.metadata?.org_id && orgId) {
          sub.metadata = { ...sub.metadata, org_id: orgId, product: PRODUCT };
        }
        await syncSubscription(sub);
      }
    }

    return { received: true };
  });
}
