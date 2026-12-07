import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../../env.ts';
import { HttpError } from '../../errors.ts';
import type { BillingApi, ProviderSubscription } from './types.ts';

export const LIVE_KEY_MESSAGE = 'live keys are not permitted in this build';

export function assertKeyPermitted(key: string): void {
  if (key.startsWith('sk_test_') || key.startsWith('rk_test_')) return;
  if (config.stripe.allowLive) return;
  throw new Error(LIVE_KEY_MESSAGE);
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export function createStripeApi(secretKey: string, fetchImpl: FetchLike = fetch): BillingApi {
  assertKeyPermitted(secretKey);

  async function call<T>(
    method: 'GET' | 'POST',
    path: string,
    params?: Record<string, string>,
    idempotencyKey?: string,
  ): Promise<T> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${secretKey}`,
      'Stripe-Version': config.stripe.apiVersion,
    };
    let body: string | undefined;
    if (method === 'POST') {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(params ?? {}).toString();
      if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    }
    let res: Response;
    try {
      res = await fetchImpl(`${config.stripe.apiBase}${path}`, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new HttpError(502, 'billing_unavailable', 'The billing provider could not be reached');
    }
    const data = (await res.json().catch(() => ({}))) as { error?: { type?: string; code?: string } };
    if (!res.ok) {
      console.error(`[toggle] stripe ${method} failed: ${res.status} ${data.error?.type ?? ''}`);
      throw new HttpError(502, 'billing_unavailable', 'The billing provider rejected the request');
    }
    return data as T;
  }

  return {
    createCustomer: ({ email, name, orgId }) =>
      call('POST', '/v1/customers', { ...(email ? { email } : {}), name, 'metadata[org_id]': orgId }, `x1991-customer-${orgId}`),
    createCheckoutSession: (p) =>
      call('POST', '/v1/checkout/sessions', {
        mode: 'subscription',
        customer: p.customer,
        'line_items[0][price]': p.price,
        'line_items[0][quantity]': String(p.quantity),
        ...(p.meteredPrice ? { 'line_items[1][price]': p.meteredPrice } : {}),
        success_url: p.successUrl,
        cancel_url: p.cancelUrl,
        client_reference_id: p.orgId,
        'metadata[org_id]': p.orgId,
        'metadata[product]': p.product,
        'subscription_data[metadata][org_id]': p.orgId,
        'subscription_data[metadata][product]': p.product,
      }),
    createPortalSession: ({ customer, returnUrl }) =>
      call('POST', '/v1/billing_portal/sessions', { customer, return_url: returnUrl }),
    retrieveSubscription: (id) => call<ProviderSubscription>('GET', `/v1/subscriptions/${encodeURIComponent(id)}`),
    createMeterEvent: (e) =>
      call(
        'POST',
        '/v1/billing/meter_events',
        {
          event_name: e.eventName,
          'payload[stripe_customer_id]': e.customer,
          'payload[value]': String(Math.floor(e.value)),
          identifier: e.identifier,
          timestamp: String(Math.floor(e.timestamp)),
        },
        e.identifier,
      ),
  };
}

export const WEBHOOK_TOLERANCE_SECONDS = 300;

export interface StripeEvent {
  id: string;
  type: string;
  created: number;
  livemode?: boolean;
  data: { object: Record<string, unknown> };
}

const invalidSignature = (message: string) => new HttpError(400, 'invalid_signature', message);

export function verifyStripeWebhook(
  rawBody: Buffer,
  signatureHeader: string | null,
  secret: string,
  nowMs = Date.now(),
  toleranceSeconds = WEBHOOK_TOLERANCE_SECONDS,
): StripeEvent {
  if (!signatureHeader) throw invalidSignature('Missing signature');
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of signatureHeader.split(',')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === 't' && /^\d{1,12}$/.test(value)) timestamp = Number(value);
    else if (key === 'v1' && /^[0-9a-f]{64}$/i.test(value)) signatures.push(value.toLowerCase());
  }
  if (timestamp === null || signatures.length === 0) throw invalidSignature('Malformed signature header');
  const age = Math.abs(Math.floor(nowMs / 1000) - timestamp);
  if (age > toleranceSeconds) throw invalidSignature('Webhook timestamp out of tolerance');

  const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody.toString('utf8')}`).digest('hex');
  const expectedBuf = Buffer.from(expected, 'hex');
  const ok = signatures.some((sig) => timingSafeEqual(Buffer.from(sig, 'hex'), expectedBuf));
  if (!ok) throw invalidSignature('Invalid signature');

  try {
    return JSON.parse(rawBody.toString('utf8')) as StripeEvent;
  } catch {
    throw invalidSignature('Invalid JSON body');
  }
}
