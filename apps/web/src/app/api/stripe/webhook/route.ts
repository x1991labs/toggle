import { handleStripeWebhook } from '@/server/billing.ts';
import { readBody, route } from '@/server/http.ts';

export const POST = route(
  async (req) => {
    const rawBody = await readBody(req, 512 * 1024);
    return handleStripeWebhook(rawBody, req.headers.get('stripe-signature'));
  },
  { csrf: false },
);
