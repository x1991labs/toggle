import { z } from 'zod';
import { requireAuth, requireEnvironment } from '@/server/access.ts';
import { parse, readJson, route } from '@/server/http.ts';
import { deleteSegment, updateSegment } from '@/server/segments.ts';

const clauseSchema = z.object({
  attribute: z.string().max(120),
  operator: z.enum([
    'eq', 'neq', 'in', 'not_in', 'contains', 'starts_with', 'ends_with',
    'gt', 'gte', 'lt', 'lte', 'semver_eq', 'semver_gt', 'semver_gte', 'semver_lt', 'semver_lte',
    'segment_match', 'not_segment_match', 'exists',
  ]),
  values: z.array(z.unknown()),
  negate: z.boolean().optional(),
});

const patchSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().max(400).optional(),
  includedKeys: z.array(z.string()).optional(),
  excludedKeys: z.array(z.string()).optional(),
  rules: z.array(z.object({ id: z.string().min(1), clauses: z.array(clauseSchema).min(1) })).optional(),
});

export const PATCH = route(async (req, params: { org: string; project: string; env: string; segment: string }) => {
  const auth = await requireAuth(req);
  const access = await requireEnvironment(auth, params.org, params.project, params.env, 'member');
  const body = parse(patchSchema, await readJson(req));
  const segment = await updateSegment(auth, access, params.segment, body as never);
  return { segment };
});

export const DELETE = route(async (req, params: { org: string; project: string; env: string; segment: string }) => {
  const auth = await requireAuth(req);
  const access = await requireEnvironment(auth, params.org, params.project, params.env, 'member');
  await deleteSegment(auth, access, params.segment);
  return { ok: true };
});
