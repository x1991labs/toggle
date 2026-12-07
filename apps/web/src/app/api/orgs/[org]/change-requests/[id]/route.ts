import { requireAuth, requireOrg } from '@/server/access.ts';
import { getChangeRequest } from '@/server/change-requests.ts';
import { route } from '@/server/http.ts';

export const GET = route(async (req, params: { org: string; id: string }) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'viewer');
  return { request: await getChangeRequest(auth, access, params.id) };
});
