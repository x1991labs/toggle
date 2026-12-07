import { requireAuth, requireProject } from '@/server/access.ts';
import { route } from '@/server/http.ts';
import { parseUsageQuery, projectUsageResponse } from '@/server/usage.ts';

/**
 * Evaluations per flag for the flag list, in one request: the last-7-days total and a daily
 * series of `days` points (1–90, default 7). `env` is an environment key or `all`.
 */
export const GET = route(async (req, params: { org: string; project: string }) => {
  const auth = await requireAuth(req);
  const access = await requireProject(auth, params.org, params.project, 'viewer');
  const { env, days } = parseUsageQuery(req, 7);
  return projectUsageResponse(access, env, days);
});
