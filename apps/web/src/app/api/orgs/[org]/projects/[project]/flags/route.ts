import { z } from 'zod';
import { requireAuth, requireEnvironment, requireProject } from '@/server/access.ts';
import { createFlag, FLAG_LIST_MAX_LIMIT, listFlagsPage } from '@/server/flags.ts';
import { json, parse, readJson, route } from '@/server/http.ts';
import { runDueSchedules } from '@/server/schedules.ts';

const variationSchema = z.object({
  key: z.string().trim().min(1).max(64),
  value: z.unknown(),
  name: z.string().max(80).optional(),
  description: z.string().max(240).optional(),
});

const createSchema = z.object({
  key: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(120),
  description: z.string().max(500).optional(),
  valueType: z.enum(['boolean', 'string', 'number', 'json']),
  variations: z.array(variationSchema).min(2).optional(),
  clientSideAvailable: z.boolean().optional(),
  tags: z.array(z.string().max(32)).max(20).optional(),
  temporary: z.boolean().optional(),
});

const listSchema = z.object({
  env: z.string().min(1).max(128).optional(),
  archived: z.enum(['true', 'false']).optional(),
  q: z.string().max(200).optional(),
  state: z.enum(['on', 'off']).optional(),
  tag: z.string().min(1).max(32).optional(),
  type: z.enum(['boolean', 'string', 'number', 'json']).optional(),
  limit: z.coerce.number().int().min(1).max(FLAG_LIST_MAX_LIMIT).optional(),
  cursor: z.string().min(1).max(512).optional(),
});

/**
 * Lists flags newest first. `q`, `state` (needs `env`), `tag` and `type` filter; `limit` and
 * `cursor` paginate, with `nextCursor` in the response. Without `limit` or `cursor` the list
 * holds up to FLAG_LIST_UNPAGED_CAP flags (and a `nextCursor` if there are more), so callers
 * written before pagination keep working.
 */
export const GET = route(async (req, params: { org: string; project: string }) => {
  const auth = await requireAuth(req);
  const access = await requireProject(auth, params.org, params.project, 'viewer');
  const search = Object.fromEntries(
    [...new URL(req.url).searchParams.entries()].filter(([, value]) => value !== ''),
  );
  const input = parse(listSchema, search, 'Invalid flag list query');
  let envId: string | undefined;
  if (input.env) {
    const envAccess = await requireEnvironment(auth, params.org, params.project, input.env, 'viewer');
    envId = envAccess.environment.id;
    await runDueSchedules({ environmentId: envId }).catch(() => null);
  }
  return listFlagsPage(access.project.id, access.org.id, envId, {
    archived: input.archived === 'true',
    q: input.q,
    state: input.state,
    tag: input.tag,
    type: input.type,
    limit: input.limit,
    cursor: input.cursor,
  });
});

export const POST = route(async (req, params: { org: string; project: string }) => {
  const auth = await requireAuth(req);
  const access = await requireProject(auth, params.org, params.project, 'member');
  const body = parse(createSchema, await readJson(req));
  const created = await createFlag(auth, access, {
    ...body,
    variations: body.variations as never,
  });
  return json(created, 201);
});
