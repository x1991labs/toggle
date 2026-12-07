import { ApiClient, ApiError, ToggleError } from './api.ts';
import { planFlagRemoval, type FlagRefsReport, type RemovalPlan } from './refs.ts';
import { generateFlagTypes } from './typegen.ts';
import type {
  AuditEvent,
  BulkAction,
  BulkResult,
  RolloutPlan,
  Schedule,
  ScheduledChange,
  Environment,
  EvaluationResult,
  Flag,
  FlagConfig,
  FlagDetail,
  Project,
  ServeSpec,
  ValueType,
  Variation,
  VerifyResult,
  Whoami,
} from './types.ts';
import type { RampStepInput } from './when.ts';

const ROLLOUT_SCALE = 100_000;
const enc = encodeURIComponent;
export const BULK_MAX_KEYS = 100;
export const GRADUAL_ROLLOUTS_UNSUPPORTED = "This Toggle server doesn't support gradual rollouts yet.";

export interface EnvironmentState {
  enabled: boolean;
  /** What on-traffic gets, e.g. `"on"` or `"on 25%, off 75%"`. */
  serving: string;
  offVariation: string;
  /** Individually targeted context keys per variation. */
  targets: Record<string, number>;
  rules: number;
  protected?: boolean;
  updatedAt: string;
}

export interface FlagSummary {
  key: string;
  name: string;
  description?: string;
  type: ValueType;
  clientSide: boolean;
  temporary: boolean;
  tags: string[];
  variations: Array<{ key: string; value: unknown }>;
  environments?: Record<string, EnvironmentState>;
  archivedAt?: string;
}

export interface ChangeResult {
  flag: string;
  environment: string;
  enabled: boolean;
  serving: string;
  offVariation: string;
  targets: Record<string, string[]>;
  rulesetVersion: number | null;
}

export interface StaleFlag {
  key: string;
  name: string;
  temporary: boolean;
  lastChangedAt: string;
  daysSinceChange: number;
  /** Why the flag looks ready to remove. */
  reasons: string[];
  /** The variation every context gets in every environment, if there is one. */
  serving?: { variation: string; value: unknown } | null;
  /** Evaluations in the last 30 days, when the project sends telemetry. */
  evaluations?: { total: number; byVariation: Record<string, number> } | null;
  environments?: Record<string, { enabled: boolean; serving: string }>;
}

export interface StaleReport {
  days: number;
  /** "server": the API's cleanup report; "client": computed from last-change times only. */
  source: 'server' | 'client';
  telemetry?: boolean;
  flags: StaleFlag[];
}

export interface CopyResult {
  flag: string;
  from: string;
  to: string;
  copied: boolean;
  dryRun: boolean;
  changes: Array<{ field: string; label: string; before: string[]; after: string[] }>;
  rulesetVersion: number | null;
}

export interface HistoryEntry {
  at: string;
  actor: string;
  action: string;
  summary: string;
}

export interface CreatedKey {
  id: string;
  kind: 'server' | 'client';
  label: string;
  prefix: string;
  environment: string;
}

export interface MutationOptions {
  /** Required to change a protected (production) environment. */
  confirmProtected?: boolean;
}

export function iso(ms: number | null | undefined): string {
  return typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : '';
}

export function describeServe(serve: ServeSpec | undefined | null): string {
  if (!serve) return '';
  if (serve.kind === 'variation') return serve.variation;
  const parts = serve.weights.map((w) => `${w.variation} ${formatPercent(w.weight)}`);
  return parts.join(', ');
}

function formatPercent(weight: number): string {
  const pct = (weight / ROLLOUT_SCALE) * 100;
  return `${Number.isInteger(pct) ? pct : Number(pct.toFixed(3))}%`;
}

export function environmentState(config: FlagConfig): EnvironmentState {
  const state: EnvironmentState = {
    enabled: config.enabled,
    serving: describeServe(config.default_serve),
    offVariation: config.off_variation,
    targets: Object.fromEntries(Object.entries(config.targets ?? {}).map(([k, v]) => [k, v.length])),
    rules: Array.isArray(config.rules) ? config.rules.length : 0,
    updatedAt: iso(config.updated_at),
  };
  if (config.is_protected !== undefined) state.protected = config.is_protected;
  return state;
}

