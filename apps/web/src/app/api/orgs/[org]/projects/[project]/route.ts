import { z } from 'zod';
import { requireAuth, requireProject } from '@/server/access.ts';
import { parse, readJson, route } from '@/server/http.ts';
import { archiveProject, updateProject } from '@/server/projects.ts';

const updateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().max(400).optional(),
});

export const GET = route(async (req, params: { org: string; project: string }) => {
  const auth = await requireAuth(req);
  const access = await requireProject(auth, params.org, params.project, 'viewer');
  return { project: access.project };
});

export const PATCH = route(async (req, params: { org: string; project: string }) => {
  const auth = await requireAuth(req);
  const access = await requireProject(auth, params.org, params.project, 'admin');
  const body = parse(updateSchema, await readJson(req));
  const project = await updateProject(auth, access.project.id, body);
  return { project };
});

export const DELETE = route(async (req, params: { org: string; project: string }) => {
  const auth = await requireAuth(req);
  const access = await requireProject(auth, params.org, params.project, 'admin');
  await archiveProject(auth, access.project.id);
  return { ok: true };
});
