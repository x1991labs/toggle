import { z } from 'zod';
import { requireAuth, requireEnvironment } from '@/server/access.ts';
import { parse, readJson, route } from '@/server/http.ts';
import { createSdkKey, listSdkKeys } from '@/server/sdk-keys.ts';

const createSchema = z.object({
  kind: z.enum(['server', 'client']),
  label: z.string().trim().min(1).max(80),
});

export const GET = route(async (req, params: { org: string; project: string; env: string }) => {
  const auth = await requireAuth(req);
  const access = await requireEnvironment(auth, params.org, params.project, params.env, 'viewer');
  const keys = await listSdkKeys(access.environment.id, access.org.id);
  return { keys };
});

export const POST = route(async (req, params: { org: string; project: string; env: string }) => {
  const auth = await requireAuth(req);
  const access = await requireEnvironment(auth, params.org, params.project, params.env, 'admin');
  const body = parse(createSchema, await readJson(req));
  return createSdkKey(auth, access, body);
});
