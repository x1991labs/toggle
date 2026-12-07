import { z } from 'zod';
import { requireAuth, requireOrg } from '@/server/access.ts';
import { parse, readJson, route } from '@/server/http.ts';
import { createProject, listProjects } from '@/server/projects.ts';

const createSchema = z.object({
  name: z.string().trim().min(1).max(80),
  slug: z.string().trim().min(1).max(64).optional(),
  description: z.string().max(400).optional(),
});

export const GET = route(async (req, params: { org: string }) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'viewer');
  const archived = new URL(req.url).searchParams.get('archived') === 'true';
  const projects = await listProjects(access.org.id, { archived });
  return { projects };
});

export const POST = route(async (req, params: { org: string }) => {
  const auth = await requireAuth(req);
  requireOrg(auth, params.org, 'member');
  const body = parse(createSchema, await readJson(req));
  const project = await createProject(auth, body);
  return { project };
});
