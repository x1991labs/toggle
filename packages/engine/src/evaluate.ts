import { computeBucket } from './hash.ts';
import { compareSemver, parseSemver } from './semver.ts';
import type {
  Clause,
  CompiledFlag,
  CompiledSegment,
  EvaluationContext,
  EvaluationDetail,
  FlagValueType,
  JsonValue,
  RulesetV1,
  ServeSpec,
  Variation,
} from './types.ts';

/**
 * `map[key]`, but only for keys the map defines itself. A plain object also answers
 * inherited names such as "constructor", which are valid flag and segment keys.
 */
export function ownEntry<T>(map: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Checks whether a runtime JSON value matches the expected flag valueType / defaultValue type.
 */
export function matchesFlagType(value: JsonValue, expected: FlagValueType): boolean {
  switch (expected) {
    case 'boolean':
      return typeof value === 'boolean';
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'json':
      return value !== undefined;
  }
}

export function inferValueType(value: JsonValue): FlagValueType {
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number') return 'number';
  return 'json';
}

function getContextAttribute(context: EvaluationContext, attribute: string): JsonValue | undefined {
  if (attribute === 'key') return context.key;
  if (attribute === 'kind') return context.kind ?? 'user';
  const attrs = context.attributes;
  if (!attrs) return undefined;
  if (Object.prototype.hasOwnProperty.call(attrs, attribute)) {
    return attrs[attribute];
  }
  // Support dotted paths into nested attribute objects (e.g. "org.plan")
  if (attribute.includes('.')) {
    const parts = attribute.split('.');
    let cursor: unknown = attrs;
    for (const part of parts) {
      if (!isPlainObject(cursor) || !Object.prototype.hasOwnProperty.call(cursor, part)) {
        return undefined;
      }
      cursor = cursor[part];
    }
    return cursor as JsonValue;
  }
  return undefined;
}

function jsonEqual(a: JsonValue, b: JsonValue): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, idx) => jsonEqual(item, b[idx]!));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    return keysA.every(
      (k) => Object.prototype.hasOwnProperty.call(b, k) && jsonEqual(a[k] as JsonValue, b[k] as JsonValue),
    );
  }
  return false;
}

function asNumber(value: JsonValue | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return null;
}

function asString(value: JsonValue | undefined): string | null {
  if (typeof value === 'string') return value;
  return null;
}

/**
 * Matches a context against a list of target keys. Plain entries (`"u1"`) match a
 * context of any kind with that key. Kind-qualified entries (`"organization:acme"`)
 * match only contexts of that kind. An entry is also compared with the whole
 * context key, so keys that themselves contain a colon keep matching as before.
 */
export function matchesTargetList(list: readonly string[] | undefined, context: EvaluationContext): boolean {
  if (!Array.isArray(list) || list.length === 0) return false;
  if (list.includes(context.key)) return true;
  return list.includes(`${context.kind ?? 'user'}:${context.key}`);
}

function evaluateSegment(
  segment: CompiledSegment,
  context: EvaluationContext,
  segments: Record<string, CompiledSegment>,
  visitedSegments: Set<string>,
): boolean {
  if (visitedSegments.has(segment.key)) return false;
  if (matchesTargetList(segment.excludedKeys, context)) return false;
  if (matchesTargetList(segment.includedKeys, context)) return true;

  visitedSegments.add(segment.key);
  try {
    for (const rule of segment.rules) {
      if (rule.clauses.length > 0 && rule.clauses.every((c) => evaluateClause(c, context, segments, visitedSegments))) {
        return true;
      }
    }
    return false;
  } finally {
    visitedSegments.delete(segment.key);
  }
}

