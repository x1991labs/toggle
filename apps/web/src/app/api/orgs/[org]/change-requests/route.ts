import { z } from 'zod';
import { requireAuth, requireOrg } from '@/server/access.ts';
import { CHANGE_REQUEST_STATUSES, listChangeRequests } from '@/server/change-requests.ts';
import { parse, route } from '@/server/http.ts';

const querySchema = z.object({
  /** waiting: ones you can approve or reject now; mine: ones you made. */
  view: z.enum(['all', 'waiting', 'mine']).default('all'),
  status: z.enum(CHANGE_REQUEST_STATUSES).optional(),
  project: z.string().trim().min(1).max(128).optional(),
  flag: z.string().trim().min(1).max(128).optional(),
  env: z.string().trim().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.coerce.number().int().positive().optional(),
});

export const GET = route(async (req, params: { org: string }) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'viewer');
  const q = parse(querySchema, Object.fromEntries(new URL(req.url).searchParams), 'Invalid query');
  return listChangeRequests(auth, access, q);
});
