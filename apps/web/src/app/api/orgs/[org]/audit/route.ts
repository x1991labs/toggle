import { z } from 'zod';
import { requireAuth, requireOrg } from '@/server/access.ts';
import { listAuditEvents } from '@/server/audit.ts';
import { parse, route } from '@/server/http.ts';

const querySchema = z.object({
  projectId: z.string().min(1).max(128).optional(),
  resourceType: z.string().min(1).max(64).optional(),
  resourceId: z.string().min(1).max(128).optional(),
  actorId: z.string().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.coerce.number().int().positive().optional(),
});

export const GET = route(async (req, params: { org: string }) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'viewer');
  const q = parse(querySchema, Object.fromEntries(new URL(req.url).searchParams), 'Invalid query');
  const events = await listAuditEvents(access.org.id, {
    projectId: q.projectId,
    resourceType: q.resourceType,
    resourceId: q.resourceId,
    actorId: q.actorId,
    limit: q.limit,
    beforeCreatedAt: q.before,
  });
  return { events, nextBefore: events.length === q.limit ? (events[events.length - 1]?.created_at ?? null) : null };
});
