import { ROLLOUT_SCALE } from './hash.ts';
import { matchesFlagType, ownEntry } from './evaluate.ts';
import type {
  Clause,
  CompiledFlag,
  CompiledSegment,
  FlagValueType,
  Prerequisite,
  RulesetV1,
  ServeSpec,
  TargetingRule,
  Variation,
} from './types.ts';

export const KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export interface ValidationIssue {
  path: string;
  message: string;
}

export function validateKey(key: string, path = 'key'): ValidationIssue[] {
  if (!KEY_PATTERN.test(key)) {
    return [
      {
        path,
        message: 'Must be 1-64 characters of lowercase letters, digits, dots, underscores, or hyphens, starting with a letter or digit',
      },
    ];
  }
  return [];
}

export function validateVariations(valueType: FlagValueType, variations: Variation[]): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (variations.length < 2) {
    issues.push({ path: 'variations', message: 'At least two variations are required' });
    return issues;
  }
  const seen = new Set<string>();
  variations.forEach((v, idx) => {
    if (!v.key || !KEY_PATTERN.test(v.key)) {
      issues.push({ path: `variations.${idx}.key`, message: 'Invalid variation key' });
    } else if (seen.has(v.key)) {
      issues.push({ path: `variations.${idx}.key`, message: `Duplicate variation key "${v.key}"` });
    }
    seen.add(v.key);
    if (!matchesFlagType(v.value, valueType)) {
      issues.push({ path: `variations.${idx}.value`, message: `Value does not match flag valueType "${valueType}"` });
    }
  });
  return issues;
}

function validateServe(serve: ServeSpec, variationKeys: Set<string>, path: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (serve.kind === 'variation') {
    if (!variationKeys.has(serve.variation)) {
      issues.push({ path: `${path}.variation`, message: `Unknown variation "${serve.variation}"` });
    }
    return issues;
  }
  if (!Array.isArray(serve.weights) || serve.weights.length === 0) {
    issues.push({ path: `${path}.weights`, message: 'Rollout must specify at least one variation weight' });
    return issues;
  }
  let sum = 0;
  serve.weights.forEach((w, idx) => {
    if (!variationKeys.has(w.variation)) {
      issues.push({ path: `${path}.weights.${idx}.variation`, message: `Unknown variation "${w.variation}"` });
    }
    if (!Number.isInteger(w.weight) || w.weight < 0 || w.weight > ROLLOUT_SCALE) {
      issues.push({ path: `${path}.weights.${idx}.weight`, message: `Weight must be an integer between 0 and ${ROLLOUT_SCALE}` });
    }
    sum += w.weight;
  });
  if (sum !== ROLLOUT_SCALE) {
    issues.push({ path: `${path}.weights`, message: `Rollout weights must sum to ${ROLLOUT_SCALE} (got ${sum})` });
  }
  return issues;
}

function validateClauses(clauses: Clause[], path: string, knownSegments?: Set<string>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  clauses.forEach((clause, idx) => {
    if (!clause.attribute && clause.operator !== 'segment_match' && clause.operator !== 'not_segment_match') {
      issues.push({ path: `${path}.${idx}.attribute`, message: 'Attribute is required' });
    }
    if ((clause.operator === 'segment_match' || clause.operator === 'not_segment_match') && knownSegments) {
      for (const val of clause.values) {
        if (typeof val !== 'string' || !knownSegments.has(val)) {
          issues.push({ path: `${path}.${idx}.values`, message: `Unknown segment "${String(val)}"` });
        }
      }
    }
    if (clause.operator !== 'exists' && clause.values.length === 0) {
      issues.push({ path: `${path}.${idx}.values`, message: 'At least one value is required' });
    }
  });
  return issues;
}

