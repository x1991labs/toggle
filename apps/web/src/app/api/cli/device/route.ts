import { z } from 'zod';
import { checkRateLimit } from '@/server/adapters/ratelimit/index.ts';
import { cleanClientName, createDeviceAuthorization } from '@/server/cli-device.ts';
import { rateLimited } from '@/server/errors.ts';
import { appOrigin, clientIp, json, parse, readOptionalJson, route } from '@/server/http.ts';

const schema = z.object({ clientName: z.string().max(200).optional() }).passthrough();

/** Starts a CLI sign-in. No credentials: the user approves it in the browser. */
export const POST = route(
  async (req) => {
    const rl = await checkRateLimit('auth', `cli_device:${clientIp(req) ?? 'unknown'}`, 30, 60_000);
    if (!rl.allowed) throw rateLimited(rl.retryAfterSeconds);
    const body = parse(schema, await readOptionalJson(req));
    return json(await createDeviceAuthorization(appOrigin(req), cleanClientName(body.clientName)));
  },
  // Called by the CLI, which has no browser origin and no cookies.
  { csrf: false },
);
