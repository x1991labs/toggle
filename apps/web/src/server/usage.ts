import { z } from 'zod';
import type { ProjectAccess } from './access.ts';
import { maybeOne, query } from './db.ts';
import { notFound } from './errors.ts';
import { parse } from './http.ts';
import { USAGE_MAX_DAYS, getFlagUsage, getProjectFlagUsage, type FlagUsage, type UsageScope } from './telemetry.ts';

/** `env=all` sums every environment in the project. */
export const ALL_ENVIRONMENTS = 'all';

function usageQuery(defaultDays: number) {
  return z.object({
    env: z.string({ message: 'Add ?env=<environment key>, or env=all for every environment' }).min(1).max(64),
    days: z.coerce
      .number({ message: `Use a whole number of days from 1 to ${USAGE_MAX_DAYS}` })
      .int(`Use a whole number of days from 1 to ${USAGE_MAX_DAYS}`)
      .min(1, `Use a whole number of days from 1 to ${USAGE_MAX_DAYS}`)
      .max(USAGE_MAX_DAYS, `Use a whole number of days from 1 to ${USAGE_MAX_DAYS}`)
      .default(defaultDays),
  });
}

export function parseUsageQuery(req: Request, defaultDays: number): { env: string; days: number } {
  const search = Object.fromEntries([...new URL(req.url).searchParams.entries()].filter(([, v]) => v !== ''));
  return parse(usageQuery(defaultDays), search, 'Invalid usage query');
}

export interface UsageEnvironment {
  key: string;
  name: string;
}

/** The environment (or all of them) a usage request reads, as a scope for the telemetry helpers. */
export async function resolveUsageScope(
  access: ProjectAccess,
  env: string,
): Promise<{ environment: UsageEnvironment; scope: UsageScope }> {
  if (env === ALL_ENVIRONMENTS) {
    return {
      environment: { key: ALL_ENVIRONMENTS, name: 'All environments' },
      scope: { projectId: access.project.id, orgId: access.org.id },
    };
  }
  const row = await maybeOne<{ id: string; key: string; name: string }>(
    `SELECT id, key, name FROM toggle.environments
      WHERE org_id = $1 AND project_id = $2 AND (id = $3 OR key = $3)
      ORDER BY (id = $3) DESC LIMIT 1`,
    [access.org.id, access.project.id, env],
  );
  if (!row) throw notFound(`There is no "${env}" environment in this project`);
  return { environment: { key: row.key, name: row.name }, scope: { environmentId: row.id } };
}

export interface FlagUsageResponse extends FlagUsage {
  environment: UsageEnvironment;
  variations: Array<{ key: string; name: string }>;
}

export async function flagUsageResponse(
  access: ProjectAccess & { flag: { key: string; variations: Array<{ key: string; name?: string }> } },
  env: string,
  days: number,
): Promise<FlagUsageResponse> {
  const { environment, scope } = await resolveUsageScope(access, env);
  const variations = access.flag.variations.map((v) => ({ key: v.key, name: v.name || v.key }));
  const usage = await getFlagUsage({ scope, flagKey: access.flag.key, variationKeys: variations.map((v) => v.key), days });
  return { environment, ...usage, variations };
}

export async function projectUsageResponse(
  access: ProjectAccess,
  env: string,
  days: number,
): Promise<{ environment: UsageEnvironment; days: number; flags: Record<string, { last7: number; sparkline: number[] }> }> {
  const { environment, scope } = await resolveUsageScope(access, env);
  const keys = await query<{ key: string }>(
    `SELECT key FROM toggle.flags WHERE project_id = $1 AND org_id = $2 AND archived_at IS NULL`,
    [access.project.id, access.org.id],
  );
  const flags = await getProjectFlagUsage({ scope, flagKeys: keys.map((k) => k.key), days });
  return { environment, days, flags };
}
