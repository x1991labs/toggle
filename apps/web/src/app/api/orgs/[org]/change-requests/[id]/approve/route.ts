import { z } from 'zod';
import { requireAuth, requireOrg } from '@/server/access.ts';
import { approveChangeRequest } from '@/server/change-requests.ts';
import { parse, readOptionalJson, route } from '@/server/http.ts';

const schema = z.object({ comment: z.string().max(2000).optional() });

/** Applies the change. Needs member (admin in a protected environment), and not the author. */
export const POST = route(async (req, params: { org: string; id: string }) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'member');
  const body = parse(schema, (await readOptionalJson(req)) ?? {});
  return approveChangeRequest(auth, access, params.id, body);
});
