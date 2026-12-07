import {
  authenticateSdkRequest,
  corsPreflight,
  getPublishedRuleset,
  parse,
  readJson,
  recordTelemetryBatch,
  route,
  z,
} from '../shared.ts';
import { badRequest } from '@/server/errors.ts';

/**
 * Most a single flush may report for one flag and variation. Browser keys are public, so their
 * ceiling is far lower: a tab cannot honestly evaluate one flag 100,000 times in 15 seconds.
 */
const MAX_COUNT = { server: 10_000_000, client: 100_000 } as const;

// Strict schema: only flagKey, variationKey, and count. Never accept user keys or attributes.
const telemetrySchema = z
  .object({
    environmentKey: z.string().min(1).max(64),
    rulesetVersion: z.number().int().nonnegative(),
    counts: z
      .array(
        z
          .object({
            flagKey: z.string().min(1).max(64),
            variationKey: z.string().min(1).max(64),
            count: z.number().int().positive().max(10_000_000),
          })
          .strict(),
      )
      .max(500),
  })
  .strict();

export const POST = route(
  async (req) => {
    const sdk = await authenticateSdkRequest(req);
    const body = parse(telemetrySchema, await readJson(req));
    const { ruleset } = await getPublishedRuleset(sdk.environmentId, sdk.kind);
    if (body.environmentKey !== ruleset.environmentKey) {
      throw badRequest(`This key belongs to the "${ruleset.environmentKey}" environment, not "${body.environmentKey}"`);
    }

    // Keep only flags and variations this key can actually be served, merging duplicates.
    const merged = new Map<string, { flagKey: string; variationKey: string; count: number }>();
    for (const entry of body.counts) {
      const flag = ruleset.flags[entry.flagKey];
      if (!flag || !flag.variations.some((v) => v.key === entry.variationKey)) continue;
      const id = `${entry.flagKey}\u0000${entry.variationKey}`;
      const prev = merged.get(id);
      const count = Math.min((prev?.count ?? 0) + entry.count, MAX_COUNT[sdk.kind]);
      merged.set(id, { flagKey: entry.flagKey, variationKey: entry.variationKey, count });
    }
    const accepted = [...merged.values()];
    await recordTelemetryBatch(sdk.orgId, sdk.environmentId, accepted);
    return { ok: true, accepted: accepted.length, ignored: body.counts.length - accepted.length };
  },
  { csrf: false, cors: true },
);

export const OPTIONS = corsPreflight;
