import { requireAuth, requireOrg } from '@/server/access.ts';
import { getBillingOverview } from '@/server/billing.ts';
import { route } from '@/server/http.ts';

export const GET = route(async (req, params: { org: string }) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'viewer');
  return getBillingOverview(access.org.id);
});
