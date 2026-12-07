import { requireAuth, requireOrg } from '@/server/access.ts';
import { route } from '@/server/http.ts';
import { resendDelivery } from '@/server/integrations.ts';

/** Sends the same body again now, as a new delivery. */
export const POST = route(async (req, params: { org: string; integration: string; delivery: string }) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'admin');
  return { delivery: await resendDelivery(access, params.integration, params.delivery) };
});
