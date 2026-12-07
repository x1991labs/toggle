import { z } from 'zod';
import { requireAuth, requireFlag } from '@/server/access.ts';
import { archiveFlag, getFlagDetail, updateFlagMetadata } from '@/server/flags.ts';
import { parse, readJson, route } from '@/server/http.ts';
import { runDueSchedules } from '@/server/schedules.ts';

const variationSchema = z.object({
  key: z.string().trim().min(1).max(64),
  value: z.unknown(),
  name: z.string().max(80).optional(),
  description: z.string().max(240).optional(),
});

const patchSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(500).optional(),
  variations: z.array(variationSchema).min(2).optional(),
  clientSideAvailable: z.boolean().optional(),
  tags: z.array(z.string().max(32)).max(20).optional(),
  temporary: z.boolean().optional(),
});

export const GET = route(async (req, params: { org: string; project: string; flag: string }) => {
  const auth = await requireAuth(req);
  const access = await requireFlag(auth, params.org, params.project, params.flag, 'viewer');
  // Publish scheduled changes that are due first, so the page shows what SDKs will get.
  await runDueSchedules({ flagId: access.flag.id }).catch(() => null);
  return getFlagDetail(access.flag.id, access.org.id);
});

export const PATCH = route(async (req, params: { org: string; project: string; flag: string }) => {
  const auth = await requireAuth(req);
  const access = await requireFlag(auth, params.org, params.project, params.flag, 'member');
  const body = parse(patchSchema, await readJson(req));
  const flag = await updateFlagMetadata(auth, access, {
    ...body,
    variations: body.variations as never,
  });
  return { flag };
});

export const DELETE = route(async (req, params: { org: string; project: string; flag: string }) => {
  const auth = await requireAuth(req);
  const access = await requireFlag(auth, params.org, params.project, params.flag, 'admin');
  await archiveFlag(auth, access);
  return { ok: true };
});
