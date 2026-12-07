import { realpath } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  BULK_MAX_KEYS,
  createKeyIntoEnvFile,
  findFlagReferences,
  insideRoot,
  parseWhen,
  rampPreset,
  validateRampSteps,
  summarizeDetail,
  summarizeFlag,
  Toggle,
  ToggleError,
  verifyLocalKey,
  VERSION,
  type EnvVars,
  type GitCheck,
  type RampStepInput,
  type Schedule,
} from '@x1991/toggle-cli';
import { z } from 'zod';

export interface ToggleMcpOptions {
  toggle: Toggle;
  /** Directory that relative env-file paths resolve against (the project the agent works in). */
  cwd: string;
  env?: EnvVars;
  gitCheck?: GitCheck;
}

const project = z
  .string()
  .min(1)
  .optional()
  .describe('Project slug. Defaults to the saved default project, or the only project in the org.');
const flagKey = z.string().min(1).max(64).describe('Flag key, e.g. "new-checkout".');
const environment = z.string().min(1).describe('Environment key, e.g. "development" or "production".');
const confirm = z
  .boolean()
  .optional()
  .describe('Must be true to change a protected environment such as production. Ask the user first.');
const contextKeys = z.array(z.string().min(1).max(256)).min(1).max(500).describe('Context keys, e.g. user IDs.');

function ok(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data) }] };
}

function fail(err: unknown): CallToolResult {
  const e = err instanceof ToggleError ? err : new ToggleError(err instanceof Error ? err.message : String(err));
  return { content: [{ type: 'text', text: JSON.stringify({ error: { code: e.code, message: e.message } }) }], isError: true };
}

/** Wraps a handler so every failure becomes a readable tool error instead of a protocol error. */
function handle<A>(fn: (args: A) => Promise<unknown>): (args: A) => Promise<CallToolResult> {
  return async (args: A) => {
    try {
      return ok(await fn(args));
    } catch (err) {
      return fail(err);
    }
  };
}

const planId = z.string().min(1).max(128).describe('Rollout plan id, from list_rollout_plans or plan_gradual_rollout.');
const TIME_HELP =
  'An ISO 8601 time with an offset (e.g. "2026-12-07T09:00:00+01:00"), or "now", "in 2h", "tomorrow 09:00", "fri 09:00". Times without an offset use the time zone of the machine running this server.';

function withIso(s: Schedule): Schedule & { runAtIso: string } {
  return { ...s, runAtIso: new Date(s.runAt).toISOString() };
}

/** Resolves a directory the agent passed and refuses anything outside the server's working directory. */
async function directoryInside(cwd: string, dir: string | undefined): Promise<string> {
  const root = await realpath(cwd).catch(() => resolve(cwd));
  const target = resolve(root, dir ?? '.');
  const real = await realpath(target).catch(() => target);
  if (!insideRoot(root, target) || !insideRoot(root, real)) {
    throw new ToggleError(`dir must be inside the project directory (${root}). Pass a path relative to it.`, 'invalid_argument');
  }
  return real;
}

function assertEnvFileName(file: string): void {
  if (!basename(file).startsWith('.env')) {
    throw new ToggleError(`Refusing to write a key to "${file}": the file name must start with .env (e.g. .env.local).`, 'invalid_argument');
  }
}

