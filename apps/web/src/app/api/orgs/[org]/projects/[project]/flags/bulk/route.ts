import { z } from 'zod';
import { requireAuth, requireEnvironment, requireProject } from '@/server/access.ts';
import { BULK_FLAG_MAX_KEYS, bulkUpdateFlags } from '@/server/flags.ts';
import { parse, readJson, route } from '@/server/http.ts';

const bulkSchema = z.object({
  action: z.enum(['enable', 'disable', 'archive', 'restore']),
  env: z.string().trim().min(1).max(128).optional(),
  keys: z.array(z.string().trim().min(1).max(64)).min(1).max(BULK_FLAG_MAX_KEYS),
});

/**
 * Turns many flags on or off in one environment, or archives / restores them.
 * Returns a result per key and publishes each affected environment's ruleset once.
 */
export const POST = route(async (req, params: { org: string; project: string }) => {
  const auth = await requireAuth(req);
  const access = await requireProject(auth, params.org, params.project, 'viewer');
  const body = parse(bulkSchema, await readJson(req));
  const needsEnv = body.action === 'enable' || body.action === 'disable';
  const environment =
    needsEnv && body.env ? (await requireEnvironment(auth, params.org, params.project, body.env, 'viewer')).environment : undefined;
  return bulkUpdateFlags(auth, access, { action: body.action, environment, keys: body.keys });
});
