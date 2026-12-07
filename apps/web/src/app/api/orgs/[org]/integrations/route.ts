import { z } from 'zod';
import { requireAuth, requireOrg } from '@/server/access.ts';
import { parse, readJson, route } from '@/server/http.ts';
import { createIntegration, listIntegrations, scheduleRetries } from '@/server/integrations.ts';

const eventsSchema = z.array(z.enum(['all', 'flags', 'segments', 'environments'])).min(1).max(4);

const createSchema = z.object({
  kind: z.enum(['webhook', 'slack']),
  url: z.string().trim().min(1).max(2048),
  description: z.string().max(200).optional(),
  events: eventsSchema.optional(),
  projectId: z.string().min(1).max(128).nullable().optional(),
});

export const GET = route(async (req, params: { org: string }) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'admin');
  // Failed deliveries are retried lazily; a visit to the page is one of the triggers.
  scheduleRetries(access.org.id);
  return { integrations: await listIntegrations(access.org.id) };
});

export const POST = route(async (req, params: { org: string }) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'admin');
  const body = parse(createSchema, await readJson(req));
  return createIntegration(auth, access, body);
});
