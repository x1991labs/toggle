import { requireAuth, requireFlag } from '@/server/access.ts';
import { route } from '@/server/http.ts';
import { pauseRolloutPlan } from '@/server/rollout-plans.ts';

/** Stops future steps. Nothing already applied changes. */
export const POST = route(async (req, params: { org: string; project: string; flag: string; plan: string }) => {
  const auth = await requireAuth(req);
  const access = await requireFlag(auth, params.org, params.project, params.flag, 'member');
  return pauseRolloutPlan(auth, access, params.plan);
});