export function validateFlagConfig(
  input: {
    key: string;
    valueType: FlagValueType;
    variations: Variation[];
    offVariation: string;
    defaultServe: ServeSpec;
    targets: Record<string, string[]>;
    rules: TargetingRule[];
    prerequisites: Prerequisite[];
  },
  knownSegments?: Set<string>,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [
    ...validateKey(input.key, 'key'),
    ...validateVariations(input.valueType, input.variations),
  ];

  const variationKeys = new Set(input.variations.map((v) => v.key));
  if (!variationKeys.has(input.offVariation)) {
    issues.push({ path: 'offVariation', message: `Unknown offVariation "${input.offVariation}"` });
  }
  issues.push(...validateServe(input.defaultServe, variationKeys, 'defaultServe'));

  for (const [varKey, keys] of Object.entries(input.targets)) {
    if (!variationKeys.has(varKey)) {
      issues.push({ path: `targets.${varKey}`, message: `Unknown target variation "${varKey}"` });
    }
    if (!Array.isArray(keys)) {
      issues.push({ path: `targets.${varKey}`, message: 'Targets must be an array of context keys' });
    }
  }

  input.rules.forEach((rule, idx) => {
    if (!rule.id) {
      issues.push({ path: `rules.${idx}.id`, message: 'Rule id is required' });
    }
    if (rule.clauses.length === 0) {
      issues.push({ path: `rules.${idx}.clauses`, message: 'Rule must have at least one clause' });
    }
    issues.push(...validateClauses(rule.clauses, `rules.${idx}.clauses`, knownSegments));
    issues.push(...validateServe(rule.serve, variationKeys, `rules.${idx}.serve`));
  });

  input.prerequisites.forEach((prereq, idx) => {
    if (prereq.flagKey === input.key) {
      issues.push({ path: `prerequisites.${idx}.flagKey`, message: 'A flag cannot be a prerequisite of itself' });
    }
  });

  return issues;
}

export function validateSegment(segment: Pick<CompiledSegment, 'key' | 'rules'>): ValidationIssue[] {
  const issues = [...validateKey(segment.key, 'key')];
  segment.rules.forEach((rule, idx) => {
    if (!rule.id) issues.push({ path: `rules.${idx}.id`, message: 'Segment rule id is required' });
    if (rule.clauses.length === 0) issues.push({ path: `rules.${idx}.clauses`, message: 'Segment rule must have at least one clause' });
    issues.push(...validateClauses(rule.clauses, `rules.${idx}.clauses`));
  });
  return issues;
}

/**
 * Detects any cycles in prerequisite graphs across a map of flags.
 */
export function detectPrerequisiteCycles(flags: Record<string, Pick<CompiledFlag, 'key' | 'prerequisites'>>): string[][] {
  const cycles: string[][] = [];
  const state = new Map<string, 'visiting' | 'visited'>();
  const stack: string[] = [];

  function dfs(key: string) {
    const s = state.get(key);
    if (s === 'visited') return;
    if (s === 'visiting') {
      const start = stack.indexOf(key);
      if (start !== -1) cycles.push([...stack.slice(start), key]);
      return;
    }
    state.set(key, 'visiting');
    stack.push(key);
    const flag = flags[key];
    if (flag) {
      for (const prereq of flag.prerequisites) {
        if (flags[prereq.flagKey]) {
          dfs(prereq.flagKey);
        }
      }
    }
    stack.pop();
    state.set(key, 'visited');
  }

  for (const key of Object.keys(flags)) {
    dfs(key);
  }
  return cycles;
}

export function validateRuleset(ruleset: RulesetV1): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const segmentKeys = new Set(Object.keys(ruleset.segments));

  for (const [key, seg] of Object.entries(ruleset.segments)) {
    if (key !== seg.key) issues.push({ path: `segments.${key}`, message: 'Segment map key mismatch' });
    issues.push(...validateSegment(seg));
  }

  for (const [key, flag] of Object.entries(ruleset.flags)) {
    if (key !== flag.key) issues.push({ path: `flags.${key}`, message: 'Flag map key mismatch' });
    issues.push(
      ...validateFlagConfig(
        {
          key: flag.key,
          valueType: flag.valueType,
          variations: flag.variations,
          offVariation: flag.offVariation,
          defaultServe: flag.defaultServe,
          targets: flag.targets,
          rules: flag.rules,
          prerequisites: flag.prerequisites,
        },
        segmentKeys,
      ),
    );
    for (const prereq of flag.prerequisites) {
      const parent = ownEntry(ruleset.flags, prereq.flagKey);
      if (!parent) {
        issues.push({ path: `flags.${key}.prerequisites`, message: `Missing prerequisite flag "${prereq.flagKey}"` });
      } else if (!parent.variations.some((v) => v.key === prereq.variation)) {
        issues.push({
          path: `flags.${key}.prerequisites`,
          message: `Prerequisite "${prereq.flagKey}" has no variation "${prereq.variation}"`,
        });
      }
    }
  }

  for (const cycle of detectPrerequisiteCycles(ruleset.flags)) {
    issues.push({ path: 'flags', message: `Prerequisite cycle detected: ${cycle.join(' -> ')}` });
  }

  return issues;
}
