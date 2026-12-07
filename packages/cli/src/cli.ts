import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import { ApiClient, defaultSleep, ToggleError, type FetchLike } from './api.ts';
import { defaultConfigPath, loadConfig, removeConfig, resolveSettings, saveConfig, type EnvVars, type StoredConfig } from './config.ts';
import { deviceLogin } from './device.ts';
import { assertEnvName, type GitCheck } from './envfile.ts';
import { createKeyIntoEnvFile, displayPath, keyVariableFor, verifyLocalKey } from './setup.ts';
import { formatValue, plural, table } from './format.ts';
import { describeServe, iso, summarizeDetail, summarizeFlag, Toggle, type ChangeResult, type FlagSummary } from './ops.ts';
import { assertFlagKey, findFlagReferences, type FlagRefsReport, type RemovalPlan } from './refs.ts';
import type { BulkAction, BulkResult, RolloutPlan, Schedule, ValueType } from './types.ts';
import { VERSION } from './version.ts';
import { describeTime, localDateTime, localZone, parseRampSteps, parseWhen, RAMP_PRESET_NAMES, rampPreset, shortTime, utcDateTime } from './when.ts';

export interface CliIO {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  env: EnvVars;
  cwd: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  openBrowser?: (url: string) => void;
  gitCheck?: GitCheck;
  readStdin?: () => Promise<string>;
  configPath?: string;
  now?: () => number;
}

type OptionSpec = NonNullable<ParseArgsConfig['options']>;
type Values = Record<string, string | boolean | string[] | undefined>;

interface Ctx {
  io: CliIO;
  values: Values;
  args: string[];
  json: boolean;
  configPath: string;
  stored: StoredConfig;
  api: ApiClient;
  toggle: Toggle;
  out: (text: string) => void;
  info: (text: string) => void;
  print: (human: () => string, data: unknown) => void;
}

interface Command {
  usage: string;
  summary: string;
  args?: [min: number, max: number];
  options?: OptionSpec;
  /** Resolves to an exit code, or nothing for 0. */
  run: (ctx: Ctx) => Promise<void | number>;
}

const GLOBAL_OPTIONS: OptionSpec = {
  json: { type: 'boolean' },
  'base-url': { type: 'string' },
  token: { type: 'string' },
  org: { type: 'string' },
  project: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
};

const ENV = { env: { type: 'string' } } as const satisfies OptionSpec;
const YES = { yes: { type: 'boolean', short: 'y' } } as const satisfies OptionSpec;
const VALUE_TYPES: ValueType[] = ['boolean', 'string', 'number', 'json'];

class UsageError extends ToggleError {
  constructor(message: string) {
    super(message, 'usage', 2);
  }
}

