import { requireAuth, requireFlag } from '@/server/access.ts';
import { route } from '@/server/http.ts';
import { flagUsageResponse, parseUsageQuery } from '@/server/usage.ts';

/**
 * How often SDKs evaluated this flag per UTC day, by variation, from counts-only telemetry.
 * `env` is an environment key or `all`; `days` is 1–90 (default 30).
 */
export const GET = route(async (req, params: { org: string; project: string; flag: string }) => {
  const auth = await requireAuth(req);
  const access = await requireFlag(auth, params.org, params.project, params.flag, 'viewer');
  const { env, days } = parseUsageQuery(req, 30);
  return flagUsageResponse(access, env, days);
});
