import { z } from 'zod';
import { requireAuth, requireOrg } from '@/server/access.ts';
import { rejectChangeRequest } from '@/server/change-requests.ts';
import { parse, readJson, route } from '@/server/http.ts';

const schema = z.object({
  comment: z.string().trim().min(1, 'Add a comment so the author knows what to change.').max(2000),
});

export const POST = route(async (req, params: { org: string; id: string }) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'member');
  const body = parse(schema, await readJson(req));
  return rejectChangeRequest(auth, access, params.id, body);
});
