import { requireAuth, requireFlag } from '@/server/access.ts';
import { getFlagDetail, restoreFlag } from '@/server/flags.ts';
import { route } from '@/server/http.ts';

export const POST = route(async (req, params: { org: string; project: string; flag: string }) => {
  const auth = await requireAuth(req);
  const access = await requireFlag(auth, params.org, params.project, params.flag, 'admin', { archived: true });
  await restoreFlag(auth, access);
  return getFlagDetail(access.flag.id, access.org.id);
});