export function summarizeFlag(flag: Flag, environments?: Record<string, FlagConfig>): FlagSummary {
  const summary: FlagSummary = {
    key: flag.key,
    name: flag.name,
    type: flag.value_type,
    clientSide: flag.client_side_available,
    temporary: flag.temporary,
    tags: flag.tags ?? [],
    variations: flag.variations.map((v) => ({ key: v.key, value: v.value })),
  };
  if (flag.description) summary.description = flag.description;
  if (flag.archived_at) summary.archivedAt = iso(flag.archived_at);
  if (environments) {
    summary.environments = Object.fromEntries(Object.entries(environments).map(([k, c]) => [k, environmentState(c)]));
  }
  return summary;
}

export function summarizeDetail(detail: FlagDetail): FlagSummary {
  const envs: Record<string, FlagConfig> = {};
  for (const c of detail.configs) envs[c.env_key ?? c.environment_id] = c;
  return summarizeFlag(detail.flag, envs);
}

export function isProtectedEnvironment(env: { key?: string | undefined; is_protected?: boolean | undefined }): boolean {
  return Boolean(env.is_protected) || env.key === 'production' || env.key === 'prod';
}

export function parsePercent(input: string | number): number {
  const n = typeof input === 'number' ? input : Number(String(input).trim().replace(/%$/, ''));
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    throw new ToggleError(`Percent must be a number from 0 to 100 (got "${input}").`, 'invalid_argument', 2);
  }
  const weight = Math.round(n * 1000);
  if (Math.abs(weight / 1000 - n) > 1e-9) {
    throw new ToggleError('Percent supports at most three decimal places (0.001% steps).', 'invalid_argument', 2);
  }
  return weight;
}

export interface ToggleOptions {
  api: ApiClient;
  org?: string | undefined;
  project?: string | undefined;
  now?: () => number;
}

/** Every management operation the CLI and the MCP server share. */
export class Toggle {
  readonly api: ApiClient;
  private orgSlug: string | undefined;
  private readonly defaultProject: string | undefined;
  private resolvedProject: string | undefined;
  private readonly now: () => number;

  constructor(options: ToggleOptions) {
    this.api = options.api;
    this.orgSlug = options.org;
    this.defaultProject = options.project;
    this.now = options.now ?? Date.now;
  }

  requireToken(): void {
    if (!this.api.token) {
      throw new ToggleError('Not signed in. Run "toggle login", or set TOGGLE_TOKEN to an API token.', 'not_signed_in');
    }
  }

  whoami(): Promise<Whoami> {
    this.requireToken();
    return this.api.get<Whoami>('/api/v1/whoami');
  }

  async org(): Promise<string> {
    if (this.orgSlug) return this.orgSlug;
    const me = await this.whoami();
    this.orgSlug = me.org.slug;
    return this.orgSlug;
  }

  /** --project, else the saved default, else the org's only project. */
  async project(override?: string): Promise<string> {
    if (override) return override;
    if (this.defaultProject) return this.defaultProject;
    if (this.resolvedProject) return this.resolvedProject;
    const projects = await this.listProjects();
    if (projects.length === 1) {
      this.resolvedProject = projects[0]!.slug;
      return this.resolvedProject;
    }
    if (projects.length === 0) {
      throw new ToggleError('This organisation has no projects yet. Create one in the dashboard first.', 'no_project');
    }
    throw new ToggleError(
      `This organisation has ${projects.length} projects (${projects.map((p) => p.slug).join(', ')}). Pass --project <slug> or run "toggle use <slug>".`,
      'project_required',
      2,
    );
  }

  private async orgPath(): Promise<string> {
    return `/api/orgs/${enc(await this.org())}`;
  }

  private async projectPath(project?: string): Promise<string> {
    return `${await this.orgPath()}/projects/${enc(await this.project(project))}`;
  }

