import { safeEqual } from '@/server/crypto.ts';
import { config } from '@/server/env.ts';
import { unauthorized } from '@/server/errors.ts';
import { bearer, route } from '@/server/http.ts';
import { internalToken } from '@/server/queue-protocol.ts';
import { runDueSchedules } from '@/server/schedules.ts';

/**
 * Publishes every scheduled flag change that is due. For a Cloudflare Cron
 * Trigger or any external cron. Send the secret as `X-Toggle-Cron-Secret`
 * (or `Authorization: Bearer`): TOGGLE_CRON_SECRET, or CRON_SECRET, which the
 * existing /api/internal/cron already uses. The Worker's own scheduled handler
 * may use its per-isolate internal token instead.
 */
function authorized(req: Request): boolean {
  const supplied = req.headers.get('x-toggle-cron-secret')?.trim() || bearer(req);
  if (!supplied) return false;
  const secrets = [process.env.TOGGLE_CRON_SECRET?.trim(), config.cronSecret, internalToken()].filter(
    (s): s is string => typeof s === 'string' && s.length >= 16,
  );
  let ok = false;
  for (const secret of secrets) ok = safeEqual(supplied, secret) || ok;
  return ok;
}

export const POST = route(
  async (req) => {
    if (!authorized(req)) throw unauthorized('Send the cron secret in the X-Toggle-Cron-Secret header');
    let total = { claimed: 0, applied: 0, failed: 0 };
    // Drain in batches so a backlog after an outage still finishes within one call.
    for (let i = 0; i < 8; i++) {
      const batch = await runDueSchedules({ limit: 50 });
      total = {
        claimed: total.claimed + batch.claimed,
        applied: total.applied + batch.applied,
        failed: total.failed + batch.failed,
      };
      if (batch.claimed < 50) break;
    }
    return { ok: true, ...total };
  },
  { csrf: false },
);
