import { requireAuth, requireOrg } from '@/server/access.ts';
import { route } from '@/server/http.ts';
import { rollWebhookSecret } from '@/server/integrations.ts';

/** Replaces a webhook's signing secret. The new secret is returned once. */
export const POST = route(async (req, params: { org: string; integration: string }) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'admin');
  return rollWebhookSecret(auth, access, params.integration);
});