  async listProjects(): Promise<Project[]> {
    this.requireToken();
    const res = await this.api.get<{ projects: Project[] }>(`${await this.orgPath()}/projects`);
    return res.projects;
  }

  async listEnvironments(project?: string): Promise<Environment[]> {
    this.requireToken();
    const res = await this.api.get<{ environments: Environment[] }>(`${await this.projectPath(project)}/environments`);
    return res.environments;
  }

  async listFlags(options: { project?: string; env?: string; archived?: boolean } = {}): Promise<Flag[]> {
    this.requireToken();
    const res = await this.api.get<{ flags: Flag[] }>(`${await this.projectPath(options.project)}/flags`, {
      query: { env: options.env, archived: options.archived ? 'true' : undefined },
    });
    return res.flags;
  }

  async getFlag(key: string, project?: string): Promise<FlagDetail> {
    this.requireToken();
    return this.api.get<FlagDetail>(`${await this.projectPath(project)}/flags/${enc(key)}`);
  }

  async createFlag(
    input: {
      key: string;
      name?: string | undefined;
      type: ValueType;
      description?: string | undefined;
      clientSide?: boolean | undefined;
      temporary?: boolean | undefined;
      variations?: Variation[] | undefined;
      tags?: string[] | undefined;
    },
    project?: string,
  ): Promise<FlagDetail> {
    this.requireToken();
    const body: Record<string, unknown> = {
      key: input.key,
      name: input.name || input.key,
      valueType: input.type,
    };
    if (input.description) body.description = input.description;
    if (input.clientSide !== undefined) body.clientSideAvailable = input.clientSide;
    if (input.temporary !== undefined) body.temporary = input.temporary;
    if (input.variations) body.variations = input.variations;
    if (input.tags) body.tags = input.tags;
    return this.api.post<FlagDetail>(`${await this.projectPath(project)}/flags`, body);
  }

  /** Loads the flag and its config in one environment, and enforces the protected-environment guard. */
  private async loadForChange(key: string, env: string, project: string | undefined, options: MutationOptions) {
    const detail = await this.getFlag(key, project);
    const config = detail.configs.find((c) => c.env_key === env || c.environment_id === env);
    if (!config) {
      const known = detail.configs.map((c) => c.env_key ?? c.environment_id).join(', ');
      throw new ToggleError(`Environment "${env}" not found for flag "${key}". Known environments: ${known || 'none'}.`, 'not_found');
    }
    if (isProtectedEnvironment({ key: config.env_key, is_protected: config.is_protected }) && !options.confirmProtected) {
      throw new ToggleError(
        `"${config.env_key ?? env}" is a protected environment, so this change affects real users. Re-run with --yes (MCP: confirm: true) to go ahead.`,
        'confirmation_required',
      );
    }
    return { detail, config };
  }

  private async putConfig(
    key: string,
    env: string,
    body: Record<string, unknown>,
    project: string | undefined,
  ): Promise<ChangeResult> {
    const res = await this.api.put<{ config: FlagConfig; rulesetVersion?: number }>(
      `${await this.projectPath(project)}/flags/${enc(key)}/environments/${enc(env)}`,
      body,
    );
    return {
      flag: key,
      environment: env,
      enabled: res.config.enabled,
      serving: describeServe(res.config.default_serve),
      offVariation: res.config.off_variation,
      targets: res.config.targets ?? {},
      rulesetVersion: res.rulesetVersion ?? null,
    };
  }

  async setEnabled(key: string, env: string, enabled: boolean, options: MutationOptions & { project?: string } = {}) {
    // Turning a flag off is the safe direction and never needs confirmation.
    await this.loadForChange(key, env, options.project, enabled ? options : { confirmProtected: true });
    return this.putConfig(key, env, { enabled }, options.project);
  }