function evaluateClauseRaw(
  clause: Clause,
  context: EvaluationContext,
  segments: Record<string, CompiledSegment>,
  visitedSegments: Set<string>,
): boolean {
  if (clause.operator === 'segment_match' || clause.operator === 'not_segment_match') {
    const matched = clause.values.some((v) => {
      if (typeof v !== 'string') return false;
      const seg = ownEntry(segments, v);
      if (!seg) return false;
      return evaluateSegment(seg, context, segments, visitedSegments);
    });
    return clause.operator === 'segment_match' ? matched : !matched;
  }

  const actual = getContextAttribute(context, clause.attribute);

  if (clause.operator === 'exists') {
    return actual !== undefined && actual !== null;
  }

  if (actual === undefined) return false;

  switch (clause.operator) {
    case 'eq':
      return clause.values.some((target) => jsonEqual(actual, target));
    case 'neq':
      return !clause.values.some((target) => jsonEqual(actual, target));
    case 'in':
      return clause.values.some((target) => jsonEqual(actual, target));
    case 'not_in':
      return !clause.values.some((target) => jsonEqual(actual, target));
    case 'contains': {
      if (typeof actual === 'string') {
        return clause.values.some((v) => typeof v === 'string' && actual.includes(v));
      }
      if (Array.isArray(actual)) {
        return clause.values.some((v) => actual.some((item) => jsonEqual(item, v)));
      }
      return false;
    }
    case 'starts_with': {
      const s = asString(actual);
      if (s === null) return false;
      return clause.values.some((v) => typeof v === 'string' && s.startsWith(v));
    }
    case 'ends_with': {
      const s = asString(actual);
      if (s === null) return false;
      return clause.values.some((v) => typeof v === 'string' && s.endsWith(v));
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const num = asNumber(actual);
      if (num === null) return false;
      return clause.values.some((v) => {
        const target = asNumber(v);
        if (target === null) return false;
        if (clause.operator === 'gt') return num > target;
        if (clause.operator === 'gte') return num >= target;
        if (clause.operator === 'lt') return num < target;
        return num <= target;
      });
    }
    case 'semver_eq':
    case 'semver_gt':
    case 'semver_gte':
    case 'semver_lt':
    case 'semver_lte': {
      const s = asString(actual);
      if (s === null) return false;
      const actualSv = parseSemver(s);
      if (!actualSv) return false;
      return clause.values.some((v) => {
        if (typeof v !== 'string') return false;
        const targetSv = parseSemver(v);
        if (!targetSv) return false;
        const cmp = compareSemver(actualSv, targetSv);
        if (clause.operator === 'semver_eq') return cmp === 0;
        if (clause.operator === 'semver_gt') return cmp > 0;
        if (clause.operator === 'semver_gte') return cmp >= 0;
        if (clause.operator === 'semver_lt') return cmp < 0;
        return cmp <= 0;
      });
    }
  }
}

function evaluateClause(
  clause: Clause,
  context: EvaluationContext,
  segments: Record<string, CompiledSegment>,
  visitedSegments: Set<string>,
): boolean {
  const result = evaluateClauseRaw(clause, context, segments, visitedSegments);
  return clause.negate ? !result : result;
}

/** Result of resolving a serve spec: a variation, or "this context cannot be bucketed". */
type ServeResolution = { variationKey: string; bucket?: number } | { bucketByMissing: true } | null;

/**
 * Reads the value used to bucket a context. Strings, finite numbers and booleans are
 * used as-is; a missing, null, empty or structured value means "cannot be bucketed".
 */
function bucketValue(context: EvaluationContext, attribute: string): string | null {
  // The default bucketing attribute always exists, so default rollouts never change.
  if (attribute === 'key') return context.key;
  const raw = getContextAttribute(context, attribute);
  if (typeof raw === 'string') return raw.length > 0 ? raw : null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? String(raw) : null;
  if (typeof raw === 'boolean') return String(raw);
  return null;
}

function resolveServe(flag: CompiledFlag, serve: ServeSpec, context: EvaluationContext): ServeResolution {
  if (serve.kind === 'variation') {
    return { variationKey: serve.variation };
  }
  if (serve.weights.length === 0) return null;
  const bucketStr = bucketValue(context, serve.bucketBy || 'key');
  // Never fall back to the context key: for a rollout by `orgId` that would split
  // an organisation's users across variations. The context is outside the rollout.
  if (bucketStr === null) return { bucketByMissing: true };

  const bucket = computeBucket(flag.key, flag.salt, bucketStr);
  let cumulative = 0;
  for (const w of serve.weights) {
    cumulative += Math.max(0, w.weight);
    if (bucket < cumulative) {
      return { variationKey: w.variation, bucket };
    }
  }
  // Defensive fallback to the last non-zero weight if weights fell slightly short
  const last = serve.weights[serve.weights.length - 1];
  return last ? { variationKey: last.variation, bucket } : null;
}

