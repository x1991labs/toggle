import { requireAuth, requireOrg } from '@/server/access.ts';
import { route } from '@/server/http.ts';
import { restoreProject } from '@/server/projects.ts';

export const POST = route(async (req, params: { org: string; project: string }) => {
  const auth = await requireAuth(req);
  requireOrg(auth, params.org, 'admin');
  const project = await restoreProject(auth, params.project);
  return { project };
});
