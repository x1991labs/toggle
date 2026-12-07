import { requireAuth, requireFlag } from '@/server/access.ts';
import { route } from '@/server/http.ts';
import { cancelRolloutPlan } from '@/server/rollout-plans.ts';

/** Cancels a running or paused plan: its remaining steps won't run. Steps already applied stay. */
export const DELETE = route(async (req, params: { org: string; project: string; flag: string; plan: string }) => {
  const auth = await requireAuth(req);
  const access = await requireFlag(auth, params.org, params.project, params.flag, 'member');
  return cancelRolloutPlan(auth, access, params.plan);
});
