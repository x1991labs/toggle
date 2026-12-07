/**
 * Plain-English descriptions of a flag's targeting, shared by the flag page,
 * the copy-between-environments diff and scheduled change summaries.
 */
import type { Clause, JsonValue, Operator, Prerequisite, ServeSpec, TargetingRule, Variation } from '@x1991/toggle-engine';

export const ROLLOUT_SCALE = 100_000;

export const OPERATOR_LABELS: Record<Operator, string> = {
  eq: 'is',
  neq: 'is not',
  in: 'is one of',
  not_in: 'is not one of',
  contains: 'contains',
  starts_with: 'starts with',
  ends_with: 'ends with',
  gt: 'is greater than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
  semver_eq: 'version is',
  semver_gt: 'version is newer than',
  semver_gte: 'version is at least',
  semver_lt: 'version is older than',
  semver_lte: 'version is at most',
  segment_match: 'is in segment',
  not_segment_match: 'is not in segment',
  exists: 'is set',
};

/** Operators grouped the way people think about them, for the operator picker. */
export const OPERATOR_GROUPS: Array<{ label: string; operators: Operator[] }> = [
  { label: 'Text', operators: ['eq', 'neq', 'in', 'not_in', 'contains', 'starts_with', 'ends_with'] },
  { label: 'Number', operators: ['gt', 'gte', 'lt', 'lte'] },
  { label: 'Version', operators: ['semver_eq', 'semver_gt', 'semver_gte', 'semver_lt', 'semver_lte'] },
  { label: 'Segment', operators: ['segment_match', 'not_segment_match'] },
  { label: 'Presence', operators: ['exists'] },
];

export const NUMBER_OPERATORS: ReadonlySet<Operator> = new Set(['gt', 'gte', 'lt', 'lte']);
export const VERSION_OPERATORS: ReadonlySet<Operator> = new Set([
  'semver_eq',
  'semver_gt',
  'semver_gte',
  'semver_lt',
  'semver_lte',
]);
export const SEGMENT_OPERATORS: ReadonlySet<Operator> = new Set(['segment_match', 'not_segment_match']);

/** Attributes most apps send, offered before the project has used any. */
export const COMMON_ATTRIBUTES = ['key', 'email', 'plan', 'country', 'appVersion'];

export function isSegmentClause(clause: Pick<Clause, 'operator'>): boolean {
  return SEGMENT_OPERATORS.has(clause.operator);
}

/** A rule's plain name: what the person called it, or its position. Never the id. */
export function ruleName(rule: Pick<TargetingRule, 'description'>, index: number): string {
  const name = rule.description?.trim();
  return name ? name : `Rule ${index + 1}`;
}

function formatValue(value: JsonValue): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function joinList(items: string[], last = 'or'): string {
  if (items.length <= 1) return items[0] ?? '';
  if (items.length === 2) return `${items[0]} ${last} ${items[1]}`;
  return `${items.slice(0, -1).join(', ')} ${last} ${items[items.length - 1]}`;
}

export function describeClause(clause: Clause): string {
  const values = clause.values.map(formatValue);
  if (isSegmentClause(clause)) {
    const verb = clause.operator === 'segment_match' ? 'is in' : 'is not in';
    return `user ${verb} ${values.length > 1 ? 'segments' : 'segment'} ${joinList(values)}`;
  }
  const subject = clause.attribute || 'attribute';
  if (clause.operator === 'exists') return `${subject} is set`;
  let op = OPERATOR_LABELS[clause.operator];
  if (clause.operator === 'eq' && values.length > 1) op = 'is one of';
  if (clause.operator === 'neq' && values.length > 1) op = 'is not one of';
  return `${subject} ${op} ${joinList(values)}`;
}

export function variationLabel(key: string, variations: Variation[]): string {
  return variations.some((v) => v.key === key) ? key : `${key} (missing)`;
}

/** "on", or "on for 25%, off for 75%". */
export function describeServe(serve: ServeSpec, variations: Variation[]): string {
  if (serve.kind === 'variation') return variationLabel(serve.variation, variations);
  const parts = serve.weights
    .filter((w) => w.weight > 0)
    .map((w) => `${variationLabel(w.variation, variations)} for ${formatPercent(w.weight)}`);
  return parts.length > 0 ? parts.join(', ') : 'nothing';
}

/** Shorter form for the one-line summary: "on for 25%" for a two-way split. */
export function describeServeShort(serve: ServeSpec, variations: Variation[]): string {
  if (serve.kind === 'variation') return variationLabel(serve.variation, variations);
  const live = serve.weights.filter((w) => w.weight > 0);
  if (live.length === 1) return variationLabel(live[0]!.variation, variations);
  if (live.length === 2) return `${variationLabel(live[0]!.variation, variations)} for ${formatPercent(live[0]!.weight)}`;
  return describeServe(serve, variations);
}

export function formatPercent(weight: number): string {
  const pct = (weight / ROLLOUT_SCALE) * 100;
  return `${Number.isInteger(pct) ? pct : pct.toFixed(1)}%`;
}

export function describeRule(rule: TargetingRule, index: number, variations: Variation[]): string {
  const conditions = rule.clauses.map(describeClause).join(' and ');
  return `${ruleName(rule, index)}: if ${conditions}, serve ${describeServe(rule.serve, variations)}`;
}

export interface TargetingShape {
  enabled: boolean;
  offVariation: string;
  defaultServe: ServeSpec;
  targets: Record<string, string[]>;
  rules: TargetingRule[];
  prerequisites: Prerequisite[];
}

