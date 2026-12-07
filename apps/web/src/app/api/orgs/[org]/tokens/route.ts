import { z } from 'zod';
import { requireAuth, requireOrg } from '@/server/access.ts';
import { createApiToken, listApiTokens } from '@/server/api-tokens.ts';
import { json, parse, readJson, route } from '@/server/http.ts';

const createSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('personal'),
    name: z.string().trim().min(1).max(80),
    expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
  }),
  z.strictObject({
    kind: z.literal('service'),
    name: z.string().trim().min(1).max(80),
    role: z.enum(['viewer', 'member', 'admin']),
    expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
  }),
]);

export const GET = route(async (req, params: { org: string }) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'viewer');
  return { tokens: await listApiTokens(auth, access) };
});

export const POST = route(async (req, params: { org: string }) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'viewer');
  const body = parse(createSchema, await readJson(req), 'Invalid API token');
  return json(await createApiToken(auth, access, body), 201);
});
