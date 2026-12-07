import {
  authenticateSdkRequest,
  corsPreflight,
  buildQuotaHeaders,
  evaluateAll,
  evaluateFlag,
  getPublishedRuleset,
  parse,
  readJson,
  recordTelemetryBatch,
  route,
  z,
  type JsonValue,
} from '../shared.ts';

const evaluateSchema = z.object({
  flagKey: z.string().min(1).max(64).optional(),
  defaultValue: z.unknown().optional(),
  context: z.object(
    {
      key: z.string({ error: 'context.key must be a string, e.g. {"context":{"key":"user-id"}}' }).min(1).max(256),
      kind: z.string().min(1).max(64).optional(),
      attributes: z.record(z.string(), z.unknown()).optional(),
    },
    { error: 'expected an object: send {"context":{"key":"user-id"}}' },
  ),
});

export const POST = route(
  async (req) => {
    const sdk = await authenticateSdkRequest(req);
    const body = parse(evaluateSchema, await readJson(req));
    const snapshot = await getPublishedRuleset(sdk.environmentId, sdk.kind);
    const quotaHeaders = await buildQuotaHeaders(sdk);
    const ctx = {
      key: body.context.key,
      kind: body.context.kind,
      attributes: body.context.attributes as Record<string, JsonValue> | undefined,
    };

    if (body.flagKey) {
      const flag = snapshot.ruleset.flags[body.flagKey];
      const typedDefault = flag?.valueType === 'string' ? '' : flag?.valueType === 'number' ? 0 : flag?.valueType === 'json' ? null : false;
      const fallback = (body.defaultValue === undefined ? typedDefault : body.defaultValue) as JsonValue;
      const detail = evaluateFlag(snapshot.ruleset, body.flagKey, ctx, fallback);
      if (detail.variation) {
        void recordTelemetryBatch(sdk.orgId, sdk.environmentId, [
          { flagKey: detail.key, variationKey: detail.variation, count: 1 },
        ]).catch(() => {});
      }
      return new Response(JSON.stringify({ rulesetVersion: snapshot.version, result: detail }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          ...quotaHeaders,
        },
      });
    }

    const results = evaluateAll(snapshot.ruleset, ctx);
    const counts = Object.values(results)
      .filter((d) => Boolean(d.variation))
      .map((d) => ({ flagKey: d.key, variationKey: d.variation!, count: 1 }));
    if (counts.length > 0) {
      void recordTelemetryBatch(sdk.orgId, sdk.environmentId, counts).catch(() => {});
    }

    return new Response(JSON.stringify({ rulesetVersion: snapshot.version, flags: results }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...quotaHeaders,
      },
    });
  },
  { csrf: false, cors: true },
);

export const OPTIONS = corsPreflight;
