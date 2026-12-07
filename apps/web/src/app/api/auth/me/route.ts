import { authenticate } from '@/server/access.ts';
import { getPlan } from '@/server/entitlements.ts';
import { config } from '@/server/env.ts';
import { route } from '@/server/http.ts';

export const GET = route(async (req) => {
  const auth = await authenticate(req);
  if (!auth) {
    return { authenticated: false, mode: config.authMode, gates: config.gates };
  }
  return {
    authenticated: true,
    mode: auth.mode,
    user: auth.user,
    org: auth.org
      ? {
          id: auth.org.id,
          slug: auth.org.slug,
          name: auth.org.name,
          plan: getPlan(auth.org.plan),
        }
      : null,
    role: auth.role,
    gates: config.gates,
  };
});
