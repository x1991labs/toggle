import { z } from 'zod';
import { requireAuth, requireOrg } from '@/server/access.ts';
import { parse, readJson, route } from '@/server/http.ts';
import { updateMemberRole } from '@/server/members.ts';

const patchSchema = z.object({
  role: z.enum(['admin', 'member', 'viewer']).nullable(),
});

export const PATCH = route(async (req, params: { org: string; userId: string }) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'admin');
  const body = parse(patchSchema, await readJson(req));
  await updateMemberRole(auth, access, params.userId, body.role);
  return { ok: true };
});