function findVariation(flag: CompiledFlag, variationKey: string): Variation | undefined {
  return flag.variations.find((v) => v.key === variationKey);
}

function evaluateCompiledFlag(
  ruleset: RulesetV1,
  flag: CompiledFlag,
  context: EvaluationContext,
  visitedFlags: Set<string>,
):
  | { variation: Variation; reason: EvaluationDetail['reason']; ruleId?: string; bucket?: number; errorCode?: string }
  | { errorCode: string; reason: EvaluationDetail['reason']; failed: true } {
  if (visitedFlags.has(flag.key)) {
    return { errorCode: 'PREREQUISITE_CYCLE', reason: 'ERROR', failed: true };
  }
  visitedFlags.add(flag.key);

  try {
    // 1. Kill switch
    if (!flag.enabled) {
      const offVar = findVariation(flag, flag.offVariation);
      if (!offVar) return { errorCode: 'INVALID_OFF_VARIATION', reason: 'ERROR', failed: true };
      return { variation: offVar, reason: 'OFF' };
    }

    // 2. Prerequisites
    for (const prereq of flag.prerequisites) {
      const parentFlag = ownEntry(ruleset.flags, prereq.flagKey);
      if (!parentFlag) {
        const offVar = findVariation(flag, flag.offVariation);
        if (!offVar) return { errorCode: 'PREREQUISITE_MISSING', reason: 'ERROR', failed: true };
        return { variation: offVar, reason: 'PREREQUISITE_FAILED' };
      }
      const parentRes = evaluateCompiledFlag(ruleset, parentFlag, context, visitedFlags);
      if ('failed' in parentRes) {
        if (parentRes.errorCode === 'PREREQUISITE_CYCLE') {
          return parentRes;
        }
        const offVar = findVariation(flag, flag.offVariation);
        if (!offVar) return { errorCode: 'PREREQUISITE_ERROR', reason: 'ERROR', failed: true };
        return { variation: offVar, reason: 'PREREQUISITE_FAILED' };
      }
      if (!parentFlag.enabled || parentRes.variation.key !== prereq.variation) {
        const offVar = findVariation(flag, flag.offVariation);
        if (!offVar) return { errorCode: 'INVALID_OFF_VARIATION', reason: 'ERROR', failed: true };
        return { variation: offVar, reason: 'PREREQUISITE_FAILED' };
      }
    }

    // 3. Explicit individual target overrides
    for (const [variationKey, keys] of Object.entries(flag.targets)) {
      if (matchesTargetList(keys, context)) {
        const matchedVar = findVariation(flag, variationKey);
        if (matchedVar) {
          return { variation: matchedVar, reason: 'TARGET_MATCH' };
        }
      }
    }

    // 4. Ordered targeting rules
    const visitedSegments = new Set<string>();
    for (const rule of flag.rules) {
      if (rule.clauses.length > 0 && rule.clauses.every((c) => evaluateClause(c, context, ruleset.segments, visitedSegments))) {
        const resolved = resolveServe(flag, rule.serve, context);
        // A rollout rule whose bucketBy attribute is missing does not match this context.
        if (resolved && 'variationKey' in resolved) {
          const matchedVar = findVariation(flag, resolved.variationKey);
          if (matchedVar) {
            return {
              variation: matchedVar,
              reason: 'RULE_MATCH',
              ruleId: rule.id,
              ...(resolved.bucket !== undefined ? { bucket: resolved.bucket } : {}),
            };
          }
        }
      }
    }

    // 5. Default fallthrough
    const fallthrough = resolveServe(flag, flag.defaultServe, context);
    if (!fallthrough) return { errorCode: 'INVALID_DEFAULT_SERVE', reason: 'ERROR', failed: true };
    if ('bucketByMissing' in fallthrough) {
      // Outside the default rollout: serve what the flag serves when it is off.
      const offVar = findVariation(flag, flag.offVariation);
      if (!offVar) return { errorCode: 'INVALID_OFF_VARIATION', reason: 'ERROR', failed: true };
      return { variation: offVar, reason: 'FALLTHROUGH', errorCode: 'BUCKET_BY_MISSING' };
    }
    const defaultVar = findVariation(flag, fallthrough.variationKey);
    if (!defaultVar) return { errorCode: 'INVALID_VARIATION', reason: 'ERROR', failed: true };
    return {
      variation: defaultVar,
      reason: 'FALLTHROUGH',
      ...(fallthrough.bucket !== undefined ? { bucket: fallthrough.bucket } : {}),
    };
  } finally {
    visitedFlags.delete(flag.key);
  }
}

