import { z } from 'zod';

/** Request shapes for a flag's per-environment targeting, shared by save and the debugger. */
export const clauseSchema = z.object({
  attribute: z.string().max(120),
  operator: z.enum([
    'eq',
    'neq',
    'in',
    'not_in',
    'contains',
    'starts_with',
    'ends_with',
    'gt',
    'gte',
    'lt',
    'lte',
    'semver_eq',
    'semver_gt',
    'semver_gte',
    'semver_lt',
    'semver_lte',
    'segment_match',
    'not_segment_match',
    'exists',
  ]),
  values: z.array(z.unknown()),
  negate: z.boolean().optional(),
});

export const serveSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('variation'), variation: z.string().min(1) }),
  z.object({
    kind: z.literal('rollout'),
    bucketBy: z.string().max(120).optional(),
    weights: z.array(z.object({ variation: z.string().min(1), weight: z.number().int().min(0).max(100_000) })).min(1),
  }),
]);

export const ruleSchema = z.object({
  id: z.string().min(1).max(64),
  description: z.string().max(240).optional(),
  clauses: z.array(clauseSchema).min(1),
  serve: serveSchema,
});

export const putSchema = z.object({
  enabled: z.boolean().optional(),
  offVariation: z.string().min(1).optional(),
  defaultServe: serveSchema.optional(),
  targets: z.record(z.string(), z.array(z.string())).optional(),
  rules: z.array(ruleSchema).optional(),
  prerequisites: z.array(z.object({ flagKey: z.string().min(1), variation: z.string().min(1) })).optional(),
  rotateSalt: z.boolean().optional(),
});

/** Unsaved targeting to evaluate in place of what is published. */
export const draftSchema = putSchema.omit({ rotateSalt: true });

/** Which parts of a flag's setup to copy between environments. All default to included. */
export const copyIncludeSchema = z
  .object({
    enabled: z.boolean().optional(),
    offVariation: z.boolean().optional(),
    targets: z.boolean().optional(),
    rules: z.boolean().optional(),
    defaultServe: z.boolean().optional(),
    prerequisites: z.boolean().optional(),
  })
  .strict();

export const copySchema = z.object({
  from: z.string().trim().min(1).max(128),
  to: z.string().trim().min(1).max(128),
  include: copyIncludeSchema.optional(),
  /** Required when the target environment is protected: its key, typed back. */
  confirm: z.string().max(128).optional(),
});

export const scheduledChangeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('draft'), draft: draftSchema }),
  z.object({ kind: z.literal('turn_on') }),
  z.object({ kind: z.literal('turn_off') }),
  z.object({ kind: z.literal('rollout'), percentage: z.number().int().min(0).max(100) }),
]);

/** `runAt` is epoch milliseconds or an ISO 8601 timestamp with an offset. */
export const scheduleCreateSchema = z.object({
  environment: z.string().trim().min(1).max(128),
  runAt: z.union([
    z.number().int().positive(),
    z
      .string()
      .max(64)
      .refine((s) => /[zZ]|[+-]\d\d:?\d\d$/.test(s) && Number.isFinite(Date.parse(s)), {
        message: 'Use epoch milliseconds or an ISO 8601 time with a time zone offset',
      }),
  ]),
  change: scheduledChangeSchema,
});
