import type { Prerequisite, ServeSpec, TargetingRule, Variation } from '@x1991/toggle-engine';
import {
  diffTargeting,
  referencedSegments,
  type ConfigChange,
  type TargetingShape,
} from '../lib/flag-describe.ts';
import { isKillSwitchChange, type ProposedChange } from '../lib/change-request-describe.ts';
import type { AuthContext, EnvironmentAccess, FlagAccess } from './access.ts';
import { maybeOne, query } from './db.ts';
import { loadReviewRequirement, reviewRequiredError } from './environments.ts';
import { badRequest, conflict, forbidden, notFound } from './errors.ts';
import { updateFlagEnvironmentConfig } from './flags.ts';

export const COPY_FIELDS = ['enabled', 'offVariation', 'targets', 'rules', 'defaultServe', 'prerequisites'] as const;
export type CopyField = (typeof COPY_FIELDS)[number];
export type CopyInclude = Partial<Record<CopyField, boolean>>;

export interface CopyPreview {
  from: { key: string; name: string };
  to: { key: string; name: string; isProtected: boolean };
  changes: ConfigChange[];
  missingSegments: string[];
  /** Why the current user can't publish this copy, if they can't. */
  blockedReason: string | null;
  /**
   * The target environment needs a review for this change, so the copy can't be
   * published directly; submit the same change as a change request instead.
   */
  reviewRequired: boolean;
  needsConfirmation: boolean;
}

async function loadShape(flagId: string, environmentId: string): Promise<TargetingShape> {
  const row = await maybeOne<{
    enabled: boolean;
    off_variation: string;
    default_serve: ServeSpec;
    targets: Record<string, string[]>;
    rules: TargetingRule[];
    prerequisites: Prerequisite[];
  }>('SELECT * FROM toggle.flag_configs WHERE flag_id = $1 AND environment_id = $2', [flagId, environmentId]);
  if (!row) throw notFound('Flag configuration not found');
  return {
    enabled: row.enabled,
    offVariation: row.off_variation,
    defaultServe: row.default_serve,
    targets: row.targets ?? {},
    rules: row.rules ?? [],
    prerequisites: row.prerequisites ?? [],
  };
}

function included(include: CopyInclude | undefined, field: CopyField): boolean {
  return include?.[field] !== false;
}

/** The PUT-shaped change a copy would publish in the target environment. */
function copyInput(source: TargetingShape, include: CopyInclude | undefined): ProposedChange {
  const input: ProposedChange = {};
  if (included(include, 'enabled')) input.enabled = source.enabled;
  if (included(include, 'offVariation')) input.offVariation = source.offVariation;
  if (included(include, 'targets')) input.targets = source.targets;
  if (included(include, 'rules')) input.rules = source.rules;
  if (included(include, 'defaultServe')) input.defaultServe = source.defaultServe;
  if (included(include, 'prerequisites')) input.prerequisites = source.prerequisites;
  return input;
}

export async function previewCopy(
  flagAccess: FlagAccess,
  from: EnvironmentAccess,
  to: EnvironmentAccess,
  include?: CopyInclude,
): Promise<CopyPreview & { source: TargetingShape }> {
  if (from.environment.id === to.environment.id) throw badRequest('Pick two different environments to copy between');
  if (COPY_FIELDS.every((f) => !included(include, f))) throw badRequest('Choose at least one part of the setup to copy');

  const [source, target] = await Promise.all([
    loadShape(flagAccess.flag.id, from.environment.id),
    loadShape(flagAccess.flag.id, to.environment.id),
  ]);
  const variations = flagAccess.flag.variations as Variation[];
  const changes = diffTargeting(target, source, variations, include);

  let missingSegments: string[] = [];
  if (included(include, 'rules')) {
    const needed = referencedSegments(source.rules);
    if (needed.length > 0) {
      const present = await query<{ key: string }>('SELECT key FROM toggle.segments WHERE environment_id = $1', [
        to.environment.id,
      ]);
      const have = new Set(present.map((s) => s.key));
      missingSegments = needed.filter((k) => !have.has(k));
    }
  }

  const env = to.environment;
  const review = await loadReviewRequirement(env.id, flagAccess.org.plan);
  // Copying only "off" is the kill switch, which never needs a review.
  const reviewRequired = review.enforced && changes.length > 0 && !isKillSwitchChange(target, copyInput(source, include));
  const blockedReason =
    flagAccess.role === 'viewer'
      ? 'Viewers can’t change targeting.'
      : env.is_protected && flagAccess.role !== 'admin'
        ? `Only admins can change ${env.name}.`
        : reviewRequired
          ? `Changes to ${env.name} need a review. Submit them as a change request.`
          : null;

  return {
    from: { key: from.environment.key, name: from.environment.name },
    to: { key: env.key, name: env.name, isProtected: env.is_protected },
    changes,
    missingSegments,
    blockedReason,
    reviewRequired,
    needsConfirmation: env.is_protected,
    source,
  };
}

function missingSegmentsMessage(envName: string, keys: string[]): string {
  const list = keys.map((k) => `"${k}"`).join(', ');
  return keys.length === 1
    ? `${envName} has no segment called ${list}. Create it in ${envName}, then copy again.`
    : `${envName} is missing these segments: ${list}. Create them in ${envName}, then copy again.`;
}

export async function copyFlagTargeting(
  auth: AuthContext,
  flagAccess: FlagAccess,
  from: EnvironmentAccess,
  to: EnvironmentAccess,
  options: { include?: CopyInclude; confirm?: string } = {},
): Promise<CopyPreview & { copied: boolean; rulesetVersion: number | null }> {
  const preview = await previewCopy(flagAccess, from, to, options.include);
  const { source, ...rest } = preview;
  // The same 409 the PUT route gives, so clients handle both the same way.
  if (preview.reviewRequired && flagAccess.role !== 'viewer' && !(to.environment.is_protected && flagAccess.role !== 'admin')) {
    throw reviewRequiredError(to.environment);
  }
  if (preview.blockedReason) throw forbidden(preview.blockedReason);
  if (preview.missingSegments.length > 0) {
    throw conflict(missingSegmentsMessage(to.environment.name, preview.missingSegments), {
      reason: 'missing_segments',
      missingSegments: preview.missingSegments,
    });
  }
  if (preview.needsConfirmation && options.confirm !== to.environment.key) {
    throw badRequest(
      `${to.environment.name} is protected, so copying into it needs confirmation: send "confirm": "${to.environment.key}".`,
      { reason: 'confirmation_required' },
    );
  }
  if (preview.changes.length === 0) return { ...rest, copied: false, rulesetVersion: null };

  const input: Parameters<typeof updateFlagEnvironmentConfig>[3] = copyInput(source, options.include);

  // updateFlagEnvironmentConfig checks reviews again, so a race can't slip past the check above.
  const result = await updateFlagEnvironmentConfig(auth, flagAccess, to, input, {
    audit: {
      action: 'flag_config.copied',
      summary: `Copied targeting from ${from.environment.key} to ${to.environment.key} for "${flagAccess.flag.key}"`,
      after: { from: from.environment.key, to: to.environment.key, changes: preview.changes },
    },
  });

  return { ...rest, copied: true, rulesetVersion: result.rulesetVersion };
}