/** One line for the top of the targeting section, e.g. "On in Development: Pro accounts get on, everyone else gets on for 25%". */
export function summarizeTargeting(t: TargetingShape, envName: string, variations: Variation[]): string {
  if (!t.enabled) return `Off in ${envName}: everyone gets ${variationLabel(t.offVariation, variations)}`;
  const parts: string[] = [];
  const targeted = Object.values(t.targets).reduce((n, list) => n + list.length, 0);
  if (targeted > 0) parts.push(`${targeted} listed ${targeted === 1 ? 'user gets' : 'users get'} a fixed variation`);
  if (t.prerequisites.length > 0) {
    parts.push(
      `users who fail ${t.prerequisites.length === 1 ? `the ${t.prerequisites[0]!.flagKey || 'prerequisite'} prerequisite` : 'a prerequisite'} get ${variationLabel(t.offVariation, variations)}`,
    );
  }
  t.rules.forEach((rule, i) => {
    parts.push(`${ruleName(rule, i)} ${rule.description?.trim() ? 'get' : 'gets'} ${describeServeShort(rule.serve, variations)}`);
  });
  const rest = describeServeShort(t.defaultServe, variations);
  parts.push(parts.length === 0 ? `everyone gets ${rest}` : `everyone else gets ${rest}`);
  return `On in ${envName}: ${parts.join(', ')}`;
}

export interface ConfigChange {
  field: 'enabled' | 'offVariation' | 'targets' | 'rules' | 'defaultServe' | 'prerequisites';
  label: string;
  before: string[];
  after: string[];
}

function describeTargets(targets: Record<string, string[]>, variations: Variation[]): string[] {
  return Object.entries(targets)
    .filter(([, keys]) => keys.length > 0)
    .map(([variation, keys]) => `${variationLabel(variation, variations)}: ${keys.join(', ')}`);
}

function describePrereqs(prereqs: Prerequisite[]): string[] {
  return prereqs.map((p) => `${p.flagKey} must serve ${p.variation}`);
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** What would change in `after` compared with `before`, as readable lines per section. */
export function diffTargeting(
  before: TargetingShape,
  after: TargetingShape,
  variations: Variation[],
  include: Partial<Record<ConfigChange['field'], boolean>> = {},
): ConfigChange[] {
  const on = (f: ConfigChange['field']) => include[f] !== false;
  const changes: ConfigChange[] = [];
  const push = (field: ConfigChange['field'], label: string, b: string[], a: string[], equal: boolean) => {
    if (on(field) && !equal) changes.push({ field, label, before: b, after: a });
  };
  push('enabled', 'Targeting', [before.enabled ? 'On' : 'Off'], [after.enabled ? 'On' : 'Off'], before.enabled === after.enabled);
  push(
    'offVariation',
    'Off variation',
    [variationLabel(before.offVariation, variations)],
    [variationLabel(after.offVariation, variations)],
    before.offVariation === after.offVariation,
  );
  const bt = describeTargets(before.targets, variations);
  const at = describeTargets(after.targets, variations);
  push('targets', 'Individual targets', bt, at, sameList(bt, at));
  const br = before.rules.map((r, i) => describeRule(r, i, variations));
  const ar = after.rules.map((r, i) => describeRule(r, i, variations));
  push('rules', 'Rules', br, ar, sameList(br, ar) && JSON.stringify(before.rules) === JSON.stringify(after.rules));
  push(
    'defaultServe',
    'Everyone else',
    [describeServe(before.defaultServe, variations)],
    [describeServe(after.defaultServe, variations)],
    JSON.stringify(before.defaultServe) === JSON.stringify(after.defaultServe),
  );
  const bp = describePrereqs(before.prerequisites);
  const ap = describePrereqs(after.prerequisites);
  push('prerequisites', 'Prerequisites', bp, ap, sameList(bp, ap));
  return changes;
}

/** Segment keys a set of rules refers to, in first-seen order. */
export function referencedSegments(rules: TargetingRule[]): string[] {
  const out: string[] = [];
  for (const rule of rules) {
    for (const clause of rule.clauses) {
      if (!isSegmentClause(clause)) continue;
      for (const v of clause.values) {
        if (typeof v === 'string' && !out.includes(v)) out.push(v);
      }
    }
  }
  return out;
}

/** Weights for a two-way split where the first variation gets `pct` percent. */
export function twoWayRollout(variations: Variation[], pct: number): ServeSpec {
  const p = Math.max(0, Math.min(100, Math.round(pct)));
  return {
    kind: 'rollout',
    bucketBy: 'key',
    weights: [
      { variation: variations[0]!.key, weight: p * 1000 },
      { variation: variations[1]!.key, weight: (100 - p) * 1000 },
    ],
  };
}

/**
 * The "everyone else" setting for one step of a gradual rollout: `variation`
 * for `pct` percent, `other` for the rest. The rolled-out variation always
 * comes first, so with the same salt and bucketing attribute everyone who had
 * it at a lower percentage keeps it at a higher one. 0% and 100% are written
 * as a single variation.
 */
export function rolloutStepServe(variation: string, other: string, pct: number, bucketBy = 'key'): ServeSpec {
  const weight = Math.max(0, Math.min(ROLLOUT_SCALE, Math.round(pct * (ROLLOUT_SCALE / 100))));
  if (weight >= ROLLOUT_SCALE) return { kind: 'variation', variation };
  if (weight <= 0) return { kind: 'variation', variation: other };
  return {
    kind: 'rollout',
    bucketBy,
    weights: [
      { variation, weight },
      { variation: other, weight: ROLLOUT_SCALE - weight },
    ],
  };
}

/** "25%", "0.5%", "100%" for a plan step. */
export function formatStepPercent(pct: number): string {
  return `${Number.isInteger(pct) ? pct : Number(pct.toFixed(3))}%`;
}
