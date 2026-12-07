import { z } from 'zod';
import { requireAuth, requireProject } from '@/server/access.ts';
import { findStaleFlags } from '@/server/flags.ts';
import { parse, route } from '@/server/http.ts';

const staleSchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
});

/** Flags that look ready to remove from code, each with the reasons it was picked. */
export const GET = route(async (req, params: { org: string; project: string }) => {
  const auth = await requireAuth(req);
  const access = await requireProject(auth, params.org, params.project, 'viewer');
  const search = Object.fromEntries([...new URL(req.url).searchParams.entries()].filter(([, v]) => v !== ''));
  const { days } = parse(staleSchema, search, 'Invalid cleanup query');
  return findStaleFlags(access, { days });
});
