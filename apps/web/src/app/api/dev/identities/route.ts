import { DEV_IDENTITIES } from '@/server/adapters/identity/local.ts';
import { config } from '@/server/env.ts';
import { forbidden } from '@/server/errors.ts';
import { route } from '@/server/http.ts';

export const GET = route(async () => {
  if (config.isStrictProduction || config.authMode !== 'local') {
    throw forbidden('Development identities are unavailable in this environment');
  }
  return {
    identities: DEV_IDENTITIES.map((i) => ({
      key: i.key,
      user: i.user,
      org: i.org,
      role: i.toggle_role ?? (i.role === 'org:admin' ? 'admin' : 'member'),
    })),
  };
});
