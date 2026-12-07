import { requireAuth, requireEnvironment, requireFlag } from '@/server/access.ts';
import { updateFlagEnvironmentConfig } from '@/server/flags.ts';
import { putSchema } from '@/server/flag-schemas.ts';
import { parse, readJson, route } from '@/server/http.ts';

export const PUT = route(async (req, params: { org: string; project: string; flag: string; env: string }) => {
  const auth = await requireAuth(req);
  const flagAccess = await requireFlag(auth, params.org, params.project, params.flag, 'member');
  const envAccess = await requireEnvironment(auth, params.org, params.project, params.env, 'member');
  const body = parse(putSchema, await readJson(req));
  return updateFlagEnvironmentConfig(auth, flagAccess, envAccess, body as never);
});
