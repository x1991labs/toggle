import { requireAuth, requireFlag } from '@/server/access.ts';
import { route } from '@/server/http.ts';
import { resumeRolloutPlan } from '@/server/rollout-plans.ts';

/** Carries on with the remaining steps at their planned times; overdue ones apply one at a time. */
export const POST = route(async (req, params: { org: string; project: string; flag: string; plan: string }) => {
  const auth = await requireAuth(req);
  const access = await requireFlag(auth, params.org, params.project, params.flag, 'member');
  return resumeRolloutPlan(auth, access, params.plan);
});
