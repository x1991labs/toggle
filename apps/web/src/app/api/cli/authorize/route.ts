import { z } from 'zod';
import { checkRateLimit } from '@/server/adapters/ratelimit/index.ts';
import { requireOrg, requireSession, type AuthContext } from '@/server/access.ts';
import { decideDeviceRequest, lookupDeviceRequest } from '@/server/cli-device.ts';
import { HttpError, rateLimited } from '@/server/errors.ts';
import { parse, readJson, route } from '@/server/http.ts';

const decideSchema = z.object({
  code: z.string().min(1).max(32),
  decision: z.enum(['approve', 'deny']),
});

// Each lookup is a guess at a user code, so a signed-in user gets 30 a minute.
async function limit(auth: AuthContext): Promise<void> {
  const rl = await checkRateLimit('auth', `cli_authorize:${auth.user.id}`, 30, 60_000);
  if (!rl.allowed) throw rateLimited(rl.retryAfterSeconds);
}

/** What the approval page shows: the waiting CLI sign-in (or null and why) and the org it would get. */
export const GET = route(async (req) => {
  const auth = await requireSession(req);
  await limit(auth);
  const code = new URL(req.url).searchParams.get('code') ?? '';
  // An unknown code is an everyday typo, so it is answered in the body rather than as a 404.
  let request: Awaited<ReturnType<typeof lookupDeviceRequest>> | null = null;
  let message: string | null = null;
  try {
    request = await lookupDeviceRequest(code);
  } catch (err) {
    if (!(err instanceof HttpError) || err.status !== 404) throw err;
    message = err.message;
  }
  return {
    request,
    message,
    org: auth.org ? { slug: auth.org.slug, name: auth.org.name } : null,
    role: auth.role,
  };
});

/** Approve or deny. Approval is for the org the browser session is currently in. */
export const POST = route(async (req) => {
  const auth = await requireSession(req);
  await limit(auth);
  const body = parse(decideSchema, await readJson(req));
  const access = requireOrg(auth, auth.org?.id ?? '', 'viewer');
  return decideDeviceRequest(auth, access, body.code, body.decision);
});
