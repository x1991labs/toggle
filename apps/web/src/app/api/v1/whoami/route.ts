import { requireAuth } from '@/server/access.ts';
import { organizationRequired } from '@/server/errors.ts';
import { route } from '@/server/http.ts';

/** Who a management API token (or session) acts as. The CLI calls this after `toggle login`. */
export const GET = route(async (req) => {
  const auth = await requireAuth(req);
  if (!auth.org || !auth.role) throw organizationRequired();
  const kind = auth.token?.kind ?? 'session';
  return {
    kind,
    org: { slug: auth.org.slug, name: auth.org.name },
    role: auth.role,
    ...(kind === 'service' ? {} : { user: { id: auth.user.id, email: auth.user.email, name: auth.user.name } }),
    tokenName: auth.token?.name ?? null,
  };
});
