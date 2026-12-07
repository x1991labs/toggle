import { z } from 'zod';
import { requireAuth, requireOrg } from '@/server/access.ts';
import { parse, readJson, route } from '@/server/http.ts';
import {
  deleteIntegration,
  getIntegration,
  listDeliveries,
  scheduleRetries,
  updateIntegration,
} from '@/server/integrations.ts';

const updateSchema = z.object({
  url: z.string().trim().max(2048).optional(),
  description: z.string().max(200).optional(),
  events: z.array(z.enum(['all', 'flags', 'segments', 'environments'])).min(1).max(4).optional(),
  projectId: z.string().min(1).max(128).nullable().optional(),
  enabled: z.boolean().optional(),
});

type Params = { org: string; integration: string };

export const GET = route(async (req, params: Params) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'admin');
  const integration = await getIntegration(access.org.id, params.integration);
  scheduleRetries(access.org.id);
  return { integration, deliveries: await listDeliveries(access.org.id, integration.id) };
});

export const PATCH = route(async (req, params: Params) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'admin');
  const body = parse(updateSchema, await readJson(req));
  return { integration: await updateIntegration(auth, access, params.integration, body) };
});

export const DELETE = route(async (req, params: Params) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'admin');
  await deleteIntegration(auth, access, params.integration);
  return { ok: true };
});
