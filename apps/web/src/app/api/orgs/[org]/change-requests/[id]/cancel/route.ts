import { requireAuth, requireOrg } from '@/server/access.ts';
import { cancelChangeRequest } from '@/server/change-requests.ts';
import { route } from '@/server/http.ts';

/** Only the author can cancel, while the request is pending. */
export const POST = route(async (req, params: { org: string; id: string }) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'viewer');
  return cancelChangeRequest(auth, access, params.id);
});