/**
 * Deterministically evaluates a single flag for a context, never throwing.
 * If the flag is missing, malformed, or returns a different type than `defaultValue`,
 * `defaultValue` is returned with the appropriate reason and errorCode.
 */
export function evaluateFlag<T extends JsonValue>(
  ruleset: RulesetV1 | null | undefined,
  flagKey: string,
  context: EvaluationContext,
  defaultValue: T,
): EvaluationDetail<T> {
  if (!ruleset || ruleset.schema !== 'toggle.ruleset/v1') {
    return {
      key: flagKey,
      value: defaultValue,
      variation: null,
      reason: 'ERROR',
      flagVersion: 0,
      errorCode: 'RULESET_NOT_READY',
    };
  }

  const flag = ownEntry(ruleset.flags, flagKey);
  if (!flag) {
    return {
      key: flagKey,
      value: defaultValue,
      variation: null,
      reason: 'FLAG_NOT_FOUND',
      flagVersion: 0,
      errorCode: 'FLAG_NOT_FOUND',
    };
  }

  try {
    const result = evaluateCompiledFlag(ruleset, flag, context, new Set<string>());
    if ('failed' in result) {
      return {
        key: flagKey,
        value: defaultValue,
        variation: null,
        reason: result.reason,
        flagVersion: flag.version,
        errorCode: result.errorCode,
      };
    }

    const expectedType = inferValueType(defaultValue);
    // Allow null/object/array under 'json' when defaultValue is null/object/array
    const typeMatches =
      expectedType === 'json' ? flag.valueType === 'json' : matchesFlagType(result.variation.value, expectedType);

    if (!typeMatches) {
      return {
        key: flagKey,
        value: defaultValue,
        variation: null,
        reason: 'TYPE_MISMATCH',
        flagVersion: flag.version,
        errorCode: 'TYPE_MISMATCH',
      };
    }

    return {
      key: flagKey,
      value: result.variation.value as T,
      variation: result.variation.key,
      reason: result.reason,
      ...(result.ruleId ? { ruleId: result.ruleId } : {}),
      ...(result.bucket !== undefined ? { bucket: result.bucket } : {}),
      flagVersion: flag.version,
      ...(result.errorCode ? { errorCode: result.errorCode } : {}),
    };
  } catch {
    return {
      key: flagKey,
      value: defaultValue,
      variation: null,
      reason: 'ERROR',
      flagVersion: flag.version,
      errorCode: 'EVALUATION_FAILED',
    };
  }
}

/**
 * Evaluates all flags in a ruleset for a given context.
 */
export function evaluateAll(
  ruleset: RulesetV1 | null | undefined,
  context: EvaluationContext,
): Record<string, EvaluationDetail<JsonValue>> {
  if (!ruleset || ruleset.schema !== 'toggle.ruleset/v1') return {};
  const out: Record<string, EvaluationDetail<JsonValue>> = {};
  for (const [key, flag] of Object.entries(ruleset.flags)) {
    const fallback = findVariation(flag, flag.offVariation)?.value ?? flag.variations[0]?.value ?? null;
    out[key] = evaluateFlag(ruleset, key, context, fallback);
  }
  return out;
}