function str(values: Values, name: string): string | undefined {
  const v = values[name];
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function need(values: Values, name: string, hint = `--${name} <value>`): string {
  const v = str(values, name);
  if (!v) throw new UsageError(`Missing ${hint}.`);
  return v;
}

function list(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function stateWord(enabled: boolean): string {
  return enabled ? 'on' : 'off';
}

function changeLine(verb: string, r: ChangeResult): string {
  return `${verb} ${r.flag} in ${r.environment}. ${r.enabled ? `Serving ${r.serving}.` : `Everyone gets the "${r.offVariation}" variation.`}${
    r.rulesetVersion !== null ? ` Ruleset version ${r.rulesetVersion}.` : ''
  }`;
}

function flagDetailText(s: FlagSummary): string {
  const traits = [s.type, s.temporary ? 'temporary' : 'permanent', s.clientSide ? 'client-side' : 'server only'];
  const lines = [`${s.key}  (${traits.join(', ')})`, `Name: ${s.name}`];
  if (s.description) lines.push(`Description: ${s.description}`);
  if (s.tags.length) lines.push(`Tags: ${s.tags.join(', ')}`);
  lines.push(`Variations: ${s.variations.map((v) => `${v.key} = ${formatValue(v.value)}`).join(', ')}`);
  const envs = Object.entries(s.environments ?? {});
  if (envs.length) {
    lines.push(
      '',
      table(
        ['ENVIRONMENT', 'STATE', 'SERVING', 'OFF', 'TARGETS', 'RULES'],
        envs.map(([key, e]) => [
          e.protected ? `${key} (protected)` : key,
          stateWord(e.enabled),
          e.serving,
          e.offVariation,
          String(Object.values(e.targets).reduce((a, b) => a + b, 0)),
          String(e.rules),
        ]),
      ),
    );
  }
  return lines.join('\n');
}

const COMMANDS: Record<string, Command> = {
  login: {
    usage: 'toggle login [--token <token> | --with-token] [--no-browser]',
    summary: 'Sign in through the browser, or save an API token',
    options: { 'with-token': { type: 'boolean' }, 'no-browser': { type: 'boolean' } },
    run: login,
  },
  logout: {
    usage: 'toggle logout',
    summary: 'Remove the saved token from this machine',
    run: logout,
  },
  whoami: {
    usage: 'toggle whoami',
    summary: 'Show the org, role and token in use',
    run: async (ctx) => {
      const me = await ctx.toggle.whoami();
      ctx.print(
        () =>
          table(
            ['', ''],
            [
              ['Org', `${me.org.slug} (${me.org.name})`],
              ['Role', me.role],
              ['Token', `${me.kind}${me.tokenName ? ` "${me.tokenName}"` : ''}`],
              ...(me.user?.email ? [['User', me.user.email]] : []),
              ['Server', ctx.api.baseUrl],
            ],
          )
            .split('\n')
            .slice(1)
            .join('\n'),
        { ...me, baseUrl: ctx.api.baseUrl },
      );
    },
  },
  'projects list': {
    usage: 'toggle projects list',
    summary: 'List projects in the org',
    run: async (ctx) => {
      const projects = await ctx.toggle.listProjects();
      const current = str(ctx.values, 'project') ?? ctx.io.env.TOGGLE_PROJECT ?? ctx.stored.project;
      ctx.print(
        () =>
          projects.length === 0
            ? 'No projects yet. Create one in the dashboard.'
            : table(
                ['', 'SLUG', 'NAME', 'FLAGS', 'ENVIRONMENTS'],
                projects.map((p) => [
                  p.slug === current ? '*' : '',
                  p.slug,
                  p.name,
                  String(p.flag_count ?? ''),
                  String(p.env_count ?? ''),
                ]),
              ),
        projects.map((p) => ({ slug: p.slug, name: p.name, flags: p.flag_count, environments: p.env_count, default: p.slug === current })),
      );
    },
  },
  use: {
    usage: 'toggle use <project>',
    summary: 'Make a project the default for later commands (toggle use <project>)',
    args: [1, 1],
    run: async (ctx) => {
      const slug = ctx.args[0]!;
      const projects = await ctx.toggle.listProjects();
      if (!projects.some((p) => p.slug === slug)) {
        throw new ToggleError(`No project "${slug}". Projects: ${projects.map((p) => p.slug).join(', ') || 'none'}.`, 'not_found');
      }
      await saveConfig(ctx.configPath, { ...ctx.stored, project: slug });
      ctx.print(() => `Default project is now ${slug}.`, { project: slug });
    },
  },
  'envs list': {
    usage: 'toggle envs list',
    summary: 'List environments in the project',
    run: async (ctx) => {
      const envs = await ctx.toggle.listEnvironments(str(ctx.values, 'project'));
      ctx.print(
        () =>
          table(
            ['KEY', 'NAME', 'PROTECTED', 'RULESET'],
            envs.map((e) => [e.key, e.name, e.is_protected ? 'yes' : 'no', e.ruleset_version !== undefined ? `v${e.ruleset_version}` : '']),
          ),
        envs.map((e) => ({ key: e.key, name: e.name, protected: e.is_protected, rulesetVersion: e.ruleset_version })),
      );
    },
  },
  'flags list': {
    usage: 'toggle flags list [--env <env>] [--archived]',
    summary: 'List flags, with their state in one environment',
    options: { ...ENV, archived: { type: 'boolean' } },
    run: async (ctx) => {
      const env = str(ctx.values, 'env');
      const archived = Boolean(ctx.values.archived);
      const flags = await ctx.toggle.listFlags({ env, archived });
      const summaries = flags.map((f) => summarizeFlag(f, env && f.config ? { [env]: f.config } : undefined));
      ctx.print(() => {
        if (flags.length === 0) {
          return archived ? 'No archived flags.' : 'No flags yet. Create one with: toggle flags create <key> --name "..."';
        }
        if (archived) {
          return table(['KEY', 'TYPE', 'ARCHIVED', 'NAME'], flags.map((f) => [f.key, f.value_type, iso(f.archived_at).slice(0, 10), f.name]));
        }
        if (env) {
          return table(
            ['KEY', 'TYPE', 'STATE', 'SERVING', 'NAME'],
            flags.map((f) => [f.key, f.value_type, f.config ? stateWord(f.config.enabled) : '-', describeServe(f.config?.default_serve), f.name]),
          );
        }
        return table(
          ['KEY', 'TYPE', 'CLIENT', 'NAME'],
          flags.map((f) => [f.key, f.value_type, f.client_side_available ? 'yes' : 'no', f.name]),
        );
      }, summaries);
    },
  },
  'flags get': {
    usage: 'toggle flags get <key>',
    summary: 'Show a flag and its state in every environment',
    args: [1, 1],
    run: async (ctx) => {
      const s = summarizeDetail(await ctx.toggle.getFlag(ctx.args[0]!));
      ctx.print(() => flagDetailText(s), s);
    },
  },
  'flags create': {
    usage: 'toggle flags create <key> --name <name> [--type boolean|string|number|json] [--client] [--description <text>] [--permanent]',
    summary: 'Create a flag (off in every environment)',
    args: [1, 1],
    options: {
      name: { type: 'string' },
      type: { type: 'string' },
      client: { type: 'boolean' },
      description: { type: 'string' },
      permanent: { type: 'boolean' },
    },
    run: async (ctx) => {
      const type = (str(ctx.values, 'type') ?? 'boolean') as ValueType;
      if (!VALUE_TYPES.includes(type)) throw new UsageError(`--type must be one of ${VALUE_TYPES.join(', ')}.`);
      const detail = await ctx.toggle.createFlag({
        key: ctx.args[0]!,
        name: str(ctx.values, 'name'),
        type,
        description: str(ctx.values, 'description'),
        clientSide: Boolean(ctx.values.client),
        temporary: !ctx.values.permanent,
      });
      const s = summarizeDetail(detail);
      ctx.print(
        () =>
          `Created ${s.type} flag ${s.key}. It is off in every environment.\nTurn it on with: toggle flags on ${s.key} --env development`,
        s,
      );
    },
  },
  'flags on': toggleCommand(true),
  'flags off': toggleCommand(false),
  'flags rollout': {
    usage: 'toggle flags rollout <key> --env <env> --percent <0-100> [--yes]',
    summary: 'Serve the first variation to a percentage of contexts, the second to the rest',
    args: [1, 1],
    options: { ...ENV, ...YES, percent: { type: 'string' } },
    run: async (ctx) => {
      const env = need(ctx.values, 'env');
      const percent = need(ctx.values, 'percent', '--percent <0-100>');
      const r = await ctx.toggle.setRollout(ctx.args[0]!, env, percent, { confirmProtected: Boolean(ctx.values.yes) });
      ctx.print(() => {
        const lines = [`${r.flag} in ${r.environment} now serves ${r.serving}.`];
        if (!r.enabled) {
          lines.push(`The flag is off in ${r.environment}, so nobody gets the rollout yet. Turn it on with: toggle flags on ${r.flag} --env ${r.environment}`);
        }
        return lines.join('\n');
      }, r);
    },
  },
  'flags target': {
    usage: 'toggle flags target <key> --env <env> (--variation <v> --add k1,k2 | --remove k1 [--variation <v>]) [--yes]',
    summary: 'Add or remove individually targeted context keys',
    args: [1, 1],
    options: { ...ENV, ...YES, variation: { type: 'string' }, add: { type: 'string' }, remove: { type: 'string' } },
    run: async (ctx) => {
      const env = need(ctx.values, 'env');
      const add = list(str(ctx.values, 'add'));
      const remove = list(str(ctx.values, 'remove'));
      if ((add.length > 0) === (remove.length > 0)) throw new UsageError('Pass either --add k1,k2 or --remove k1.');
      const confirmProtected = Boolean(ctx.values.yes);
      const variation = str(ctx.values, 'variation');
      if (add.length) {
        if (!variation) throw new UsageError('Missing --variation <variation> to serve the added keys.');
        const r = await ctx.toggle.addTargets(ctx.args[0]!, env, variation, add, { confirmProtected });
        ctx.print(() => `Targeted ${plural(add.length, 'key')} to "${variation}" for ${r.flag} in ${r.environment}.`, r);
      } else {
        const r = await ctx.toggle.removeTargets(ctx.args[0]!, env, remove, { confirmProtected, variation });
        ctx.print(() => `Removed ${plural(remove.length, 'key')} from the targets of ${r.flag} in ${r.environment}.`, r);
      }
    },
  },
  'flags archive': {
    usage: 'toggle flags archive <key>',
    summary: 'Archive a flag (SDKs stop receiving it; restore brings it back)',
    args: [1, 1],
    run: async (ctx) => {
      const r = await ctx.toggle.archiveFlag(ctx.args[0]!);
      ctx.print(() => `Archived ${r.flag}. SDKs no longer receive it. Undo with: toggle flags restore ${r.flag}`, r);
    },
  },
  'flags restore': {
    usage: 'toggle flags restore <key>',
    summary: 'Restore an archived flag',
    args: [1, 1],
    run: async (ctx) => {
      const s = summarizeDetail(await ctx.toggle.restoreFlag(ctx.args[0]!));
      ctx.print(() => `Restored ${s.key}.`, s);
    },
  },
  'flags history': {
    usage: 'toggle flags history <key> [--limit <n>]',
    summary: 'Show recent changes to a flag from the audit log',
    args: [1, 1],
    options: { limit: { type: 'string' } },
    run: async (ctx) => {
      const limit = str(ctx.values, 'limit') ? Number(str(ctx.values, 'limit')) : 20;
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new UsageError('--limit must be a whole number from 1 to 200.');
      const events = await ctx.toggle.history(ctx.args[0]!, { limit });
      ctx.print(
        () =>
          events.length === 0
            ? 'No changes recorded yet.'
            : table(['WHEN', 'WHO', 'WHAT'], events.map((e) => [e.at.replace('T', ' ').slice(0, 16), e.actor, e.summary])),
        events,
      );
    },
  },
  'flags stale': {
    usage: 'toggle flags stale [--days <n>]',
    summary: 'List flags that look ready to remove from code (unchanged for 30 days by default)',
    options: { days: { type: 'string' } },
    run: async (ctx) => {
      const days = str(ctx.values, 'days') ? Number(str(ctx.values, 'days')) : 30;
      if (!Number.isFinite(days) || days < 0) throw new UsageError('--days must be a positive number.');
      const report = await ctx.toggle.findStaleFlags({ days });
      ctx.print(
        () =>
          report.flags.length === 0
            ? `No flags look ready to remove (checked for ${plural(days, 'day')} without changes).`
            : table(
                ['KEY', 'UNCHANGED', 'WHY'],
                report.flags.map((f) => [f.key, plural(f.daysSinceChange, 'day'), f.reasons.join('; ')]),
              ),
        report,
      );
    },
  },
  'flags copy': {
    usage: 'toggle flags copy <key> --from <env> --to <env> [--dry-run] [--yes]',
    summary: "Copy a flag's targeting from one environment to another",
    args: [1, 1],
    options: { ...YES, from: { type: 'string' }, to: { type: 'string' }, 'dry-run': { type: 'boolean' } },
    run: async (ctx) => {
      const from = need(ctx.values, 'from', '--from <environment>');
      const to = need(ctx.values, 'to', '--to <environment>');
      const r = await ctx.toggle.copyConfig(ctx.args[0]!, from, to, {
        dryRun: Boolean(ctx.values['dry-run']),
        confirmProtected: Boolean(ctx.values.yes),
      });
      ctx.print(() => {
        if (r.changes.length === 0) return `${to} already matches ${from} for ${r.flag}. Nothing to copy.`;
        const lines = r.changes.map((c) => `  ${c.label}: ${c.before.join('; ') || '(none)'} -> ${c.after.join('; ') || '(none)'}`);
        const head = r.dryRun
          ? `Copying ${r.flag} from ${from} to ${to} would change:`
          : `Copied ${r.flag} from ${from} to ${to}${r.rulesetVersion !== null ? ` (ruleset version ${r.rulesetVersion})` : ''}:`;
        return [head, ...lines].join('\n');
      }, r);
    },
  },
  'flags refs': {
    usage: 'toggle flags refs <key> [--dir <path>] [--removal-plan --env <env>]',
    summary: 'Find every place a flag key is used in code; --removal-plan adds a checklist to remove it',
    args: [1, 1],
    options: { ...ENV, dir: { type: 'string' }, 'removal-plan': { type: 'boolean' } },
    run: flagRefs,
  },
  'flags bulk': {
    usage: 'toggle flags bulk <on|off|archive|restore> <key...> [--env <env>] [--yes]',
    summary: 'Turn many flags on or off in one environment, or archive or restore them, in one go',
    args: [2, 1000],
    options: { ...ENV, ...YES },
    run: flagsBulk,
  },
  'flags schedule': {
    usage: 'toggle flags schedule <key> --env <env> --at <time> (--on | --off | --rollout <0-100>) [--yes]',
    summary: 'Schedule turning a flag on or off, or a rollout percentage, for a later time',
    args: [1, 1],
    options: { ...ENV, ...YES, at: { type: 'string' }, on: { type: 'boolean' }, off: { type: 'boolean' }, rollout: { type: 'string' } },
    run: flagsSchedule,
  },
  'flags schedules': {
    usage: 'toggle flags schedules <key>',
    summary: 'List scheduled changes for a flag',
    args: [1, 1],
    run: async (ctx) => {
      const key = ctx.args[0]!;
      const schedules = await ctx.toggle.listSchedules(key);
      ctx.print(
        () =>
          schedules.length === 0
            ? `No scheduled changes for ${key}. Add one with: toggle flags schedule ${key} --env <env> --at "tomorrow 09:00" --on`
            : table(
                ['ID', 'ENVIRONMENT', 'CHANGE', `WHEN (${localZone()})`, 'UTC', 'STATUS'],
                schedules.map((s) => [
                  s.id,
                  s.envKey,
                  s.summary,
                  localDateTime(s.runAt),
                  utcDateTime(s.runAt).replace(/ UTC$/, ''),
                  s.status === 'failed' && s.error ? `failed: ${s.error}` : s.status,
                ]),
              ),
        schedules.map(withTimes),
      );
    },
  },
  'flags unschedule': {
    usage: 'toggle flags unschedule <key> <scheduleId>',
    summary: 'Cancel a scheduled change that has not run yet',
    args: [2, 2],
    run: async (ctx) => {
      const [key, id] = ctx.args as [string, string];
      const s = await ctx.toggle.cancelSchedule(key, id);
      ctx.print(() => `Cancelled "${s.summary}" for ${key} in ${s.envKey} (was due ${describeTime(s.runAt)}).`, withTimes(s));
    },
  },
  'flags ramp': {
    usage:
      'toggle flags ramp <key> --env <env> (--steps "1%:now,10%:tomorrow 09:00,100%:mon 09:00" | --preset week|3days) [--variation <v>] [--yes]\n       toggle flags ramp pause|resume|cancel <key> <planId> [--yes]',
    summary: 'Plan a gradual rollout that raises the percentage on a schedule; pause, resume or cancel one',
    args: [1, 3],
    options: { ...ENV, ...YES, steps: { type: 'string' }, preset: { type: 'string' }, variation: { type: 'string' } },
    run: flagsRamp,
  },
  'flags ramps': {
    usage: 'toggle flags ramps <key>',
    summary: 'List gradual rollouts for a flag, with their progress',
    args: [1, 1],
    run: async (ctx) => {
      const key = ctx.args[0]!;
      const plans = await ctx.toggle.listRolloutPlans(key);
      const now = (ctx.io.now ?? Date.now)();
      ctx.print(
        () =>
          plans.length === 0
            ? `No gradual rollouts for ${key}. Plan one with: toggle flags ramp ${key} --env <env> --preset week`
            : table(
                ['ID', 'ENVIRONMENT', 'VARIATION', 'STATUS', 'PROGRESS'],
                plans.map((p) => [p.id, p.environment.key, p.variation, p.status, rampTrack(p, now)]),
              ),
        plans,
      );
    },
  },
  'keys create': {
    usage: 'toggle keys create --env <env> --kind server|client [--write <file>] [--name <VAR>] [--label <label>]',
    summary: 'Create an SDK key; with --write, save it to an env file without printing it',
    options: { ...ENV, kind: { type: 'string' }, write: { type: 'string' }, name: { type: 'string' }, label: { type: 'string' } },
    run: keysCreate,
  },
  verify: {
    usage: 'toggle verify [--file <path>] [--var <NAME>]',
    summary: 'Check the SDK key in your env file or environment (never prints it)',
    options: { file: { type: 'string' }, var: { type: 'string' } },
    run: verify,
  },
  eval: {
    usage: 'toggle eval <key> --env <env> --user <id> [--attr k=v ...] [--kind <kind>]',
    summary: 'Evaluate a flag for one context on the server',
    args: [1, 1],
    options: { ...ENV, user: { type: 'string' }, attr: { type: 'string', multiple: true }, kind: { type: 'string' } },
    run: async (ctx) => {
      const env = need(ctx.values, 'env');
      const user = need(ctx.values, 'user', '--user <context key>');
      const attributes = parseAttributes((ctx.values.attr as string[] | undefined) ?? []);
      const res = await ctx.toggle.evaluate(ctx.args[0]!, env, { key: user, kind: str(ctx.values, 'kind'), attributes });
      const r = res.result;
      ctx.print(
        () =>
          [
            `${r.key} for ${user} in ${env}: ${formatValue(r.value)}`,
            table(
              ['', ''],
              [
                ['Variation', r.variation ?? '-'],
                ['Reason', r.reason + (r.ruleId ? ` (rule ${r.ruleId})` : '')],
                ...(r.bucket !== undefined ? [['Bucket', `${(r.bucket / 1000).toFixed(3)}%`]] : []),
                ['Ruleset', `v${res.rulesetVersion}`],
              ],
            )
              .split('\n')
              .slice(1)
              .join('\n'),
          ].join('\n'),
        { environment: env, context: { key: user, attributes }, rulesetVersion: res.rulesetVersion, ...r },
      );
    },
  },
  types: {
    usage: 'toggle types [--out <file>]',
    summary: 'Generate a ToggleFlags TypeScript interface from your flags',
    options: { out: { type: 'string' } },
    run: async (ctx) => {
      const { source, count } = await ctx.toggle.flagTypes(str(ctx.values, 'project'));
      const out = str(ctx.values, 'out');
      if (!out) {
        if (ctx.json) ctx.out(JSON.stringify({ flags: count, source }, null, 2));
        else ctx.out(source.trimEnd());
        return;
      }
      const path = resolve(ctx.io.cwd, out);
      await writeFile(path, source);
      ctx.print(() => `Wrote ToggleFlags (${plural(count, 'flag')}) to ${displayPath(ctx.io.cwd, path)}.`, {
        file: displayPath(ctx.io.cwd, path),
        flags: count,
      });
    },
  },
};

function toggleCommand(enabled: boolean): Command {
  const word = enabled ? 'on' : 'off';
  return {
    usage: `toggle flags ${word} <key> --env <env>${enabled ? ' [--yes]' : ''}`,
    summary: enabled ? 'Turn a flag on in one environment' : 'Turn a flag off in one environment (serves its off variation)',
    args: [1, 1],
    options: { ...ENV, ...YES },
    run: async (ctx) => {
      const env = need(ctx.values, 'env');
      const r = await ctx.toggle.setEnabled(ctx.args[0]!, env, enabled, { confirmProtected: Boolean(ctx.values.yes) });
      ctx.print(() => changeLine(`Turned ${word}`, r), r);
    },
  };
}

export function parseAttributes(pairs: string[]): Record<string, unknown> {
  const attrs: Record<string, unknown> = {};
  for (const pair of pairs) {
    const eq = pair.indexOf('=');
    if (eq <= 0) throw new UsageError(`--attr expects key=value (got "${pair}").`);
    const key = pair.slice(0, eq).trim();
    const raw = pair.slice(eq + 1);
    let value: unknown = raw;
    // Numbers, booleans, null, arrays and objects are sent as JSON; anything else as a string.
    if (/^(true|false|null|-?\d+(\.\d+)?|\[.*\]|\{.*\})$/s.test(raw.trim())) {
      try {
        value = JSON.parse(raw);
      } catch {
        value = raw;
      }
    }
    attrs[key] = value;
  }
  return attrs;
}

async function login(ctx: Ctx): Promise<void> {
  const { io, values } = ctx;
  let token = str(values, 'token');
  if (values['with-token']) {
    if (!io.readStdin) throw new UsageError('--with-token needs the token on standard input.');
    token = (await io.readStdin()).trim();
    if (!token) throw new UsageError('--with-token read an empty token from standard input.');
  }

  if (!token && io.env.TOGGLE_TOKEN) {
    const me = await ctx.toggle.whoami();
    ctx.print(
      () => `TOGGLE_TOKEN is set, so every command already uses it; nothing to save. Signed in to ${me.org.slug} as ${me.role}.`,
      { org: me.org, role: me.role, kind: me.kind, saved: false },
    );
    return;
  }

  let org: { slug: string; name: string };
  let role: string;
  if (token) {
    const api = new ApiClient({ baseUrl: ctx.api.baseUrl, token, fetch: io.fetch, sleep: io.sleep });
    const me = await new Toggle({ api }).whoami();
    org = me.org;
    role = me.role;
  } else {
    const result = await deviceLogin(ctx.api, clientName(), {
      sleep: io.sleep ?? defaultSleep,
      now: io.now,
      onCode: (start) => {
        ctx.info(`Open ${start.verificationUrl} and confirm the code ${start.userCode}.`);
        if (!values['no-browser'] && !io.env.CI && io.openBrowser) {
          try {
            io.openBrowser(start.verificationUrl);
            ctx.info('Opened your browser. Waiting for approval...');
          } catch {
            ctx.info('Waiting for approval...');
          }
        } else {
          ctx.info('Waiting for approval...');
        }
      },
    });
    token = result.token;
    org = result.org;
    role = result.role;
  }

  const next: StoredConfig = { baseUrl: ctx.api.baseUrl, token, org: org.slug };
  if (ctx.stored.project && ctx.stored.org === org.slug) next.project = ctx.stored.project;
  await saveConfig(ctx.configPath, next);
  ctx.print(
    () => `Signed in to ${org.slug} (${org.name}) as ${role}. Token saved to ${ctx.configPath}.`,
    { org, role, baseUrl: ctx.api.baseUrl, configPath: ctx.configPath, saved: true },
  );
}

/** Names the token after this machine, e.g. "CLI on ada-macbook". */
function clientName(): string {
  const host = hostname().replace(/\.local$/, '').trim();
  return (host || 'Toggle CLI').slice(0, 80);
}

async function logout(ctx: Ctx): Promise<void> {
  const had = Boolean(ctx.stored.token);
  const { token: _t, org: _o, project: _p, ...rest } = ctx.stored;
  if (Object.keys(rest).length > 0 && rest.baseUrl) await saveConfig(ctx.configPath, rest);
  else await removeConfig(ctx.configPath);
  const lines = [
    had
      ? `Signed out. Removed the saved token from ${ctx.configPath}. It stays valid until you revoke it in the dashboard.`
      : 'No saved token on this machine.',
  ];
  if (ctx.io.env.TOGGLE_TOKEN) lines.push('TOGGLE_TOKEN is still set in your environment, so commands keep using it.');
  ctx.print(() => lines.join('\n'), { removed: had, envTokenSet: Boolean(ctx.io.env.TOGGLE_TOKEN) });
}

async function keysCreate(ctx: Ctx): Promise<void> {
  const env = need(ctx.values, 'env');
  const kind = str(ctx.values, 'kind') ?? 'server';
  if (kind !== 'server' && kind !== 'client') throw new UsageError('--kind must be server or client.');
  const varName = str(ctx.values, 'name') ?? (await keyVariableFor(kind, ctx.io.cwd));
  assertEnvName(varName);
  const write = str(ctx.values, 'write');
  const label = str(ctx.values, 'label') ?? 'Created by the Toggle CLI';

  if (!write) {
    // Explicitly asked for: no file to write to, so the secret has to be shown once.
    const { key, secret } = await ctx.toggle.createSdkKey(env, kind, label);
    const meta = { id: key.id, kind: key.kind, label: key.label, environment: key.environment };
    ctx.info(`Created a ${kind} SDK key for ${env}. It is shown once; store it as ${varName}.`);
    if (ctx.json) ctx.out(JSON.stringify({ key: meta, variable: varName, secret }, null, 2));
    else ctx.out(secret);
    return;
  }

  const r = await createKeyIntoEnvFile(ctx.toggle, {
    env,
    kind,
    file: write,
    cwd: ctx.io.cwd,
    variable: varName,
    label,
    gitCheck: ctx.io.gitCheck,
  });
  if (r.gitignored === 'not-ignored') {
    ctx.info(`Warning: ${r.wrote.file} is not ignored by git. Add it to .gitignore so the key is never committed.`);
  }
  ctx.print(
    () =>
      `Created a ${kind} SDK key for ${env}.\nWrote ${r.wrote.variable} to ${r.wrote.file}${r.wrote.action === 'replaced' ? ' (replaced the old value)' : ''}.`,
    r,
  );
}

async function verify(ctx: Ctx): Promise<void> {
  const r = await verifyLocalKey(ctx.toggle, {
    cwd: ctx.io.cwd,
    env: ctx.io.env,
    envFile: str(ctx.values, 'file'),
    variable: str(ctx.values, 'var'),
  });
  ctx.print(
    () =>
      [
        `The ${r.variable} in ${r.source} works.`,
        table(
          ['', ''],
          [
            ['Project', r.project],
            ['Environment', r.environment],
            ['Key kind', r.keyKind],
            ['Ruleset', `v${r.rulesetVersion}`],
            ['Flags', String(r.flagCount)],
          ],
        )
          .split('\n')
          .slice(1)
          .join('\n'),
        ...(r.flags.length
          ? ['', table(['KEY', 'TYPE', 'STATE'], r.flags.map((f) => [f.key, f.valueType, stateWord(f.enabled)]))]
          : []),
      ].join('\n'),
    r,
  );
}

// ---- flags refs ------------------------------------------------------------------

function placeOf(dir: string): string {
  return dir === '.' || dir === './' ? 'in this folder' : `under ${dir}`;
}

function refsText(report: FlagRefsReport): string {
  const searched = `${plural(report.filesScanned, 'file')} ${report.search === 'git' ? 'git knows about ' : ''}${placeOf(report.dir)}`;
  const rows = [
    ...report.references.map((r) => ({ file: r.file, at: `${r.line}:${r.column}`, usage: r.usage, text: r.text, mention: false })),
    ...report.mentions.map((m) => ({ file: m.file, at: `${m.line}:${m.column}`, usage: 'mention', text: m.text, mention: true })),
  ];
  const atWidth = Math.max(...rows.map((r) => r.at.length));
  const usageWidth = Math.max(...rows.map((r) => r.usage.length));
  const group = (list: typeof rows) => {
    const out: string[] = [];
    let current = '';
    for (const r of list) {
      if (r.file !== current) {
        out.push('', r.file);
        current = r.file;
      }
      out.push(`  ${r.at.padEnd(atWidth)}  ${r.usage.padEnd(usageWidth)}  ${r.text}`);
    }
    return out;
  };
  const refs = rows.filter((r) => !r.mention);
  const mentions = rows.filter((r) => r.mention);
  const lines: string[] = [];
  if (refs.length) {
    const files = new Set(refs.map((r) => r.file)).size;
    lines.push(`${plural(refs.length, 'reference')} to ${report.key} in ${plural(files, 'file')} (searched ${searched}):`, ...group(refs));
  } else {
    lines.push(`No code references to ${report.key} (searched ${searched}).`);
  }
  if (mentions.length) {
    const files = new Set(mentions.map((r) => r.file)).size;
    lines.push('', `Also mentioned ${plural(mentions.length, 'time')} in ${plural(files, 'env, Markdown or JSON file')}:`, ...group(mentions));
  }
  return lines.join('\n');
}

function removalPlanText(plan: RemovalPlan): string {
  const lines = ['', `Removal plan (${plan.environment})`, plan.reason];
  if (plan.callSites.length) {
    lines.push('');
    const at = plan.callSites.map((c) => `${c.file}:${c.line}`);
    const atWidth = Math.max(...at.map((a) => a.length));
    const usageWidth = Math.max(...plan.callSites.map((c) => c.usage.length));
    plan.callSites.forEach((c, i) => lines.push(`  ${at[i]!.padEnd(atWidth)}  ${c.usage.padEnd(usageWidth)}  ${c.action}`));
  }
  lines.push('', ...plan.steps.map((step, i) => `${i + 1}. ${step}`));
  return lines.join('\n');
}

async function flagRefs(ctx: Ctx): Promise<number> {
  const key = ctx.args[0]!;
  assertFlagKey(key);
  const removal = Boolean(ctx.values['removal-plan']);
  const env = str(ctx.values, 'env');
  if (removal && !env) {
    throw new UsageError('--removal-plan needs --env <env> (usually production): the plan keeps the value the flag serves there.');
  }
  if (!removal && env) throw new UsageError('--env only applies with --removal-plan.');
  const dirArg = str(ctx.values, 'dir') ?? '.';
  const report = await findFlagReferences(key, { dir: resolve(ctx.io.cwd, dirArg), displayDir: dirArg });
  const found = report.references.length + report.mentions.length > 0;
  if (!found) {
    const hint = removal
      ? ` If the code that used it is already deployed without it, archive it: toggle flags archive ${key}`
      : ' Check the key with "toggle flags list", or pass --dir to search another folder.';
    if (ctx.json) ctx.out(JSON.stringify(report, null, 2));
    ctx.info(
      `toggle: No references to "${key}" in ${plural(report.filesScanned, 'file')} ${report.search === 'git' ? 'git knows about ' : ''}${placeOf(report.dir)}.${hint}`,
    );
    return 1;
  }
  const plan = removal ? await ctx.toggle.removalPlan(report, env!) : undefined;
  ctx.print(() => refsText(report) + (plan ? `\n${removalPlanText(plan)}` : ''), plan ? { ...report, removalPlan: plan } : report);
  return 0;
}

// ---- bulk, schedules and gradual rollouts ------------------------------------------

const BULK_ACTIONS: Record<string, BulkAction> = { on: 'enable', off: 'disable', archive: 'archive', restore: 'restore' };

function bulkStatus(action: BulkAction, r: BulkResult['results'][number]): string {
  if (r.status === 'updated') return { enable: 'turned on', disable: 'turned off', archive: 'archived', restore: 'restored' }[action];
  if (r.status === 'unchanged') return action === 'enable' ? 'already on' : action === 'disable' ? 'already off' : 'unchanged';
  return r.message ? `${r.status.replace('_', ' ')}: ${r.message}` : r.status.replace('_', ' ');
}

async function flagsBulk(ctx: Ctx): Promise<number> {
  const [word, ...keys] = ctx.args as [string, ...string[]];
  const action = BULK_ACTIONS[word];
  if (!action) throw new UsageError(`Unknown bulk action "${word}". Use on, off, archive or restore.`);
  const env = str(ctx.values, 'env');
  if ((action === 'enable' || action === 'disable') && !env) throw new UsageError(`Missing --env <env> to turn flags ${word}.`);
  if ((action === 'archive' || action === 'restore') && env) {
    throw new UsageError(`${action === 'archive' ? 'Archiving' : 'Restoring'} applies to every environment, so leave out --env.`);
  }
  const r = await ctx.toggle.bulkUpdate(action, keys, { env, confirmProtected: Boolean(ctx.values.yes) });
  const failed = r.results.filter((x) => x.status !== 'updated' && x.status !== 'unchanged').length;
  ctx.print(() => {
    const verb = { enable: 'Turned on', disable: 'Turned off', archive: 'Archived', restore: 'Restored' }[action];
    const versions = Object.entries(r.rulesetVersions);
    const head = `${verb} ${r.updated} of ${plural(r.results.length, 'flag')}${r.environment ? ` in ${r.environment}` : ''}.${
      versions.length === 1 ? ` Ruleset version ${versions[0]![1]}.` : versions.length > 1 ? ` Ruleset versions: ${versions.map(([k, v]) => `${k} v${v}`).join(', ')}.` : ''
    }`;
    return [head, table(['KEY', 'RESULT'], r.results.map((x) => [x.key, bulkStatus(action, x)]))].join('\n');
  }, r);
  return failed > 0 ? 1 : 0;
}

function withTimes(s: Schedule): Schedule & { runAtIso: string } {
  return { ...s, runAtIso: iso(s.runAt) };
}

function wholePercent(raw: string, flag: string): number {
  const n = Number(raw.trim().replace(/%$/, ''));
  if (!Number.isInteger(n) || n < 0 || n > 100) throw new UsageError(`${flag} takes a whole percentage from 0 to 100 (got "${raw}").`);
  return n;
}

async function flagsSchedule(ctx: Ctx): Promise<void> {
  const key = ctx.args[0]!;
  const env = need(ctx.values, 'env');
  const at = need(ctx.values, 'at', '--at <time> (e.g. "tomorrow 09:00", "in 2h" or 2026-12-07T09:00)');
  const rollout = str(ctx.values, 'rollout');
  const picked = [ctx.values.on && '--on', ctx.values.off && '--off', rollout !== undefined && '--rollout'].filter(Boolean);
  if (picked.length !== 1) {
    throw new UsageError(`Pass exactly one of --on, --off or --rollout <0-100>${picked.length ? ` (got ${picked.join(' and ')})` : ''}.`);
  }
  const change = ctx.values.on
    ? ({ kind: 'turn_on' } as const)
    : ctx.values.off
      ? ({ kind: 'turn_off' } as const)
      : ({ kind: 'rollout', percentage: wholePercent(rollout!, '--rollout') } as const);
  const runAt = parseWhen(at, (ctx.io.now ?? Date.now)());
  const s = await ctx.toggle.scheduleChange(key, env, runAt, change, { confirmProtected: Boolean(ctx.values.yes) });
  ctx.print(
    () =>
      `Scheduled "${s.summary}" for ${key} in ${s.envKey}: ${describeTime(s.runAt)}.\nCancel with: toggle flags unschedule ${key} ${s.id}`,
    withTimes(s),
  );
}

function currentPercent(plan: RolloutPlan): number {
  if (typeof plan.currentPercentage === 'number') return plan.currentPercentage;
  const applied = plan.steps.filter((s) => s.status === 'applied');
  return applied.length ? applied[applied.length - 1]!.percentage : 0;
}

/** "[##--] 10% → 50% next Fri 09:00": one character per step, # applied, - pending. */
export function rampTrack(plan: RolloutPlan, now: number): string {
  const marks = plan.steps.map((s) => (s.status === 'applied' ? '#' : s.status === 'failed' ? '!' : s.status === 'skipped' ? 'x' : '-'));
  const head = `[${marks.join('')}] ${currentPercent(plan)}%`;
  const next = plan.steps.find((s) => s.status === 'pending');
  if (plan.status === 'paused') return `${head}, paused${plan.pausedReason ? `: ${plan.pausedReason}` : ''}`;
  if (plan.status === 'cancelled') return `${head}, cancelled`;
  if (plan.status === 'completed' || !next) return `${head}, done`;
  const when = shortTime(typeof plan.nextStepAt === 'number' ? plan.nextStepAt : next.at, now);
  return `${head} → ${next.percentage}% ${when.startsWith('to') ? when : `next ${when}`}`;
}

function planStepsText(plan: RolloutPlan): string {
  return table(
    ['', '', ''],
    plan.steps.map((s) => [`${s.percentage}%`, describeTime(s.at), s.status]),
  )
    .split('\n')
    .slice(1)
    .map((l) => `  ${l}`)
    .join('\n');
}

async function flagsRamp(ctx: Ctx): Promise<void> {
  const verb = ctx.args[0]!;
  const now = (ctx.io.now ?? Date.now)();
  if (ctx.args.length === 3 && (verb === 'pause' || verb === 'resume' || verb === 'cancel')) {
    const [, key, planId] = ctx.args as [string, string, string];
    if (verb === 'pause') {
      const p = await ctx.toggle.pauseRolloutPlan(key, planId);
      ctx.print(() => `Paused the rollout of ${key} in ${p.environment.key} at ${currentPercent(p)}%. Resume with: toggle flags ramp resume ${key} ${p.id}`, p);
    } else if (verb === 'resume') {
      const p = await ctx.toggle.resumeRolloutPlan(key, planId, { confirmProtected: Boolean(ctx.values.yes) });
      ctx.print(() => `Resumed the rollout of ${key} in ${p.environment.key}: ${rampTrack(p, now)}`, p);
    } else {
      const p = await ctx.toggle.cancelRolloutPlan(key, planId);
      ctx.print(() => `Cancelled the gradual rollout of ${key} in ${p.environment.key}. Its remaining steps won't run.`, p);
    }
    return;
  }
  if (ctx.args.length !== 1) {
    throw new UsageError(`Use "toggle flags ramp <key> --env <env> ..." or "toggle flags ramp pause|resume|cancel <key> <planId>".\nUsage: ${COMMANDS['flags ramp']!.usage}`);
  }
  const key = verb;
  const env = need(ctx.values, 'env');
  const stepsSpec = str(ctx.values, 'steps');
  const preset = str(ctx.values, 'preset');
  if (Boolean(stepsSpec) === Boolean(preset)) {
    throw new UsageError(`Pass either --steps "1%:now,10%:tomorrow 09:00,100%:mon 09:00" or --preset ${RAMP_PRESET_NAMES.join('|')}.`);
  }
  const steps = stepsSpec ? parseRampSteps(stepsSpec, now) : rampPreset(preset!, now);
  const p = await ctx.toggle.createRolloutPlan(key, env, steps, {
    variation: str(ctx.values, 'variation'),
    confirmProtected: Boolean(ctx.values.yes),
  });
  ctx.print(
    () =>
      [
        `Planned a gradual rollout of ${key} in ${p.environment.key} (plan ${p.id}), serving "${p.variation}":`,
        planStepsText(p),
        `See progress with: toggle flags ramps ${key}`,
        `Pause with: toggle flags ramp pause ${key} ${p.id}`,
      ].join('\n'),
    p,
  );
}

function helpText(): string {
  const width = Math.max(...Object.keys(COMMANDS).map((k) => k.length));
  return [
    `toggle ${VERSION}: manage Toggle feature flags from the terminal.`,
    '',
    'Usage: toggle <command> [options]',
    '',
    'Commands:',
    ...Object.entries(COMMANDS).map(([name, c]) => `  ${name.padEnd(width)}  ${c.summary}`),
    '',
    'Global options:',
    '  --json              Print machine-readable JSON',
    '  --project <slug>    Project to use (default: "toggle use", else the only project)',
    '  --org <slug>        Organisation (default: the token\'s org)',
    '  --base-url <url>    Toggle server (default: https://toggle.x1991labs.com, or TOGGLE_BASE_URL)',
    '  --token <token>     API token (prefer TOGGLE_TOKEN or "toggle login")',
    '',
    'Run "toggle <command> --help" for a command\'s options.',
  ].join('\n');
}

function findCommand(argv: string[]): { name: string; command: Command; rest: string[] } | null {
  const words: string[] = [];
  for (const a of argv) {
    if (a.startsWith('-')) break;
    words.push(a);
    if (words.length === 2) break;
  }
  const two = words.slice(0, 2).join(' ');
  if (words.length === 2 && COMMANDS[two]) {
    return { name: two, command: COMMANDS[two], rest: removeFirst(argv, words.slice(0, 2)) };
  }
  const one = words[0];
  if (one && COMMANDS[one]) return { name: one, command: COMMANDS[one], rest: removeFirst(argv, [one]) };
  return null;
}

function removeFirst(argv: string[], words: string[]): string[] {
  const rest = [...argv];
  for (const w of words) rest.splice(rest.indexOf(w), 1);
  return rest;
}

const GROUPS = ['projects', 'envs', 'flags', 'keys'];

/** Runs the CLI and returns the process exit code. Never throws. */
export async function run(argv: string[], io: CliIO): Promise<number> {
  const json = argv.includes('--json');
  const fail = (err: unknown): number => {
    const e =
      err instanceof ToggleError
        ? err
        : new ToggleError(err instanceof Error ? err.message : String(err), 'error');
    if (json) io.stderr(JSON.stringify({ error: { code: e.code, message: e.message } }));
    else io.stderr(`toggle: ${e.message}`);
    return e.exitCode;
  };

  try {
    if (argv.length === 0 || argv[0] === 'help' || argv[0] === '--help' || argv[0] === '-h') {
      io.stdout(helpText());
      return 0;
    }
    if (argv[0] === '--version' || argv[0] === '-v' || argv[0] === 'version') {
      io.stdout(VERSION);
      return 0;
    }
    const found = findCommand(argv);
    if (!found) {
      const group = GROUPS.find((g) => g === argv[0]);
      if (group) {
        const subs = Object.keys(COMMANDS).filter((k) => k.startsWith(`${group} `));
        throw new UsageError(`Unknown "${group}" command. Try: ${subs.join(', ')}.`);
      }
      throw new UsageError(`Unknown command "${argv[0]}". Run "toggle --help" to see commands.`);
    }
    const { name, command, rest } = found;
    // --env-file was the old name of verify's --file. Node.js intercepts it, so it was removed.
    if (rest.some((a) => a === '--env-file' || a.startsWith('--env-file='))) {
      throw new UsageError(`Unknown option '--env-file'. Use --file <path> instead.\nUsage: ${command.usage}`);
    }

    let parsed: { values: Values; positionals: string[] };
    try {
      parsed = parseArgs({
        args: rest,
        options: { ...GLOBAL_OPTIONS, ...(command.options ?? {}) },
        allowPositionals: true,
        strict: true,
      }) as { values: Values; positionals: string[] };
    } catch (err) {
      throw new UsageError(`${(err as Error).message.split('\n')[0]!.replace(/\. To specify .*$/, '.')}\nUsage: ${command.usage}`);
    }
    if (parsed.values.help) {
      io.stdout(`${command.summary}.\n\nUsage: ${command.usage}`);
      return 0;
    }
    const [min, max] = command.args ?? [0, 0];
    if (parsed.positionals.length < min || parsed.positionals.length > max) {
      throw new UsageError(
        `${parsed.positionals.length < min ? 'Missing an argument' : `Unexpected argument "${parsed.positionals[max]}"`}.\nUsage: ${command.usage}`,
      );
    }

    const configPath = io.configPath ?? defaultConfigPath(io.env);
    const stored = await loadConfig(configPath);
    const settings = resolveSettings(
      {
        baseUrl: str(parsed.values, 'base-url'),
        token: name === 'login' ? undefined : str(parsed.values, 'token'),
        org: str(parsed.values, 'org'),
        project: str(parsed.values, 'project'),
      },
      io.env,
      stored,
    );
    const api = new ApiClient({ baseUrl: settings.baseUrl, token: settings.token, fetch: io.fetch, sleep: io.sleep });
    const toggle = new Toggle({ api, org: settings.org, project: settings.project, now: io.now });
    const ctx: Ctx = {
      io,
      values: parsed.values,
      args: parsed.positionals,
      json,
      configPath,
      stored,
      api,
      toggle,
      out: io.stdout,
      info: io.stderr,
      print: (human, data) => io.stdout(json ? JSON.stringify(data, null, 2) : human()),
    };
    return (await command.run(ctx)) ?? 0;
  } catch (err) {
    return fail(err);
  }
}

/** Opens a URL in the default browser without waiting for it. */
export function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '""', url]]
        : ['xdg-open', [url]];
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
  child.on('error', () => {});
  child.unref();
}
