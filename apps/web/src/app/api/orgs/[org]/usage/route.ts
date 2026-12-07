import { requireAuth, requireOrg } from '@/server/access.ts';
import { route } from '@/server/http.ts';
import { getMonthlyEvaluationUsage } from '@/server/telemetry.ts';
import { getUsageBilling } from '@/server/usage-billing.ts';

export const GET = route(async (req, params: { org: string }) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'viewer');
  const [usage, billing] = await Promise.all([
    getMonthlyEvaluationUsage(access.org.id, access.org.plan),
    getUsageBilling(access.org.id, access.org.plan),
  ]);
  // billing: this billing period's evaluations and the cost above the allowance, for plans that bill usage.
  return { ...usage, billing };
});
