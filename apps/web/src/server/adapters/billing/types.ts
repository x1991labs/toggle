export interface ProviderSubscription {
  id: string;
  customer: string;
  status: string;
  current_period_end?: number;
  cancel_at_period_end?: boolean;
  items?: { data?: Array<{ quantity?: number; current_period_end?: number; price?: { id?: string } }> };
  metadata?: Record<string, string>;
}

export interface CheckoutParams {
  customer: string;
  price: string;
  quantity: number;
  /** A metered price added as a second line item, with no quantity (Team evaluations). */
  meteredPrice?: string;
  orgId: string;
  product: string;
  successUrl: string;
  cancelUrl: string;
}

export interface BillingApi {
  createCustomer(input: { email?: string; name: string; orgId: string }): Promise<{ id: string }>;
  createCheckoutSession(params: CheckoutParams): Promise<{ id: string; url: string | null }>;
  createPortalSession(input: { customer: string; returnUrl: string }): Promise<{ id: string; url: string }>;
  retrieveSubscription(id: string): Promise<ProviderSubscription>;
  /** Reports usage to a billing meter. Stripe drops a repeated `identifier`, so retries are safe. */
  createMeterEvent(input: MeterEventInput): Promise<{ identifier?: string }>;
}

export interface MeterEventInput {
  eventName: string;
  customer: string;
  value: number;
  identifier: string;
  /** Unix seconds; decides which billing period the usage lands in. */
  timestamp: number;
}

export interface BillingStatus {
  provider: 'stripe' | 'local' | 'none';
  configured: boolean;
  reason: string | null;
}
