import { z } from 'zod';
import { requireAuth, requireEnvironment, requireFlag } from '@/server/access.ts';
import { createChangeRequest } from '@/server/change-requests.ts';
import { putSchema } from '@/server/flag-schemas.ts';
import { json, parse, readJson, route } from '@/server/http.ts';

const schema = z.object({
  /** The same shape as the PUT /flags/{flag}/environments/{env} body. */
  change: putSchema,
  title: z.string().trim().max(120).optional(),
  description: z.string().trim().max(2000).optional(),
});

export const POST = route(async (req, params: { org: string; project: string; flag: string; env: string }) => {
  const auth = await requireAuth(req);
  const flagAccess = await requireFlag(auth, params.org, params.project, params.flag, 'member');
  const envAccess = await requireEnvironment(auth, params.org, params.project, params.env, 'member');
  const body = parse(schema, await readJson(req));
  const request = await createChangeRequest(auth, flagAccess, envAccess, body as never);
  return json({ request }, 201);
});
