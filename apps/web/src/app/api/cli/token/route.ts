import { z } from 'zod';
import { checkRateLimit } from '@/server/adapters/ratelimit/index.ts';
import { exchangeDeviceCode } from '@/server/cli-device.ts';
import { rateLimited } from '@/server/errors.ts';
import { clientIp, parse, readJson, route } from '@/server/http.ts';

const schema = z.object({ deviceCode: z.string().min(1).max(200) });

/**
 * The CLI polls this every `interval` seconds:
 * 428 authorization_pending, 403 access_denied, 410 expired_token, or 200 with the token (once).
 */
export const POST = route(
  async (req) => {
    const rl = await checkRateLimit('sdk', `cli_token:${clientIp(req) ?? 'unknown'}`, 600, 60_000);
    if (!rl.allowed) throw rateLimited(rl.retryAfterSeconds);
    const { deviceCode } = parse(schema, await readJson(req));
    return exchangeDeviceCode(deviceCode);
  },
  { csrf: false },
);
