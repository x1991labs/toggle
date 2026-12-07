import { z } from 'zod';
import { requireAuth, requireProject } from '@/server/access.ts';
import { createEnvironment, listEnvironments } from '@/server/environments.ts';
import { parse, readJson, route } from '@/server/http.ts';

const createSchema = z.object({
  key: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(80),
  isProtected: z.boolean().optional(),
});

export const GET = route(async (req, params: { org: string; project: string }) => {
  const auth = await requireAuth(req);
  const access = await requireProject(auth, params.org, params.project, 'viewer');
  const environments = await listEnvironments(access.project.id, access.org.id);
  return { environments };
});

export const POST = route(async (req, params: { org: string; project: string }) => {
  const auth = await requireAuth(req);
  const access = await requireProject(auth, params.org, params.project, 'admin');
  const body = parse(createSchema, await readJson(req));
  const environment = await createEnvironment(auth, access, body);
  return { environment };
});
