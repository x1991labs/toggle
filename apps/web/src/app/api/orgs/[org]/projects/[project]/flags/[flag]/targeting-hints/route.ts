import { requireAuth, requireFlag } from '@/server/access.ts';
import { route } from '@/server/http.ts';
import { targetingHints } from '@/server/targeting-hints.ts';

/** Attribute names used across the project and every environment's segments, for the rule editor. */
export const GET = route(async (req, params: { org: string; project: string; flag: string }) => {
  const auth = await requireAuth(req);
  const access = await requireFlag(auth, params.org, params.project, params.flag, 'viewer');
  return targetingHints(access.project.id, access.org.id);
});
