import { evaluateAll, evaluateFlag, type JsonValue } from '@x1991/toggle-engine';
import { z } from 'zod';
import { checkRateLimit } from '@/server/adapters/ratelimit/index.ts';
import { getPublishedRuleset } from '@/server/compiler.ts';
import { config } from '@/server/env.ts';
import { rateLimited, serviceUnavailable, unauthorized } from '@/server/errors.ts';
import { bearer, clientIp, corsPreflight, parse, readJson, route } from '@/server/http.ts';
import { runDueSchedulesForSdk } from '@/server/schedules.ts';
import { resolveSdkKey, type ResolvedSdkKey } from '@/server/sdk-keys.ts';
import { getMonthlyEvaluationUsage, recordTelemetryBatch } from '@/server/telemetry.ts';

export async function authenticateSdkRequest(req: Request): Promise<ResolvedSdkKey> {
  if (!config.sdkDeliveryEnabled) {
    throw serviceUnavailable(
      'sdk_delivery_disabled',
      'SDK delivery is disabled on this deployment. Ask the operator to set TOGGLE_SDK_DELIVERY=1.',
    );
  }
  const rawKey = bearer(req) ?? req.headers.get('x-toggle-key');
  if (!rawKey) {
    throw unauthorized(
      'Missing SDK key: send Authorization: Bearer <key> or X-Toggle-Key. See https://toggle.x1991labs.com/setup.md',
    );
  }

  const ip = clientIp(req) ?? 'unknown';
  const rl = await checkRateLimit('sdk', `${rawKey.slice(0, 14)}:${ip}`, 600, 60_000);
  if (!rl.allowed) {
    throw rateLimited(
      rl.retryAfterSeconds,
      `Too many requests for this SDK key; retry after ${rl.retryAfterSeconds} s. One client per process polls well under the 600/min limit.`,
    );
  }

  const resolved = await resolveSdkKey(rawKey);
  if (!resolved) {
    throw unauthorized(
      'SDK key not recognised: it is mistyped, revoked, or belongs to another Toggle server. Check the variable in your env file, or create a key with: npx -y @x1991/toggle-cli keys create --write .env.local. Docs: https://toggle.x1991labs.com/docs/sdk-javascript#errors',
    );
  }
  // Scheduled changes have no process of their own on Workers: SDK polling publishes due ones,
  // throttled per environment and isolate, before the ruleset is read. Never fails the request.
  await runDueSchedulesForSdk(resolved.environmentId);
  return resolved;
}

export async function buildQuotaHeaders(resolved: ResolvedSdkKey): Promise<Record<string, string>> {
  const usage = await getMonthlyEvaluationUsage(resolved.orgId, resolved.plan).catch(() => null);
  if (usage?.softExceeded) {
    return { 'X-Toggle-Quota-Warning': 'monthly-evaluation-soft-limit-exceeded' };
  }
  return {};
}

export { corsPreflight, evaluateAll, evaluateFlag, getPublishedRuleset, parse, readJson, recordTelemetryBatch, route, z, type JsonValue };