  /** For two-variation flags: serve the first variation to `percent`% and the second to the rest. */
  async setRollout(key: string, env: string, percent: string | number, options: MutationOptions & { project?: string } = {}) {
    const weight = parsePercent(percent);
    const { detail } = await this.loadForChange(key, env, options.project, options);
    const variations = detail.flag.variations;
    if (variations.length !== 2) {
      throw new ToggleError(
        `"${key}" has ${variations.length} variations; a percentage rollout from the CLI needs exactly two. Set the weights in the dashboard.`,
        'unsupported',
      );
    }
    const serve: ServeSpec = {
      kind: 'rollout',
      weights: [
        { variation: variations[0]!.key, weight },
        { variation: variations[1]!.key, weight: ROLLOUT_SCALE - weight },
      ],
    };
    return this.putConfig(key, env, { defaultServe: serve }, options.project);
  }

  async addTargets(
    key: string,
    env: string,
    variation: string,
    contextKeys: string[],
    options: MutationOptions & { project?: string } = {},
  ) {
    const keys = cleanKeys(contextKeys);
    const { detail, config } = await this.loadForChange(key, env, options.project, options);
    if (!detail.flag.variations.some((v) => v.key === variation)) {
      throw new ToggleError(
        `"${key}" has no variation "${variation}". Variations: ${detail.flag.variations.map((v) => v.key).join(', ')}.`,
        'invalid_argument',
        2,
      );
    }
    // A context key can only be targeted to one variation, so move it out of the others.
    const targets: Record<string, string[]> = {};
    for (const [v, list] of Object.entries(config.targets ?? {})) {
      targets[v] = list.filter((k) => !keys.includes(k));
    }
    targets[variation] = [...new Set([...(targets[variation] ?? []), ...keys])];
    return this.putConfig(key, env, { targets: dropEmpty(targets) }, options.project);
  }

  async removeTargets(
    key: string,
    env: string,
    contextKeys: string[],
    options: MutationOptions & { project?: string; variation?: string | undefined } = {},
  ) {
    const keys = cleanKeys(contextKeys);
    const { config } = await this.loadForChange(key, env, options.project, options);
    const targets: Record<string, string[]> = {};
    for (const [v, list] of Object.entries(config.targets ?? {})) {
      targets[v] = !options.variation || options.variation === v ? list.filter((k) => !keys.includes(k)) : list;
    }
    return this.putConfig(key, env, { targets: dropEmpty(targets) }, options.project);
  }

  async archiveFlag(key: string, project?: string): Promise<{ flag: string; archived: true }> {
    this.requireToken();
    await this.api.delete(`${await this.projectPath(project)}/flags/${enc(key)}`);
    return { flag: key, archived: true };
  }

  async restoreFlag(key: string, project?: string): Promise<FlagDetail> {
    this.requireToken();
    return this.api.post<FlagDetail>(`${await this.projectPath(project)}/flags/${enc(key)}/restore`);
  }

  async history(key: string, options: { project?: string; limit?: number } = {}): Promise<HistoryEntry[]> {
    const detail = await this.getFlag(key, options.project);
    const res = await this.api.get<{ events: AuditEvent[] }>(`${await this.orgPath()}/audit`, {
      query: { resourceId: detail.flag.id, limit: options.limit ?? 20 },
    });
    return res.events.map((e) => ({ at: iso(e.created_at), actor: e.actor_email, action: e.action, summary: e.summary }));
  }

  async evaluate(
    key: string,
    env: string,
    context: { key: string; kind?: string | undefined; attributes?: Record<string, unknown> | undefined },
    project?: string,
  ): Promise<{ rulesetVersion: number; result: EvaluationResult }> {
    this.requireToken();
    const ctx: Record<string, unknown> = { key: context.key };
    if (context.kind) ctx.kind = context.kind;
    if (context.attributes && Object.keys(context.attributes).length > 0) ctx.attributes = context.attributes;
    const slug = await this.project(project);
    const res = await this.api.post<{ rulesetVersion: number; result: EvaluationResult }>(
      `${await this.projectPath(slug)}/environments/${enc(env)}/evaluate`,
      { flagKey: key, context: ctx },
    );
    // The server answers an unknown key with the default value; that reads as a real "false", so fail instead.
    if (res.result?.reason === 'FLAG_NOT_FOUND') {
      throw new ToggleError(`No flag "${key}" in project ${slug}. Run "toggle flags list" to see flags.`, 'flag_not_found');
    }
    return res;
  }

