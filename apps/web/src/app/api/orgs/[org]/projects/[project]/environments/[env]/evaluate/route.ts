import { evaluateAll, evaluateFlag, type CompiledFlag, type JsonValue, type RulesetV1 } from '@x1991/toggle-engine';
import { z } from 'zod';
import { requireAuth, requireEnvironment } from '@/server/access.ts';
import { getPublishedRuleset } from '@/server/compiler.ts';
import { badRequest } from '@/server/errors.ts';
import { draftSchema } from '@/server/flag-schemas.ts';
import { parse, readJson, route } from '@/server/http.ts';

const schema = z.object({
  flagKey: z.string().min(1).max(64).optional(),
  defaultValue: z.unknown().optional(),
  /** Unsaved edits for `flagKey`. When present they replace the published config for this one call. */
  draft: draftSchema.optional(),
  context: z.object({
    key: z.string().min(1).max(256),
    kind: z.string().min(1).max(64).optional(),
    attributes: z.record(z.string(), z.unknown()).optional(),
  }),
});

function withDraft(ruleset: RulesetV1, flagKey: string, draft: z.infer<typeof draftSchema>): RulesetV1 {
  const flag = ruleset.flags[flagKey];
  if (!flag) return ruleset;
  const next: CompiledFlag = {
    ...flag,
    ...(draft.enabled !== undefined ? { enabled: draft.enabled } : {}),
    ...(draft.offVariation !== undefined ? { offVariation: draft.offVariation } : {}),
    ...(draft.defaultServe !== undefined ? { defaultServe: draft.defaultServe as CompiledFlag['defaultServe'] } : {}),
    ...(draft.targets !== undefined ? { targets: draft.targets } : {}),
    ...(draft.rules !== undefined ? { rules: draft.rules as CompiledFlag['rules'] } : {}),
    ...(draft.prerequisites !== undefined ? { prerequisites: draft.prerequisites } : {}),
  };
  const known = new Set(next.variations.map((v) => v.key));
  const serves = [next.offVariation, ...Object.keys(next.targets)];
  const collect = (s: CompiledFlag['defaultServe']) =>
    s.kind === 'variation' ? [s.variation] : s.weights.map((w) => w.variation);
  serves.push(...collect(next.defaultServe), ...next.rules.flatMap((r) => collect(r.serve)));
  const unknown = serves.find((key) => !known.has(key));
  if (unknown) throw badRequest(`Unknown variation "${unknown}"`);
  return { ...ruleset, flags: { ...ruleset.flags, [flagKey]: next } };
}

export const POST = route(async (req, params: { org: string; project: string; env: string }) => {
  const auth = await requireAuth(req);
  const access = await requireEnvironment(auth, params.org, params.project, params.env, 'viewer');
  const body = parse(schema, await readJson(req));
  const snapshot = await getPublishedRuleset(access.environment.id, 'server');
  const ctx = {
    key: body.context.key,
    kind: body.context.kind,
    attributes: body.context.attributes as Record<string, JsonValue> | undefined,
  };
  if (body.flagKey) {
    const ruleset = body.draft ? withDraft(snapshot.ruleset, body.flagKey, body.draft) : snapshot.ruleset;
    const result = evaluateFlag(
      ruleset,
      body.flagKey,
      ctx,
      (body.defaultValue === undefined ? false : body.defaultValue) as JsonValue,
    );
    return { rulesetVersion: snapshot.version, draft: Boolean(body.draft), result };
  }
  return { rulesetVersion: snapshot.version, flags: evaluateAll(snapshot.ruleset, ctx) };
});
