import { requireAuth, requireOrg } from '@/server/access.ts';
import { route } from '@/server/http.ts';
import { sendTestEvent } from '@/server/integrations.ts';

/** Sends a test event now and returns the delivery, so the dashboard can show the result. */
export const POST = route(async (req, params: { org: string; integration: string }) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'admin');
  return { delivery: await sendTestEvent(auth, access, params.integration) };
});