  /** Creates an SDK key. The secret is returned to the caller, which must not log it. */
  async createSdkKey(
    env: string,
    kind: 'server' | 'client',
    label: string,
    project?: string,
  ): Promise<{ key: CreatedKey; secret: string }> {
    this.requireToken();
    const res = await this.api.post<{
      key: { id: string; kind: 'server' | 'client'; label: string; key_prefix: string };
      secret: string;
    }>(`${await this.projectPath(project)}/environments/${enc(env)}/keys`, { kind, label });
    return {
      key: { id: res.key.id, kind: res.key.kind, label: res.key.label, prefix: res.key.key_prefix, environment: env },
      secret: res.secret,
    };
  }

  /** Checks an SDK key against /api/v1/sdk/verify. Never needs (or sends) the API token. */
  async verifySdkKey(secret: string, source: string): Promise<VerifyResult> {
    try {
      return await this.api.get<VerifyResult>('/api/v1/sdk/verify', { bearer: secret });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        throw new ToggleError(
          `The SDK key from ${source} was rejected: it is mistyped, revoked, or for another server. Create a new one with "toggle keys create --write".`,
          'invalid_sdk_key',
        );
      }
      throw err;
    }
  }

  /**
   * Flags that look ready to remove from code. Uses the server's cleanup report when it has one
   * (unchanged for `days` days and serving one variation everywhere, unused, or temporary);
   * otherwise lists every active flag unchanged for `days` days.
   */
  async findStaleFlags(options: { days?: number; project?: string } = {}): Promise<StaleReport> {
    const days = options.days ?? 30;
    if (Number.isInteger(days) && days >= 1 && days <= 365) {
      try {
        const res = await this.api.get<{
          days: number;
          telemetry: boolean;
          flags: Array<{
            key: string;
            name: string;
            temporary: boolean;
            serving: { variation: string; value: unknown } | null;
            unchangedDays: number;
            lastChangedAt: number;
            reasons: string[];
            evaluations: { total: number; byVariation: Record<string, number> } | null;
          }>;
        }>(`${await this.projectPath(options.project)}/flags/stale`, { query: { days } });
        return {
          days: res.days,
          source: 'server',
          telemetry: res.telemetry,
          flags: res.flags.map((f) => ({
            key: f.key,
            name: f.name,
            temporary: f.temporary,
            lastChangedAt: iso(f.lastChangedAt),
            daysSinceChange: f.unchangedDays,
            reasons: f.reasons,
            serving: f.serving ? { variation: f.serving.variation, value: f.serving.value } : null,
            evaluations: f.evaluations,
          })),
        };
      } catch (err) {
        // Older servers have no cleanup report; work it out from the flag list instead.
        if (!(err instanceof ApiError && err.status === 404 && !err.structured)) throw err;
      }
    }
    return { days, source: 'client', flags: await this.staleFromChangeTimes(days, options.project) };
  }

  private async staleFromChangeTimes(days: number, project?: string): Promise<StaleFlag[]> {
    const environments = await this.listEnvironments(project);
    const perEnv = await Promise.all(
      environments.map(async (env) => ({ env, flags: await this.listFlags({ project, env: env.key }) })),
    );
    const byKey = new Map<string, StaleFlag & { last: number }>();
    for (const { env, flags } of perEnv) {
      for (const flag of flags) {
        let entry = byKey.get(flag.key);
        if (!entry) {
          entry = {
            key: flag.key,
            name: flag.name,
            temporary: flag.temporary,
            lastChangedAt: '',
            daysSinceChange: 0,
            reasons: [],
            environments: {},
            last: flag.updated_at,
          };
          byKey.set(flag.key, entry);
        }
        if (flag.config) {
          entry.last = Math.max(entry.last, flag.config.updated_at);
          entry.environments![env.key] = { enabled: flag.config.enabled, serving: describeServe(flag.config.default_serve) };
        }
      }
    }
    const now = this.now();
    const cutoff = now - days * 86_400_000;
    return [...byKey.values()]
      .filter((f) => f.last < cutoff)
      .sort((a, b) => a.last - b.last)
      .map(({ last, ...f }) => {
        const daysSinceChange = Math.floor((now - last) / 86_400_000);
        return { ...f, lastChangedAt: iso(last), daysSinceChange, reasons: [`Unchanged for ${daysSinceChange} days`] };
      });
  }

  /** Copies one environment's targeting for a flag into another (or previews it with dryRun). */
  async copyConfig(
    key: string,
    from: string,
    to: string,
    options: MutationOptions & { project?: string | undefined; dryRun?: boolean | undefined } = {},
  ): Promise<CopyResult> {
    this.requireToken();
    const base = `${await this.projectPath(options.project)}/flags/${enc(key)}/copy`;
    type Preview = { changes: CopyResult['changes']; to: { key: string; isProtected: boolean }; copied?: boolean; rulesetVersion?: number | null };
    if (options.dryRun) {
      const p = await this.api.get<Preview>(base, { query: { from, to } });
      return { flag: key, from, to, copied: false, dryRun: true, changes: p.changes, rulesetVersion: null };
    }
    if (!options.confirmProtected && isProtectedEnvironment({ key: to })) {
      throw new ToggleError(
        `"${to}" is a protected environment, so copying into it affects real users. Re-run with --yes (MCP: confirm: true) to go ahead.`,
        'confirmation_required',
      );
    }
    try {
      const r = await this.api.post<Preview>(base, { from, to, ...(options.confirmProtected ? { confirm: to } : {}) });
      return { flag: key, from, to, copied: Boolean(r.copied), dryRun: false, changes: r.changes, rulesetVersion: r.rulesetVersion ?? null };
    } catch (err) {
      if (err instanceof ApiError && err.details.reason === 'confirmation_required') {
        throw new ToggleError(
          `"${to}" is a protected environment, so copying into it affects real users. Re-run with --yes (MCP: confirm: true) to go ahead.`,
          'confirmation_required',
        );
      }
      throw err;
    }
  }

  /** Turns many flags on or off in one environment, or archives / restores them, in one request. */
  async bulkUpdate(
    action: BulkAction,
    keys: string[],
    options: MutationOptions & { env?: string | undefined; project?: string | undefined } = {},
  ): Promise<BulkResult> {
    this.requireToken();
    const list = [...new Set(keys.map((k) => k.trim()).filter(Boolean))];
    if (list.length === 0) throw new ToggleError('Give at least one flag key.', 'invalid_argument', 2);
    if (list.length > BULK_MAX_KEYS) {
      throw new ToggleError(`You can change up to ${BULK_MAX_KEYS} flags at once (got ${list.length}).`, 'invalid_argument', 2);
    }
    const toggles = action === 'enable' || action === 'disable';
    if (toggles && !options.env) {
      throw new ToggleError(`Turning flags ${action === 'enable' ? 'on' : 'off'} needs an environment (--env, MCP: environment).`, 'invalid_argument', 2);
    }
    if (!toggles && options.env) {
      throw new ToggleError('Archiving and restoring apply to every environment, so leave out the environment.', 'invalid_argument', 2);
    }
    // Turning flags off is the safe direction and never needs confirmation.
    if (action === 'enable' && !options.confirmProtected) {
      const envs = await this.listEnvironments(options.project);
      const env = envs.find((e) => e.key === options.env);
      if (!env) {
        throw new ToggleError(`No environment "${options.env}". Environments: ${envs.map((e) => e.key).join(', ') || 'none'}.`, 'not_found');
      }
      if (isProtectedEnvironment(env)) {
        throw new ToggleError(
          `"${env.key}" is a protected environment, so turning these flags on affects real users. Re-run with --yes (MCP: confirm: true) to go ahead.`,
          'confirmation_required',
        );
      }
    }
    return this.api.post<BulkResult>(`${await this.projectPath(options.project)}/flags/bulk`, {
      action,
      ...(toggles ? { env: options.env } : {}),
      keys: list,
    });
  }

  async listSchedules(key: string, project?: string): Promise<Schedule[]> {
    this.requireToken();
    const res = await this.api.get<{ schedules: Schedule[] }>(`${await this.projectPath(project)}/flags/${enc(key)}/schedules`);
    return res.schedules;
  }

  /** Schedules turning a flag on or off, or setting its rollout, at `runAt` (epoch ms). */
  async scheduleChange(
    key: string,
    env: string,
    runAt: number,
    change: Exclude<ScheduledChange, { kind: 'draft' }>,
    options: MutationOptions & { project?: string | undefined } = {},
  ): Promise<Schedule> {
    if (change.kind === 'rollout' && (!Number.isInteger(change.percentage) || change.percentage < 0 || change.percentage > 100)) {
      throw new ToggleError(`A scheduled rollout takes a whole percentage from 0 to 100 (got "${change.percentage}").`, 'invalid_argument', 2);
    }
    if (!Number.isFinite(runAt)) throw new ToggleError('Pick a time for the change.', 'invalid_argument', 2);
    if (runAt < this.now() - 60_000) {
      throw new ToggleError('That time has already passed. Pick a time in the future.', 'invalid_argument', 2);
    }
    // Validates the environment, and asks for confirmation unless the change turns the flag off.
    await this.loadForChange(key, env, options.project, change.kind === 'turn_off' ? { confirmProtected: true } : options);
    const res = await this.api.post<{ schedule: Schedule }>(`${await this.projectPath(options.project)}/flags/${enc(key)}/schedules`, {
      environment: env,
      runAt: Math.round(runAt),
      change,
    });
    return res.schedule;
  }

  async cancelSchedule(key: string, scheduleId: string, project?: string): Promise<Schedule> {
    this.requireToken();
    const res = await this.api.delete<{ schedule: Schedule }>(
      `${await this.projectPath(project)}/flags/${enc(key)}/schedules/${enc(scheduleId)}`,
    );
    return res.schedule;
  }

  /**
   * Runs a rollout-plan request. A 404 for the route itself means the server predates gradual
   * rollouts; a 404 for a flag or plan that doesn't exist is passed on as it is.
   */
  private async rolloutPlans<T>(key: string, project: string | undefined, request: () => Promise<T>, flagChecked = false): Promise<T> {
    try {
      return await request();
    } catch (err) {
      if (!(err instanceof ApiError) || err.status !== 404) throw err;
      if (!err.structured || flagChecked) throw new ToggleError(GRADUAL_ROLLOUTS_UNSUPPORTED, 'unsupported');
      // The flag exists, so the route is what's missing; otherwise getFlag explains the 404.
      await this.getFlag(key, project);
      throw new ToggleError(GRADUAL_ROLLOUTS_UNSUPPORTED, 'unsupported');
    }
  }

  private async plansPath(key: string, project?: string): Promise<string> {
    return `${await this.projectPath(project)}/flags/${enc(key)}/rollout-plans`;
  }

  async listRolloutPlans(key: string, project?: string): Promise<RolloutPlan[]> {
    this.requireToken();
    const path = await this.plansPath(key, project);
    const res = await this.rolloutPlans(key, project, () => this.api.get<{ plans: RolloutPlan[] }>(path));
    return res.plans;
  }

  /** Plans a gradual rollout: the steps raise the percentage served `variation` at set times. */
  async createRolloutPlan(
    key: string,
    env: string,
    steps: RampStepInput[],
    options: MutationOptions & { variation?: string | undefined; project?: string | undefined } = {},
  ): Promise<RolloutPlan> {
    const { detail } = await this.loadForChange(key, env, options.project, options);
    if (detail.flag.variations.length < 2) {
      throw new ToggleError(`"${key}" has one variation, so there is nothing to roll out.`, 'unsupported');
    }
    if (options.variation && !detail.flag.variations.some((v) => v.key === options.variation)) {
      throw new ToggleError(
        `"${key}" has no variation "${options.variation}". Variations: ${detail.flag.variations.map((v) => v.key).join(', ')}.`,
        'invalid_argument',
        2,
      );
    }
    const path = await this.plansPath(key, options.project);
    const body = {
      environment: env,
      ...(options.variation ? { variation: options.variation } : {}),
      steps: steps.map((s) => ({ percentage: s.percentage, at: s.at === 'now' ? 'now' : Math.round(s.at) })),
    };
    return this.rolloutPlans(key, options.project, () => this.api.post<RolloutPlan>(path, body), true);
  }

  async pauseRolloutPlan(key: string, planId: string, project?: string): Promise<RolloutPlan> {
    this.requireToken();
    const path = `${await this.plansPath(key, project)}/${enc(planId)}/pause`;
    return this.planAction(key, project, () => this.api.post<RolloutPlan>(path));
  }

  /** Resuming carries on raising the percentage, so a protected environment needs confirmation. */
  async resumeRolloutPlan(key: string, planId: string, options: MutationOptions & { project?: string | undefined } = {}): Promise<RolloutPlan> {
    this.requireToken();
    if (!options.confirmProtected) {
      const plan = (await this.listRolloutPlans(key, options.project)).find((p) => p.id === planId);
      if (plan) {
        const envKey = plan.environment.key;
        const env = isProtectedEnvironment({ key: envKey })
          ? { key: envKey }
          : (await this.listEnvironments(options.project)).find((e) => e.key === envKey);
        if (env && isProtectedEnvironment(env)) throw resumeNeedsConfirm(envKey);
      }
    }
    const path = `${await this.plansPath(key, options.project)}/${enc(planId)}/resume`;
    return this.planAction(key, options.project, () => this.api.post<RolloutPlan>(path));
  }

  async cancelRolloutPlan(key: string, planId: string, project?: string): Promise<RolloutPlan> {
    this.requireToken();
    const path = `${await this.plansPath(key, project)}/${enc(planId)}`;
    return this.planAction(key, project, () => this.api.delete<RolloutPlan>(path));
  }

  /** For one plan: a 404 is "no such plan" when the plans list works, else the route is missing. */
  private async planAction(key: string, project: string | undefined, request: () => Promise<RolloutPlan>): Promise<RolloutPlan> {
    try {
      return await request();
    } catch (err) {
      if (!(err instanceof ApiError) || err.status !== 404) throw err;
      if (!err.structured) throw new ToggleError(GRADUAL_ROLLOUTS_UNSUPPORTED, 'unsupported');
      await this.listRolloutPlans(key, project);
      throw err;
    }
  }

  /** Combines a code search with the flag's state in `env` into a removal checklist. */
  async removalPlan(report: FlagRefsReport, env: string, project?: string): Promise<RemovalPlan> {
    return planFlagRemoval(report, await this.getFlag(report.key, project), env);
  }

  async flagTypes(project?: string): Promise<{ source: string; count: number }> {
    const flags = await this.listFlags({ project });
    const source = generateFlagTypes(flags, { org: await this.org(), project: await this.project(project) });
    return { source, count: flags.length };
  }
}

function resumeNeedsConfirm(env: string): ToggleError {
  return new ToggleError(
    `"${env}" is a protected environment, so resuming this rollout affects real users. Re-run with --yes (MCP: confirm: true) to go ahead.`,
    'confirmation_required',
  );
}

function cleanKeys(keys: string[]): string[] {
  const out = [...new Set(keys.map((k) => k.trim()).filter(Boolean))];
  if (out.length === 0) throw new ToggleError('Give at least one context key.', 'invalid_argument', 2);
  return out;
}

function dropEmpty(targets: Record<string, string[]>): Record<string, string[]> {
  return Object.fromEntries(Object.entries(targets).filter(([, list]) => list.length > 0));
}
