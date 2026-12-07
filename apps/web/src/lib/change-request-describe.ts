/**
 * Plain-English view of a proposed change to one flag in one environment, for
 * change requests. Shared by the server (stored diff, audit, Slack) and the
 * dashboard (submit-for-review dialog), so both describe a change the same way.
 */
import type { Prerequisite, ServeSpec, TargetingRule, Variation } from '@x1991/toggle-engine';
import { diffTargeting, type ConfigChange, type TargetingShape } from './flag-describe.ts';

/** The same shape as the PUT /flags/{flag}/environments/{env} body. */
export interface ProposedChange {
  enabled?: boolean;
  offVariation?: string;
  defaultServe?: ServeSpec;
  targets?: Record<string, string[]>;
  rules?: TargetingRule[];
  prerequisites?: Prerequisite[];
  rotateSalt?: boolean;
}

export interface ReviewChange {
  field: ConfigChange['field'] | 'salt';
  label: string;
  before: string[];
  after: string[];
}

const SHAPE_FIELDS = ['offVariation', 'defaultServe', 'targets', 'rules', 'prerequisites'] as const;

/** JSON with object keys sorted, so two equal configs always compare equal. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** What the config would look like with the change applied. */
export function applyProposed(current: TargetingShape, change: ProposedChange): TargetingShape {
  return {
    enabled: change.enabled ?? current.enabled,
    offVariation: change.offVariation ?? current.offVariation,
    defaultServe: change.defaultServe ?? current.defaultServe,
    targets: change.targets ?? current.targets,
    rules: change.rules ?? current.rules,
    prerequisites: change.prerequisites ?? current.prerequisites,
  };
}

/** Whether anything other than on/off would change. */
function changesTargeting(current: TargetingShape, change: ProposedChange): boolean {
  if (change.rotateSalt) return true;
  return SHAPE_FIELDS.some((f) => change[f] !== undefined && stableJson(change[f]) !== stableJson(current[f]));
}

/**
 * The kill switch: turning a flag off and changing nothing else. It never
 * needs a review, so an incident is never blocked on one.
 */
export function isKillSwitchChange(current: TargetingShape, change: ProposedChange): boolean {
  return change.enabled === false && !changesTargeting(current, change);
}

/** Each part that would change, with before and after lines. */
export function describeProposedChange(
  current: TargetingShape,
  change: ProposedChange,
  variations: Variation[],
): ReviewChange[] {
  const out: ReviewChange[] = diffTargeting(current, applyProposed(current, change), variations);
  if (change.rotateSalt) {
    out.push({
      field: 'salt',
      label: 'Rollout buckets',
      before: ['Users keep their current bucket'],
      after: ['Buckets are reshuffled, so users in a percentage rollout may get a different variation'],
    });
  }
  return out;
}

/** A verb phrase for the change, e.g. "turn on" or "change targeting for". Put the flag key after it. */
export function changeVerb(current: TargetingShape, change: ProposedChange): string {
  const turning = change.enabled !== undefined && change.enabled !== current.enabled ? (change.enabled ? 'on' : 'off') : null;
  const targeting = changesTargeting(current, change);
  if (turning && targeting) return `turn ${turning} and change targeting for`;
  if (turning) return `turn ${turning}`;
  return 'change targeting for';
}

/** "Turn on new-checkout", for titles and lists. */
export function changeHeadline(current: TargetingShape, change: ProposedChange, flagKey: string): string {
  const verb = changeVerb(current, change);
  return `${verb.charAt(0).toUpperCase()}${verb.slice(1)} ${flagKey}`;
}
