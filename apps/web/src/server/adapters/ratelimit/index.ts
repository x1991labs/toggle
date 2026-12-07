import { getBindings } from '../cloudflare/index.ts';

const buckets = new Map<string, { count: number; resetAt: number }>();

export async function checkRateLimit(
  limiter: 'sdk' | 'auth',
  key: string,
  limit = limiter === 'sdk' ? 600 : 30,
  windowMs = 60_000,
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const bindings = getBindings();
  const cfLimiter = limiter === 'sdk' ? bindings?.SDK_RATE_LIMITER : bindings?.AUTH_RATE_LIMITER;
  if (cfLimiter) {
    const res = await cfLimiter.limit({ key });
    return { allowed: res.success, retryAfterSeconds: res.success ? 0 : 60 };
  }

  const now = Date.now();
  const bucketKey = `${limiter}:${key}`;
  const entry = buckets.get(bucketKey);
  if (!entry || entry.resetAt <= now) {
    buckets.set(bucketKey, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSeconds: 0 };
  }
  entry.count++;
  if (entry.count > limit) {
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}
