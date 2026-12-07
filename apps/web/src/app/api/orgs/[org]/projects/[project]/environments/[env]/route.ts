import { z } from 'zod';
import { requireAuth, requireEnvironment } from '@/server/access.ts';
import { deleteEnvironment, publicEnvironment, updateEnvironment } from '@/server/environments.ts';
import { parse, readJson, readOptionalJson, route } from '@/server/http.ts';

const updateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  isProtected: z.boolean().optional(),
  /** "Changes need a review" (Team plan to turn on). */
  requiresReview: z.boolean().optional(),
});

const deleteSchema = z.object({
  confirm: z.string().max(64).optional(),
});

export const GET = route(async (req, params: { org: string; project: string; env: string }) => {
  const auth = await requireAuth(req);
  const access = await requireEnvironment(auth, params.org, params.project, params.env, 'viewer');
  return { environment: publicEnvironment(access.environment, access.org.plan) };
});

export const PATCH = route(async (req, params: { org: string; project: string; env: string }) => {
  const auth = await requireAuth(req);
  const access = await requireEnvironment(auth, params.org, params.project, params.env, 'admin');
  const body = parse(updateSchema, await readJson(req));
  const environment = await updateEnvironment(auth, access, body);
  return { environment };
});

export const DELETE = route(async (req, params: { org: string; project: string; env: string }) => {
  const auth = await requireAuth(req);
  const access = await requireEnvironment(auth, params.org, params.project, params.env, 'admin');
  const body = parse(deleteSchema, await readOptionalJson(req));
  return deleteEnvironment(auth, access, body);
});
