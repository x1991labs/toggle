import { z } from 'zod';
import { requireAuth, requireOrg } from '@/server/access.ts';
import { startCheckout } from '@/server/billing.ts';
import { appOrigin, parse, readJson, route } from '@/server/http.ts';

const schema = z.object({
  plan: z.enum(['free', 'pro', 'team']),
  seats: z.number().int().min(1).max(500).optional(),
});

export const POST = route(async (req, params: { org: string }) => {
  const auth = await requireAuth(req);
  requireOrg(auth, params.org, 'admin');
  const body = parse(schema, await readJson(req));
  return startCheckout(auth, { ...body, returnOrigin: appOrigin(req) });
});
