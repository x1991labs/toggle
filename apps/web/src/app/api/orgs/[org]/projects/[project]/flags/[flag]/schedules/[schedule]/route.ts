import { requireAuth, requireFlag } from '@/server/access.ts';
import { route } from '@/server/http.ts';
import { cancelSchedule } from '@/server/schedules.ts';

/** Cancels a change that has not run yet. */
export const DELETE = route(async (req, params: { org: string; project: string; flag: string; schedule: string }) => {
  const auth = await requireAuth(req);
  const access = await requireFlag(auth, params.org, params.project, params.flag, 'member');
  return { schedule: await cancelSchedule(auth, access, params.schedule) };
});
