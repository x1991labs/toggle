import { requireAuth, requireEnvironment, requireFlag } from '@/server/access.ts';
import { scheduleCreateSchema } from '@/server/flag-schemas.ts';
import { json, parse, readJson, route } from '@/server/http.ts';
import { createSchedule, listSchedules, runDueSchedules, type ScheduledChange } from '@/server/schedules.ts';

type Params = { org: string; project: string; flag: string };

export const GET = route(async (req, params: Params) => {
  const auth = await requireAuth(req);
  const access = await requireFlag(auth, params.org, params.project, params.flag, 'viewer');
  // Anything already due is published before it is listed, so the page never shows a stale "pending".
  await runDueSchedules({ flagId: access.flag.id });
  return { schedules: await listSchedules(access.flag.id, access.org.id) };
});

export const POST = route(async (req, params: Params) => {
  const auth = await requireAuth(req);
  const flagAccess = await requireFlag(auth, params.org, params.project, params.flag, 'member');
  const body = parse(scheduleCreateSchema, await readJson(req));
  const envAccess = await requireEnvironment(auth, params.org, params.project, body.environment, 'member');
  const runAt = typeof body.runAt === 'number' ? body.runAt : Date.parse(body.runAt);
  const schedule = await createSchedule(auth, flagAccess, envAccess, {
    runAt,
    change: body.change as ScheduledChange,
  });
  return json({ schedule }, 201);
});
