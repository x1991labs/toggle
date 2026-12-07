/**
 * Contract and domain types for Toggle's deterministic flag evaluation engine.
 * Shared across the server compiler, Edge delivery, browser demo, and SDKs.
 */

export type FlagValueType = 'boolean' | 'string' | 'number' | 'json';

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export interface Variation {
  /** Unique within the flag (e.g. "on", "off", "control", "v2"). */
  key: string;
  value: JsonValue;
  name?: string;
  description?: string;
}

export type Operator =
  | 'eq'
  | 'neq'
  | 'in'
  | 'not_in'
  | 'contains'
  | 'starts_with'
  | 'ends_with'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'semver_eq'
  | 'semver_gt'
  | 'semver_gte'
  | 'semver_lt'
  | 'semver_lte'
  | 'segment_match'
  | 'not_segment_match'
  | 'exists';

export interface Clause {
  /** Attribute name from EvaluationContext (`key`, `kind`, or path inside `attributes`). */
  attribute: string;
  operator: Operator;
  /** Target comparison values (for `segment_match` / `not_segment_match`, segment keys). */
  values: JsonValue[];
  /** Optional negation applied after operator evaluation. */
  negate?: boolean;
}

export interface RolloutWeight {
  variation: string;
  /** Weight in 0..100000 (represents 0.000% to 100.000%, allowing 0.001% granularity). */
  weight: number;
}

export type ServeSpec =
  | { kind: 'variation'; variation: string }
  | {
      kind: 'rollout';
      /**
       * Context attribute used for bucketing (defaults to "key"). When the context has
       * no usable value for it (missing, null, empty string, object or array), the
       * context is outside the rollout: a rule with this serve does not match, and a
       * default serve returns the off variation with `errorCode: 'BUCKET_BY_MISSING'`.
       */
      bucketBy?: string;
      weights: RolloutWeight[];
    };

export interface TargetingRule {
  id: string;
  description?: string;
  clauses: Clause[];
  serve: ServeSpec;
}

export interface Prerequisite {
  flagKey: string;
  variation: string;
}

export interface CompiledFlag {
  key: string;
  valueType: FlagValueType;
  enabled: boolean;
  offVariation: string;
  defaultServe: ServeSpec;
  variations: Variation[];
  /**
   * Explicit per-context-key overrides: variationKey -> list of target entries.
   * A plain entry (`"u1"`) matches any context kind with that key; a kind-qualified
   * entry (`"organization:acme"`) matches only contexts of that kind.
   */
  targets: Record<string, string[]>;
  rules: TargetingRule[];
  prerequisites: Prerequisite[];
  /** Per-environment salt mixed into MurmurHash3 bucketing. */
  salt: string;
  version: number;
  clientSideAvailable: boolean;
}

export interface CompiledSegment {
  key: string;
  /** Target entries, plain (`"u1"`, any kind) or kind-qualified (`"organization:acme"`). */
  includedKeys: string[];
  /** Target entries, plain or kind-qualified. Exclusion wins over inclusion and rules. */
  excludedKeys: string[];
  rules: Array<{
    id: string;
    clauses: Clause[];
  }>;
  version: number;
}

export interface RulesetV1 {
  schema: 'toggle.ruleset/v1';
  projectKey: string;
  environmentKey: string;
  version: number;
  generatedAt: string;
  flags: Record<string, CompiledFlag>;
  segments: Record<string, CompiledSegment>;
}

export interface EvaluationContext {
  /** Primary targeting key (e.g. user ID, org ID, device ID). */
  key: string;
  /** Optional context kind (e.g. "user", "organization"). Defaults to "user". */
  kind?: string;
  /** Arbitrary attributes for targeting rules (email, plan, country, appVersion, etc.). */
  attributes?: Record<string, JsonValue>;
}

export type EvaluationReason =
  | 'OFF'
  | 'TARGET_MATCH'
  | 'RULE_MATCH'
  | 'PREREQUISITE_FAILED'
  | 'FALLTHROUGH'
  | 'FLAG_NOT_FOUND'
  | 'TYPE_MISMATCH'
  | 'ERROR';

export interface EvaluationDetail<T extends JsonValue = JsonValue> {
  key: string;
  value: T;
  variation: string | null;
  reason: EvaluationReason;
  ruleId?: string;
  /** Deterministic bucket in 0..99999 when a percentage rollout ran. */
  bucket?: number;
  flagVersion: number;
  /**
   * Set when evaluation failed (with `reason: 'ERROR'` and friends), or as a
   * non-fatal hint: `BUCKET_BY_MISSING` means the default rollout could not bucket
   * the context and the off variation was served.
   */
  errorCode?: string;
}
