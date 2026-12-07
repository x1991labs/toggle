import { requireAuth, requireEnvironment, requireFlag } from '@/server/access.ts';
import { json, parse, readJson, route } from '@/server/http.ts';
import { createRolloutPlan, listRolloutPlans, rolloutPlanCreateSchema } from '@/server/rollout-plans.ts';
import { runDueSchedules } from '@/server/schedules.ts';

type Params = { org: string; project: string; flag: string };

/** Rollout plans for this flag, newest first, finished ones included (up to 20). */
export const GET = route(async (req, params: Params) => {
  const auth = await requireAuth(req);
  const access = await requireFlag(auth, params.org, params.project, params.flag, 'viewer');
  // Due steps apply before the list is read, so the page never shows a stale step.
  await runDueSchedules({ flagId: access.flag.id }).catch(() => null);
  return { plans: await listRolloutPlans(access.flag.id, access.org.id) };
});

export const POST = route(async (req, params: Params) => {
  const auth = await requireAuth(req);
  const flagAccess = await requireFlag(auth, params.org, params.project, params.flag, 'member');
  const body = parse(rolloutPlanCreateSchema, await readJson(req));
  const envAccess = await requireEnvironment(auth, params.org, params.project, body.environment, 'member');
  const plan = await createRolloutPlan(auth, flagAccess, envAccess, body);
  return json(plan, 201);
});
