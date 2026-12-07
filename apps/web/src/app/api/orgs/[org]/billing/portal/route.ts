import { requireAuth, requireOrg } from '@/server/access.ts';
import { createBillingPortal } from '@/server/billing.ts';
import { appOrigin, route } from '@/server/http.ts';

export const POST = route(async (req, params: { org: string }) => {
  const auth = await requireAuth(req);
  requireOrg(auth, params.org, 'admin');
  return createBillingPortal(auth, appOrigin(req));
});
