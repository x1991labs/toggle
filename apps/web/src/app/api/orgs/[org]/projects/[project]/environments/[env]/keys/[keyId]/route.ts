import { requireAuth, requireEnvironment } from '@/server/access.ts';
import { route } from '@/server/http.ts';
import { revokeSdkKey } from '@/server/sdk-keys.ts';

export const DELETE = route(async (req, params: { org: string; project: string; env: string; keyId: string }) => {
  const auth = await requireAuth(req);
  const access = await requireEnvironment(auth, params.org, params.project, params.env, 'admin');
  await revokeSdkKey(auth, access, params.keyId);
  return { ok: true };
});
