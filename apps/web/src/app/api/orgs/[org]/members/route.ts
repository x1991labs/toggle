import { requireAuth, requireOrg } from '@/server/access.ts';
import { route } from '@/server/http.ts';
import { listMembers } from '@/server/members.ts';

export const GET = route(async (req, params: { org: string }) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'viewer');
  const members = await listMembers(access.org.id);
  return { members };
});
