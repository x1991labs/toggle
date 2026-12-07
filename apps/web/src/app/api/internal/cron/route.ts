import { flushDueEmails } from '@/server/adapters/email/index.ts';
import { safeEqual } from '@/server/crypto.ts';
import { config } from '@/server/env.ts';
import { unauthorized } from '@/server/errors.ts';
import { bearer, route } from '@/server/http.ts';
import { internalToken } from '@/server/queue-protocol.ts';
import { runDueSchedules } from '@/server/schedules.ts';
import { query } from '@/server/db.ts';
import { retryDueDeliveries } from '@/server/integrations.ts';
import { reportUsageToStripe } from '@/server/usage-billing.ts';

export const POST = route(
  async (req) => {
    const token = bearer(req);
    const ok =
      (token && safeEqual(token, internalToken())) ||
      (token && config.cronSecret && safeEqual(token, config.cronSecret));
    if (!ok) throw unauthorized();

    const emails = await flushDueEmails();
    // Covers environments with no SDK traffic; SDK requests and page loads also run due changes.
    const schedules = await runDueSchedules({ limit: 50 });
    // Webhook retries otherwise wait for the next change in that workspace; quiet workspaces get them here.
    const orgs = await query<{ org_id: string }>(
      `SELECT DISTINCT org_id FROM toggle.integration_deliveries
        WHERE status = 'retrying' AND next_attempt_at <= $1
        LIMIT 50`,
      [Date.now()],
    );
    let webhookRetries = 0;
    for (const { org_id } of orgs) webhookRetries += await retryDueDeliveries(org_id, 20);
    // Team usage billing: send each closed day's evaluations to Stripe once.
    const usageReports = await reportUsageToStripe().catch((err: unknown) => {
      console.error('[toggle] usage reporting failed:', err instanceof Error ? err.message : err);
      return { error: true };
    });
    return { ok: true, emails, schedules, webhookRetries, usageReports };
  },
  { csrf: false },
);