export function createToggleMcpServer(options: ToggleMcpOptions): McpServer {
  const { toggle, cwd } = options;
  const env = options.env ?? process.env;
  const server = new McpServer(
    { name: 'toggle', version: VERSION },
    {
      instructions:
        'Manage Toggle feature flags. Read tools are safe. Changes to protected environments (production) need confirm: true; ask the user before passing it. SDK secrets are never returned: create_sdk_key writes them to an env file and verify_sdk_key reads them from one. To remove a flag from code, start with find_flag_references and archive only after the code without it is deployed.',
    },
  );

  server.registerTool(
    'list_projects',
    {
      title: 'List projects',
      description: 'List the projects in the Toggle organisation of the current token.',
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async () => {
      const projects = await toggle.listProjects();
      return projects.map((p) => ({ slug: p.slug, name: p.name, flags: p.flag_count, environments: p.env_count }));
    }),
  );

  server.registerTool(
    'list_environments',
    {
      title: 'List environments',
      description: 'List the environments of a project and whether each one is protected.',
      inputSchema: { project },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async (args: { project?: string | undefined }) => {
      const envs = await toggle.listEnvironments(args.project);
      return envs.map((e) => ({ key: e.key, name: e.name, protected: e.is_protected }));
    }),
  );

  server.registerTool(
    'list_flags',
    {
      title: 'List flags',
      description:
        'List flags in a project. Pass environment to include whether each flag is on and what it serves there. Pass archived: true to list archived flags instead.',
      inputSchema: { project, environment: environment.optional(), archived: z.boolean().optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async (args: { project?: string | undefined; environment?: string | undefined; archived?: boolean | undefined }) => {
      const flags = await toggle.listFlags({ project: args.project, env: args.environment, archived: args.archived });
      return flags.map((f) => summarizeFlag(f, args.environment && f.config ? { [args.environment]: f.config } : undefined));
    }),
  );

  server.registerTool(
    'get_flag',
    {
      title: 'Get flag',
      description: 'Get one flag: its variations and, per environment, whether it is on, what it serves, targets and rule count.',
      inputSchema: { key: flagKey, project },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async (args: { key: string; project?: string | undefined }) => summarizeDetail(await toggle.getFlag(args.key, args.project))),
  );

  server.registerTool(
    'create_flag',
    {
      title: 'Create flag',
      description:
        'Create a flag. It starts off in every environment. Boolean flags get variations "on" (true) and "off" (false). clientSide: true makes it visible to browser (client) SDK keys.',
      inputSchema: {
        key: flagKey,
        name: z.string().min(1).max(120).optional().describe('Human-readable name. Defaults to the key.'),
        type: z.enum(['boolean', 'string', 'number', 'json']).default('boolean'),
        description: z.string().max(500).optional(),
        clientSide: z.boolean().optional().describe('Expose to client-side SDK keys. Default false.'),
        temporary: z.boolean().optional().describe('Temporary release flag (default true) or a permanent one.'),
        project,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    handle(
      async (args: {
        key: string;
        name?: string | undefined;
        type: 'boolean' | 'string' | 'number' | 'json';
        description?: string | undefined;
        clientSide?: boolean | undefined;
        temporary?: boolean | undefined;
        project?: string | undefined;
      }) =>
        summarizeDetail(
          await toggle.createFlag(
            {
              key: args.key,
              name: args.name,
              type: args.type,
              description: args.description,
              clientSide: args.clientSide,
              temporary: args.temporary,
            },
            args.project,
          ),
        ),
    ),
  );

  server.registerTool(
    'set_flag_enabled',
    {
      title: 'Turn flag on or off',
      description:
        'Turn a flag on or off in one environment. Turning it on starts serving its targeting to real traffic in that environment; in a protected environment (production) this changes what live users see and requires confirm: true. Turning it off serves the off variation to everyone.',
      inputSchema: { key: flagKey, environment, enabled: z.boolean(), confirm, project },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    handle(
      async (args: { key: string; environment: string; enabled: boolean; confirm?: boolean | undefined; project?: string | undefined }) =>
        toggle.setEnabled(args.key, args.environment, args.enabled, { confirmProtected: args.confirm, project: args.project }),
    ),
  );

  server.registerTool(
    'set_rollout',
    {
      title: 'Set percentage rollout',
      description:
        'For a flag with exactly two variations, serve the first variation to `percent`% of contexts and the second to the rest, in one environment. Replaces the default serve. In a protected environment (production) this changes what live users see and requires confirm: true.',
      inputSchema: {
        key: flagKey,
        environment,
        percent: z.number().min(0).max(100).describe('0 to 100, up to three decimals.'),
        confirm,
        project,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    handle(
      async (args: { key: string; environment: string; percent: number; confirm?: boolean | undefined; project?: string | undefined }) =>
        toggle.setRollout(args.key, args.environment, args.percent, { confirmProtected: args.confirm, project: args.project }),
    ),
  );

  server.registerTool(
    'add_targets',
    {
      title: 'Add individual targets',
      description:
        'Serve a variation to specific context keys (e.g. user IDs) in one environment, moving them out of any other variation. Requires confirm: true in a protected environment.',
      inputSchema: { key: flagKey, environment, variation: z.string().min(1).describe('Variation key to serve, e.g. "on".'), contextKeys, confirm, project },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    handle(
      async (args: {
        key: string;
        environment: string;
        variation: string;
        contextKeys: string[];
        confirm?: boolean | undefined;
        project?: string | undefined;
      }) =>
        toggle.addTargets(args.key, args.environment, args.variation, args.contextKeys, {
          confirmProtected: args.confirm,
          project: args.project,
        }),
    ),
  );

  server.registerTool(
    'remove_targets',
    {
      title: 'Remove individual targets',
      description:
        'Stop individually targeting context keys in one environment (from one variation, or from all if variation is omitted). Requires confirm: true in a protected environment.',
      inputSchema: { key: flagKey, environment, contextKeys, variation: z.string().min(1).optional(), confirm, project },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    handle(
      async (args: {
        key: string;
        environment: string;
        contextKeys: string[];
        variation?: string | undefined;
        confirm?: boolean | undefined;
        project?: string | undefined;
      }) =>
        toggle.removeTargets(args.key, args.environment, args.contextKeys, {
          variation: args.variation,
          confirmProtected: args.confirm,
          project: args.project,
        }),
    ),
  );

  server.registerTool(
    'archive_flag',
    {
      title: 'Archive flag',
      description:
        'Archive a flag in every environment: SDKs stop receiving it, so code that still reads it gets its fallback value. Needs the admin role. Reversible with restore_flag. Ask the user before archiving.',
      inputSchema: { key: flagKey, project },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    handle(async (args: { key: string; project?: string | undefined }) => toggle.archiveFlag(args.key, args.project)),
  );

  server.registerTool(
    'restore_flag',
    {
      title: 'Restore flag',
      description: 'Restore an archived flag so SDKs receive it again with its previous configuration.',
      inputSchema: { key: flagKey, project },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    handle(async (args: { key: string; project?: string | undefined }) => summarizeDetail(await toggle.restoreFlag(args.key, args.project))),
  );

  server.registerTool(
    'flag_history',
    {
      title: 'Flag history',
      description: 'Recent changes to a flag from the audit log, newest first: when, who and what changed.',
      inputSchema: { key: flagKey, limit: z.number().int().min(1).max(200).optional(), project },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async (args: { key: string; limit?: number | undefined; project?: string | undefined }) =>
      toggle.history(args.key, { project: args.project, ...(args.limit ? { limit: args.limit } : {}) }),
    ),
  );

  server.registerTool(
    'evaluate',
    {
      title: 'Evaluate flag',
      description: 'Evaluate a flag for one context in one environment, using the published ruleset. Returns the value, variation and reason.',
      inputSchema: {
        key: flagKey,
        environment,
        contextKey: z.string().min(1).max(256).describe('Targeting key, e.g. a user ID.'),
        kind: z.string().min(1).max(64).optional().describe('Context kind, default "user".'),
        attributes: z.record(z.string(), z.unknown()).optional().describe('Attributes used by targeting rules, e.g. {"plan":"pro"}.'),
        project,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(
      async (args: {
        key: string;
        environment: string;
        contextKey: string;
        kind?: string | undefined;
        attributes?: Record<string, unknown> | undefined;
        project?: string | undefined;
      }) => {
        const res = await toggle.evaluate(
          args.key,
          args.environment,
          { key: args.contextKey, kind: args.kind, attributes: args.attributes },
          args.project,
        );
        return { environment: args.environment, rulesetVersion: res.rulesetVersion, ...res.result };
      },
    ),
  );

  server.registerTool(
    'create_sdk_key',
    {
      title: 'Create SDK key into env file',
      description:
        'Create an SDK key for an environment and write it to a .env file (default .env.local) as TOGGLE_SDK_KEY (server), or for client keys VITE_TOGGLE_CLIENT_KEY when the project\'s package.json depends on vite and NEXT_PUBLIC_TOGGLE_CLIENT_KEY otherwise, replacing any old value. The secret is never returned. Reports whether git ignores the file. Needs the admin role.',
      inputSchema: {
        environment,
        kind: z.enum(['server', 'client']).default('server'),
        envFile: z.string().min(1).default('.env.local').describe('Path relative to the project directory; name must start with .env.'),
        variable: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).optional().describe('Variable name. Overrides the default chosen from the key kind.'),
        project,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    handle(
      async (args: {
        environment: string;
        kind: 'server' | 'client';
        envFile: string;
        variable?: string | undefined;
        project?: string | undefined;
      }) => {
        assertEnvFileName(args.envFile);
        const r = await createKeyIntoEnvFile(toggle, {
          env: args.environment,
          kind: args.kind,
          file: args.envFile,
          cwd,
          variable: args.variable,
          label: 'Created by the Toggle MCP server',
          project: args.project,
          gitCheck: options.gitCheck,
        });
        return {
          ...r,
          ...(r.gitignored === 'not-ignored' ? { warning: `${r.wrote.file} is not ignored by git. Add it to .gitignore.` } : {}),
        };
      },
    ),
  );

  server.registerTool(
    'verify_sdk_key',
    {
      title: 'Verify SDK key',
      description:
        'Check the SDK key stored in an env file (or, without envFile, in the server environment, .env.local or .env) against Toggle. Returns the environment, key kind, ruleset version and visible flags. Never returns the key.',
      inputSchema: {
        envFile: z.string().min(1).optional().describe('Path relative to the project directory, e.g. ".env.local".'),
        variable: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).optional().describe('Variable name. Default TOGGLE_SDK_KEY, then NEXT_PUBLIC_TOGGLE_CLIENT_KEY, then VITE_TOGGLE_CLIENT_KEY.'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async (args: { envFile?: string | undefined; variable?: string | undefined }) =>
      verifyLocalKey(toggle, { cwd, env, envFile: args.envFile, variable: args.variable }),
    ),
  );

  server.registerTool(
    'find_stale_flags',
    {
      title: 'Find stale flags',
      description:
        'Flags that look ready to remove from code: unchanged for `days` days (default 30) and serving one variation everywhere, not evaluated recently, or temporary. Each comes with the reasons. Good candidates to delete from code, then archive.',
      inputSchema: { days: z.number().int().min(1).max(365).optional(), project },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async (args: { days?: number | undefined; project?: string | undefined }) =>
      toggle.findStaleFlags({ project: args.project, ...(args.days !== undefined ? { days: args.days } : {}) }),
    ),
  );

  server.registerTool(
    'copy_flag_config',
    {
      title: 'Copy flag targeting between environments',
      description:
        "Copy a flag's targeting (on/off state, default serve, off variation, individual targets, rules, prerequisites) from one environment to another, replacing the target's. Use dryRun: true to preview the changes first. Copying into a protected environment (production) changes what live users see and requires confirm: true.",
      inputSchema: {
        key: flagKey,
        from: environment.describe('Environment to copy from, e.g. "development".'),
        to: environment.describe('Environment to copy into, e.g. "production".'),
        dryRun: z.boolean().optional().describe('Only show what would change.'),
        confirm,
        project,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    handle(
      async (args: {
        key: string;
        from: string;
        to: string;
        dryRun?: boolean | undefined;
        confirm?: boolean | undefined;
        project?: string | undefined;
      }) =>
        toggle.copyConfig(args.key, args.from, args.to, {
          dryRun: args.dryRun,
          confirmProtected: args.confirm,
          project: args.project,
        }),
    ),
  );

  server.registerTool(
    'find_flag_references',
    {
      title: 'Find flag references in code',
      description:
        'Search the project for every place a flag key is used: quoted string literals in any text file, each labelled with the SDK call it looks like (bool, useFlag, getBooleanValue, ...), "string literal" or "type definition" (generated toggle-flags.d.ts), plus unquoted mentions in .env, Markdown and JSON files. Uses git ls-files inside a git repository. Reads files only; no network. dir must be inside the project directory.',
      inputSchema: {
        key: flagKey,
        dir: z.string().min(1).optional().describe('Directory to search, relative to the project directory. Default: the project directory.'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async (args: { key: string; dir?: string | undefined }) =>
      findFlagReferences(args.key, { dir: await directoryInside(cwd, args.dir), displayDir: args.dir ?? '.' }),
    ),
  );

  server.registerTool(
    'bulk_update_flags',
    {
      title: 'Change many flags at once',
      description: `Turn up to ${BULK_MAX_KEYS} flags on (enable) or off (disable) in one environment, or archive or restore them in every environment, in one request. Returns a result per key (updated, unchanged, not_found, quota_exceeded, or review_required when the environment needs a reviewed change request). Enabling in a protected environment (production) changes what live users see and requires confirm: true; ask the user first. Disabling never needs confirmation. Archiving makes SDKs stop receiving the flags; ask the user before archiving.`,
      inputSchema: {
        action: z.enum(['enable', 'disable', 'archive', 'restore']),
        keys: z.array(flagKey).min(1).max(BULK_MAX_KEYS),
        environment: environment.optional().describe('Required for enable and disable; leave out for archive and restore.'),
        confirm,
        project,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    handle(
      async (args: {
        action: 'enable' | 'disable' | 'archive' | 'restore';
        keys: string[];
        environment?: string | undefined;
        confirm?: boolean | undefined;
        project?: string | undefined;
      }) => toggle.bulkUpdate(args.action, args.keys, { env: args.environment, confirmProtected: args.confirm, project: args.project }),
    ),
  );

  server.registerTool(
    'schedule_flag_change',
    {
      title: 'Schedule a flag change',
      description: `Schedule turning a flag on (turn_on) or off (turn_off), or setting a two-way rollout percentage (rollout, with percentage), in one environment at a later time. ${TIME_HELP} Scheduling turn_on or rollout in a protected environment (production) requires confirm: true; ask the user first.`,
      inputSchema: {
        key: flagKey,
        environment,
        at: z.string().min(1).max(64).describe(TIME_HELP),
        change: z.enum(['turn_on', 'turn_off', 'rollout']),
        percentage: z.number().int().min(0).max(100).optional().describe('For change: rollout. Whole percent served the first variation.'),
        confirm,
        project,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    handle(
      async (args: {
        key: string;
        environment: string;
        at: string;
        change: 'turn_on' | 'turn_off' | 'rollout';
        percentage?: number | undefined;
        confirm?: boolean | undefined;
        project?: string | undefined;
      }) => {
        if (args.change === 'rollout' && args.percentage === undefined) {
          throw new ToggleError('A rollout change needs percentage (0 to 100).', 'invalid_argument');
        }
        if (args.change !== 'rollout' && args.percentage !== undefined) {
          throw new ToggleError('percentage only applies to change: rollout.', 'invalid_argument');
        }
        const change =
          args.change === 'rollout' ? ({ kind: 'rollout', percentage: args.percentage! } as const) : ({ kind: args.change } as const);
        const runAt = parseWhen(args.at, Date.now());
        return withIso(
          await toggle.scheduleChange(args.key, args.environment, runAt, change, { confirmProtected: args.confirm, project: args.project }),
        );
      },
    ),
  );

  server.registerTool(
    'list_scheduled_changes',
    {
      title: 'List scheduled changes',
      description: 'Scheduled changes for a flag that are waiting or running, plus recent failures, soonest first. runAt is epoch milliseconds; runAtIso is UTC.',
      inputSchema: { key: flagKey, project },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async (args: { key: string; project?: string | undefined }) => (await toggle.listSchedules(args.key, args.project)).map(withIso)),
  );

  server.registerTool(
    'cancel_scheduled_change',
    {
      title: 'Cancel a scheduled change',
      description: 'Cancel a scheduled change that has not run yet. Fails with a conflict if it already ran.',
      inputSchema: { key: flagKey, scheduleId: z.string().min(1).max(128), project },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    handle(async (args: { key: string; scheduleId: string; project?: string | undefined }) =>
      withIso(await toggle.cancelSchedule(args.key, args.scheduleId, args.project)),
    ),
  );

  server.registerTool(
    'plan_gradual_rollout',
    {
      title: 'Plan a gradual rollout',
      description: `Raise the share of contexts served a variation step by step on a schedule, in one environment. Pass steps (up to 10; percentages that stay the same or go up, times at least 15 minutes apart; only the first may be "now") or a preset: week = 1% now, 10% after 1 day, 50% after 3 days, 100% after 7 days; 3days = 10% now, 50% after 1 day, 100% after 3 days. ${TIME_HELP} In a protected environment (production) this changes what live users see and requires confirm: true; ask the user first.`,
      inputSchema: {
        key: flagKey,
        environment,
        steps: z
          .array(z.object({ percentage: z.number().min(0).max(100), at: z.string().min(1).max(64) }))
          .min(1)
          .max(10)
          .optional(),
        preset: z.enum(['week', '3days']).optional(),
        variation: z.string().min(1).optional().describe('Variation to roll out. Default: the server picks the first variation.'),
        confirm,
        project,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    handle(
      async (args: {
        key: string;
        environment: string;
        steps?: Array<{ percentage: number; at: string }> | undefined;
        preset?: 'week' | '3days' | undefined;
        variation?: string | undefined;
        confirm?: boolean | undefined;
        project?: string | undefined;
      }) => {
        if (Boolean(args.steps) === Boolean(args.preset)) {
          throw new ToggleError('Pass either steps or preset.', 'invalid_argument');
        }
        const now = Date.now();
        const steps: RampStepInput[] = args.steps
          ? validateRampSteps(
              args.steps.map((s) => ({ percentage: s.percentage, at: s.at.trim().toLowerCase() === 'now' ? 'now' : parseWhen(s.at, now) })),
              now,
            )
          : rampPreset(args.preset!, now);
        return toggle.createRolloutPlan(args.key, args.environment, steps, {
          variation: args.variation,
          confirmProtected: args.confirm,
          project: args.project,
        });
      },
    ),
  );

  server.registerTool(
    'list_rollout_plans',
    {
      title: 'List gradual rollouts',
      description: 'Gradual rollout plans for a flag, with each step (percentage, time in epoch milliseconds, status) and whether the plan is running, paused, completed or cancelled.',
      inputSchema: { key: flagKey, project },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async (args: { key: string; project?: string | undefined }) => toggle.listRolloutPlans(args.key, args.project)),
  );

  server.registerTool(
    'pause_rollout_plan',
    {
      title: 'Pause a gradual rollout',
      description: 'Pause a running gradual rollout. The current percentage stays; later steps wait until it is resumed.',
      inputSchema: { key: flagKey, planId, project },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    handle(async (args: { key: string; planId: string; project?: string | undefined }) => toggle.pauseRolloutPlan(args.key, args.planId, args.project)),
  );

  server.registerTool(
    'resume_rollout_plan',
    {
      title: 'Resume a gradual rollout',
      description: 'Resume a paused gradual rollout so its remaining steps run. In a protected environment (production) this changes what live users see and requires confirm: true; ask the user first.',
      inputSchema: { key: flagKey, planId, confirm, project },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    handle(async (args: { key: string; planId: string; confirm?: boolean | undefined; project?: string | undefined }) =>
      toggle.resumeRolloutPlan(args.key, args.planId, { confirmProtected: args.confirm, project: args.project }),
    ),
  );

  server.registerTool(
    'cancel_rollout_plan',
    {
      title: 'Cancel a gradual rollout',
      description: "Cancel a gradual rollout: its remaining steps won't run. Can't be undone; plan a new one instead.",
      inputSchema: { key: flagKey, planId, project },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    handle(async (args: { key: string; planId: string; project?: string | undefined }) => toggle.cancelRolloutPlan(args.key, args.planId, args.project)),
  );

  return server;
}
