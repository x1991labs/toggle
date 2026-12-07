import { requireAuth, requireOrg } from '@/server/access.ts';
import { revokeApiToken } from '@/server/api-tokens.ts';
import { route } from '@/server/http.ts';

export const DELETE = route(async (req, params: { org: string; tokenId: string }) => {
  const auth = await requireAuth(req);
  const access = requireOrg(auth, params.org, 'viewer');
  await revokeApiToken(auth, access, params.tokenId);
  return { ok: true };
});
