/**
 * Runs the real `toggle` CLI and MCP operations against the real route handlers (no HTTP server):
 * the CLI's fetch is wired straight into the Next.js handlers on a fresh in-memory database.
 * Imports the built packages (`npm run build:packages`), the same entry points npm users get.
 */
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ApiClient, run, Toggle, type CliIO } from '@x1991/toggle-cli';
import { createToggleMcpServer } from '@x1991/toggle-mcp';
import { POST as approveOrDeny } from '../src/app/api/cli/authorize/route.ts';
import { POST as startDevice } from '../src/app/api/cli/device/route.ts';
import { POST as pollToken } from '../src/app/api/cli/token/route.ts';
import { GET as getAudit } from '../src/app/api/orgs/[org]/audit/route.ts';
import { POST as evaluate } from '../src/app/api/orgs/[org]/projects/[project]/environments/[env]/evaluate/route.ts';
import { POST as createKey } from '../src/app/api/orgs/[org]/projects/[project]/environments/[env]/keys/route.ts';
import { GET as listEnvironments } from '../src/app/api/orgs/[org]/projects/[project]/environments/route.ts';
import { PUT as putConfig } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/environments/[env]/route.ts';
import { DELETE as cancelSchedule } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/schedules/[schedule]/route.ts';
import { GET as listSchedules, POST as createSchedule } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/schedules/route.ts';
import { POST as bulkFlags } from '../src/app/api/orgs/[org]/projects/[project]/flags/bulk/route.ts';
import { POST as pausePlan } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/rollout-plans/[plan]/pause/route.ts';
import { POST as resumePlan } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/rollout-plans/[plan]/resume/route.ts';
import { DELETE as cancelPlan } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/rollout-plans/[plan]/route.ts';
import { GET as listPlans, POST as createPlan } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/rollout-plans/route.ts';
import { GET as previewCopy, POST as copyConfig } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/copy/route.ts';
import { POST as restoreFlag } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/restore/route.ts';
import { DELETE as archiveFlag, GET as getFlag } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/route.ts';
import { GET as staleFlags } from '../src/app/api/orgs/[org]/projects/[project]/flags/stale/route.ts';
import { GET as listFlags, POST as createFlag } from '../src/app/api/orgs/[org]/projects/[project]/flags/route.ts';
import { GET as listProjects } from '../src/app/api/orgs/[org]/projects/route.ts';
import { POST as createToken } from '../src/app/api/orgs/[org]/tokens/route.ts';
import { GET as verifySdk } from '../src/app/api/v1/sdk/verify/route.ts';
import { GET as whoami } from '../src/app/api/v1/whoami/route.ts';
import { closeDb } from '../src/server/db.ts';
import { authedRequest, cookieForIdentity, ctx, resetDatabase } from './helpers.ts';

type Handler = (req: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

const P = '/api/orgs/:org/projects/:project';
const ROUTES: Array<[string, string, Handler]> = [
  ['GET', '/api/v1/whoami', whoami as Handler],
  ['GET', '/api/v1/sdk/verify', verifySdk as Handler],
  ['POST', '/api/cli/device', startDevice as Handler],
  ['POST', '/api/cli/token', pollToken as Handler],
  ['GET', '/api/orgs/:org/projects', listProjects as Handler],
  ['GET', '/api/orgs/:org/audit', getAudit as Handler],
  ['GET', `${P}/environments`, listEnvironments as Handler],
  ['POST', `${P}/environments/:env/keys`, createKey as Handler],
  ['POST', `${P}/environments/:env/evaluate`, evaluate as Handler],
  ['GET', `${P}/flags`, listFlags as Handler],
  ['POST', `${P}/flags`, createFlag as Handler],
  ['GET', `${P}/flags/stale`, staleFlags as Handler],
  ['POST', `${P}/flags/bulk`, bulkFlags as Handler],
  ['GET', `${P}/flags/:flag/schedules`, listSchedules as Handler],
  ['POST', `${P}/flags/:flag/schedules`, createSchedule as Handler],
  ['DELETE', `${P}/flags/:flag/schedules/:schedule`, cancelSchedule as Handler],
  ['GET', `${P}/flags/:flag/rollout-plans`, listPlans as Handler],
  ['POST', `${P}/flags/:flag/rollout-plans`, createPlan as Handler],
  ['POST', `${P}/flags/:flag/rollout-plans/:plan/pause`, pausePlan as Handler],
  ['POST', `${P}/flags/:flag/rollout-plans/:plan/resume`, resumePlan as Handler],
  ['DELETE', `${P}/flags/:flag/rollout-plans/:plan`, cancelPlan as Handler],
  ['GET', `${P}/flags/:flag`, getFlag as Handler],
  ['GET', `${P}/flags/:flag/copy`, previewCopy as Handler],
  ['POST', `${P}/flags/:flag/copy`, copyConfig as Handler],
  ['DELETE', `${P}/flags/:flag`, archiveFlag as Handler],
  ['POST', `${P}/flags/:flag/restore`, restoreFlag as Handler],
  ['PUT', `${P}/flags/:flag/environments/:env`, putConfig as Handler],
];

function match(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split('/');
  const b = path.split('/');
  if (a.length !== b.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.startsWith(':')) params[a[i]!.slice(1)] = decodeURIComponent(b[i]!);
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

/** A fetch that hands each request to the matching route handler. */
async function handlerFetch(input: string, init?: RequestInit): Promise<Response> {
  const req = new Request(input, init);
  const path = new URL(req.url).pathname;
  for (const [method, pattern, handler] of ROUTES) {
    const params = method === req.method ? match(pattern, path) : null;
    if (params) return handler(req, ctx(params));
  }
  return new Response(JSON.stringify({ error: { code: 'not_found', message: `No route for ${req.method} ${path}` } }), { status: 404 });
}

let home: string;
let project: string;
let serviceToken: string;
const adminCookie = () => cookieForIdentity('admin');

async function cli(argv: string[], options: { token?: string | null; onStderr?: (line: string) => void } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  let pending: Promise<unknown> = Promise.resolve();
  const io: CliIO = {
    stdout: (t) => out.push(t),
    stderr: (t) => {
      err.push(t);
      const p = options.onStderr?.(t);
      if (p) pending = p;
    },
    env: {
      TOGGLE_BASE_URL: 'http://localhost',
      ...(options.token === null ? {} : { TOGGLE_TOKEN: options.token ?? serviceToken }),
    },
    cwd: project,
    fetch: handlerFetch,
    // Polling waits for the browser approval started from stderr instead of a real timer.
    sleep: async () => {
      await pending;
    },
    gitCheck: () => 'ignored',
    configPath: join(home, 'config.json'),
  };
  const code = await run(argv, io);
  return { code, stdout: out.join('\n'), stderr: err.join('\n') };
}

beforeAll(async () => {
  await resetDatabase();
  home = await mkdtemp(join(tmpdir(), 'toggle-cli-e2e-home-'));
  project = await mkdtemp(join(tmpdir(), 'toggle-cli-e2e-project-'));
  // First dashboard visit creates the org, membership and the default project.
  const res = await listProjects(authedRequest('http://localhost/api/orgs/acme/projects', adminCookie()), ctx({ org: 'acme' }));
  expect(res.status).toBe(200);
  const tokenRes = await createToken(
    authedRequest('http://localhost/api/orgs/acme/tokens', adminCookie(), {
      method: 'POST',
      body: JSON.stringify({ kind: 'service', name: 'cli e2e', role: 'admin' }),
    }),
    ctx({ org: 'acme' }),
  );
  expect(tokenRes.status).toBe(201);
  serviceToken = ((await tokenRes.json()) as { secret: string }).secret;
});

afterAll(async () => {
  await closeDb();
});

describe('toggle CLI against the real API', () => {
  it('signs in with the device flow and saves the token', async () => {
    const r = await cli(['login', '--no-browser'], {
      token: null,
      onStderr: (line) => {
        const code = /confirm the code (\S+)\./.exec(line)?.[1];
        if (!code) return undefined;
        return approveOrDeny(
          authedRequest('http://localhost/api/cli/authorize', adminCookie(), {
            method: 'POST',
            body: JSON.stringify({ code, decision: 'approve' }),
          }),
          ctx({}),
        );
      },
    });
    expect(r.stderr).toMatch(/Open http:\/\/localhost\/\S+ and confirm the code/);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^Signed in to acme \(.+\) as admin\./);
    const saved = JSON.parse(await readFile(join(home, 'config.json'), 'utf8'));
    expect(saved.token).toMatch(/^tgl_pat_/);
    expect(saved.org).toBe('acme');
    expect(r.stdout + r.stderr).not.toContain(saved.token);
    expect((await stat(join(home, 'config.json'))).mode & 0o777).toBe(0o600);

    // The saved personal token works on its own.
    const me = await cli(['whoami', '--json'], { token: null });
    expect(me.code, me.stderr).toBe(0);
    expect(JSON.parse(me.stdout)).toMatchObject({ kind: 'personal', org: { slug: 'acme' }, role: 'admin' });
  });

  it('whoami with a service token', async () => {
    const r = await cli(['whoami', '--json']);
    expect(r.code, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ kind: 'service', org: { slug: 'acme' }, role: 'admin', tokenName: 'cli e2e' });
  });

  it('lists projects and environments', async () => {
    const p = await cli(['projects', 'list', '--json']);
    expect(p.code, p.stderr).toBe(0);
    expect(JSON.parse(p.stdout).map((x: { slug: string }) => x.slug)).toContain('default');
    const e = await cli(['envs', 'list', '--json', '--project', 'default']);
    expect(JSON.parse(e.stdout).map((x: { key: string }) => x.key)).toEqual(['development', 'production']);
  });

  it('creates a flag, turns it on, rolls it out, targets users and evaluates', async () => {
    const created = await cli(['flags', 'create', 'cli-e2e', '--name', 'CLI e2e', '--project', 'default']);
    expect(created.code, created.stderr).toBe(0);

    const on = await cli(['flags', 'on', 'cli-e2e', '--env', 'development', '--project', 'default', '--json']);
    expect(on.code, on.stderr).toBe(0);
    expect(JSON.parse(on.stdout)).toMatchObject({ enabled: true, environment: 'development' });

    const refused = await cli(['flags', 'on', 'cli-e2e', '--env', 'production', '--project', 'default']);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/protected environment/);

    const rollout = await cli(['flags', 'rollout', 'cli-e2e', '--env', 'development', '--percent', '0', '--project', 'default']);
    expect(rollout.code, rollout.stderr).toBe(0);
    expect(rollout.stdout).toContain('now serves on 0%, off 100%');

    const target = await cli(['flags', 'target', 'cli-e2e', '--env', 'development', '--variation', 'on', '--add', 'user-1', '--project', 'default']);
    expect(target.code, target.stderr).toBe(0);

    const hit = await cli(['eval', 'cli-e2e', '--env', 'development', '--user', 'user-1', '--project', 'default', '--json']);
    expect(hit.code, hit.stderr).toBe(0);
    expect(JSON.parse(hit.stdout)).toMatchObject({ value: true, variation: 'on', reason: 'TARGET_MATCH' });
    const miss = await cli(['eval', 'cli-e2e', '--env', 'development', '--user', 'user-2', '--project', 'default', '--json']);
    expect(JSON.parse(miss.stdout)).toMatchObject({ value: false, variation: 'off', reason: 'FALLTHROUGH' });

    const get = await cli(['flags', 'get', 'cli-e2e', '--project', 'default', '--json']);
    expect(JSON.parse(get.stdout).environments).toMatchObject({
      development: { enabled: true, serving: 'on 0%, off 100%', targets: { on: 1 } },
      production: { enabled: false },
    });

    const history = await cli(['flags', 'history', 'cli-e2e', '--project', 'default', '--json']);
    expect(history.code, history.stderr).toBe(0);
    expect(JSON.parse(history.stdout).length).toBeGreaterThanOrEqual(4);
  });

  it('writes an SDK key to .env.local without printing it, then verifies it', async () => {
    const r = await cli(['keys', 'create', '--env', 'development', '--kind', 'server', '--write', '.env.local', '--project', 'default']);
    expect(r.code, r.stderr).toBe(0);
    const file = await readFile(join(project, '.env.local'), 'utf8');
    const secret = /^TOGGLE_SDK_KEY=(tgl_srv_\S+)$/m.exec(file)?.[1];
    expect(secret).toBeTruthy();
    expect(r.stdout + r.stderr).not.toContain(secret!);

    const v = await cli(['verify', '--file', '.env.local'], { token: null });
    expect(v.code, v.stderr).toBe(0);
    expect(v.stdout).toContain('The TOGGLE_SDK_KEY in .env.local works.');
    expect(v.stdout).toMatch(/Environment\s+development/);
    expect(v.stdout).toMatch(/cli-e2e\s+boolean\s+on/);
    expect(v.stdout).not.toContain(secret!);
  });

  it('generates types and finds no stale flags', async () => {
    const t = await cli(['types', '--project', 'default']);
    expect(t.code, t.stderr).toBe(0);
    expect(t.stdout).toContain('"cli-e2e": boolean;');
    const s = await cli(['flags', 'stale', '--days', '1', '--project', 'default', '--json']);
    expect(s.code, s.stderr).toBe(0);
    expect(JSON.parse(s.stdout)).toMatchObject({ days: 1, source: 'server', flags: [] });
  });

  it('previews and copies targeting into production', async () => {
    const dry = await cli(['flags', 'copy', 'cli-e2e', '--from', 'development', '--to', 'production', '--dry-run', '--project', 'default', '--json']);
    expect(dry.code, dry.stderr).toBe(0);
    expect(JSON.parse(dry.stdout).changes.map((c: { field: string }) => c.field)).toContain('enabled');
    const refused = await cli(['flags', 'copy', 'cli-e2e', '--from', 'development', '--to', 'production', '--project', 'default']);
    expect(refused.code).toBe(1);
    const copied = await cli(['flags', 'copy', 'cli-e2e', '--from', 'development', '--to', 'production', '--yes', '--project', 'default']);
    expect(copied.code, copied.stderr).toBe(0);
    expect(copied.stdout).toMatch(/^Copied cli-e2e from development to production/);
    const get = await cli(['flags', 'get', 'cli-e2e', '--project', 'default', '--json']);
    expect(JSON.parse(get.stdout).environments.production).toMatchObject({ enabled: true, targets: { on: 1 } });
  });

  it('archives and restores', async () => {
    const a = await cli(['flags', 'archive', 'cli-e2e', '--project', 'default']);
    expect(a.code, a.stderr).toBe(0);
    const list = await cli(['flags', 'list', '--archived', '--project', 'default', '--json']);
    expect(JSON.parse(list.stdout).map((f: { key: string }) => f.key)).toContain('cli-e2e');
    const r = await cli(['flags', 'restore', 'cli-e2e', '--project', 'default']);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toBe('Restored cli-e2e.');
  });

  it('turns flags on and off in bulk, then archives and restores them', async () => {
    for (const key of ['bulk-a', 'bulk-b']) {
      const c = await cli(['flags', 'create', key, '--project', 'default']);
      expect(c.code, c.stderr).toBe(0);
    }
    const on = await cli(['flags', 'bulk', 'on', 'bulk-a', 'bulk-b', 'ghost', '--env', 'development', '--project', 'default', '--json']);
    expect(on.code).toBe(1); // "ghost" does not exist
    expect(JSON.parse(on.stdout)).toMatchObject({
      action: 'enable',
      environment: 'development',
      updated: 2,
      results: [
        { key: 'bulk-a', status: 'updated' },
        { key: 'bulk-b', status: 'updated' },
        { key: 'ghost', status: 'not_found' },
      ],
    });

    const refused = await cli(['flags', 'bulk', 'on', 'bulk-a', '--env', 'production', '--project', 'default']);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/protected environment/);

    const off = await cli(['flags', 'bulk', 'off', 'bulk-a', 'bulk-b', '--env', 'development', '--project', 'default']);
    expect(off.code, off.stderr).toBe(0);
    expect(off.stdout).toMatch(/^Turned off 2 of 2 flags in development\. Ruleset version \d+\./);

    const archived = await cli(['flags', 'bulk', 'archive', 'bulk-a', 'bulk-b', '--project', 'default']);
    expect(archived.code, archived.stderr).toBe(0);
    const list = await cli(['flags', 'list', '--archived', '--project', 'default', '--json']);
    expect(JSON.parse(list.stdout).map((f: { key: string }) => f.key)).toEqual(expect.arrayContaining(['bulk-a', 'bulk-b']));
    const restored = await cli(['flags', 'bulk', 'restore', 'bulk-a', 'bulk-b', '--project', 'default', '--json']);
    expect(restored.code, restored.stderr).toBe(0);
    expect(JSON.parse(restored.stdout).updated).toBe(2);
  });

  it('schedules a change, lists it and cancels it', async () => {
    const refused = await cli(['flags', 'schedule', 'bulk-a', '--env', 'production', '--at', 'in 2h', '--on', '--project', 'default']);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/protected environment/);

    const created = await cli(['flags', 'schedule', 'bulk-a', '--env', 'production', '--at', 'in 2 days', '--rollout', '25', '--yes', '--project', 'default', '--json']);
    expect(created.code, created.stderr).toBe(0);
    const schedule = JSON.parse(created.stdout);
    expect(schedule).toMatchObject({ envKey: 'production', status: 'pending', summary: 'Set rollout to 25%', change: { kind: 'rollout', percentage: 25 } });
    expect(Math.abs(schedule.runAt - (Date.now() + 2 * 86_400_000))).toBeLessThan(2 * 3_600_000); // a DST change can shift it by an hour

    const off = await cli(['flags', 'schedule', 'bulk-a', '--env', 'production', '--at', 'in 3h', '--off', '--project', 'default']);
    expect(off.code, off.stderr).toBe(0);
    expect(off.stdout).toMatch(/^Scheduled "Turn off" for bulk-a in production: .* UTC/);

    const listed = await cli(['flags', 'schedules', 'bulk-a', '--project', 'default', '--json']);
    expect(listed.code, listed.stderr).toBe(0);
    expect(JSON.parse(listed.stdout).map((s: { summary: string }) => s.summary)).toEqual(['Turn off', 'Set rollout to 25%']);

    const cancelled = await cli(['flags', 'unschedule', 'bulk-a', schedule.id, '--project', 'default']);
    expect(cancelled.code, cancelled.stderr).toBe(0);
    expect(cancelled.stdout).toMatch(/^Cancelled "Set rollout to 25%" for bulk-a in production/);
    const again = await cli(['flags', 'unschedule', 'bulk-a', schedule.id, '--project', 'default']);
    expect(again.code).toBe(1);
    expect(again.stderr).toMatch(/already cancelled/);
  });

  it('finds a flag in code and plans its removal from the production state', async () => {
    await mkdir(join(project, 'src'), { recursive: true });
    await writeFile(join(project, 'src', 'checkout.ts'), "export const useNew = (ctx) => toggle.bool('cli-e2e', false, ctx);\n");
    const t = await cli(['types', '--out', 'src/toggle-flags.d.ts', '--project', 'default']);
    expect(t.code, t.stderr).toBe(0);

    const refs = await cli(['flags', 'refs', 'cli-e2e', '--json'], { token: null });
    expect(refs.code, refs.stderr).toBe(0);
    const report = JSON.parse(refs.stdout);
    expect(report.references.map((r: { file: string; usage: string }) => `${r.file} ${r.usage}`)).toEqual([
      'src/checkout.ts bool',
      'src/toggle-flags.d.ts type definition',
    ]);

    // Production was copied from development: on, with a 0% rollout and one targeted user.
    const mixed = await cli(['flags', 'refs', 'cli-e2e', '--removal-plan', '--env', 'production', '--project', 'default']);
    expect(mixed.code, mixed.stderr).toBe(0);
    expect(mixed.stdout).toContain("It doesn't serve one value to everyone in production yet");

    const off = await cli(['flags', 'off', 'cli-e2e', '--env', 'production', '--project', 'default']);
    expect(off.code, off.stderr).toBe(0);
    const plan = await cli(['flags', 'refs', 'cli-e2e', '--removal-plan', '--env', 'production', '--project', 'default', '--json']);
    expect(plan.code, plan.stderr).toBe(0);
    expect(JSON.parse(plan.stdout).removalPlan).toMatchObject({
      keep: { variation: 'off', value: false },
      callSites: [
        { file: 'src/checkout.ts', usage: 'bool', action: 'keep the false branch, delete the other' },
        { file: 'src/toggle-flags.d.ts', usage: 'type definition' },
      ],
    });
    expect(JSON.parse(plan.stdout).removalPlan.steps.at(-1)).toMatch(/^Only after that deploy: toggle flags archive cli-e2e\./);

    const none = await cli(['flags', 'refs', 'no-such-flag'], { token: null });
    expect(none.code).toBe(1);
    expect(none.stderr).toMatch(/^toggle: No references to "no-such-flag"/);
  });

  it('plans a gradual rollout, then pauses, resumes and cancels it', async () => {
    const refused = await cli(['flags', 'ramp', 'bulk-b', '--env', 'production', '--preset', 'week', '--project', 'default']);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/protected environment/);

    const created = await cli(['flags', 'ramp', 'bulk-b', '--env', 'development', '--steps', '10%:now,50%:in 1h,100%:in 2 days', '--project', 'default', '--json']);
    expect(created.code, created.stderr).toBe(0);
    const plan = JSON.parse(created.stdout);
    expect(plan).toMatchObject({ environment: { key: 'development' }, variation: 'on', status: 'running' });
    expect(plan.steps.map((s: { percentage: number }) => s.percentage)).toEqual([10, 50, 100]);
    expect(plan.steps[0].status).toBe('applied');

    const list = await cli(['flags', 'ramps', 'bulk-b', '--project', 'default']);
    expect(list.code, list.stderr).toBe(0);
    expect(list.stdout).toContain(plan.id);
    expect(list.stdout).toMatch(/\[#--\] 10% → 50% (today|tomorrow) \d\d:\d\d/);

    const paused = await cli(['flags', 'ramp', 'pause', 'bulk-b', plan.id, '--project', 'default']);
    expect(paused.code, paused.stderr).toBe(0);
    expect(paused.stdout).toBe(`Paused the rollout of bulk-b in development at 10%. Resume with: toggle flags ramp resume bulk-b ${plan.id}`);
    const resumed = await cli(['flags', 'ramp', 'resume', 'bulk-b', plan.id, '--project', 'default']);
    expect(resumed.code, resumed.stderr).toBe(0);
    const cancelled = await cli(['flags', 'ramp', 'cancel', 'bulk-b', plan.id, '--project', 'default', '--json']);
    expect(cancelled.code, cancelled.stderr).toBe(0);
    expect(JSON.parse(cancelled.stdout).status).toBe('cancelled');

    const tooClose = await cli(['flags', 'ramp', 'bulk-b', '--env', 'development', '--steps', '10%:now,50%:in 5m', '--project', 'default']);
    expect(tooClose.code).toBe(2);
    expect(tooClose.stderr).toMatch(/leave at least 15 minutes/);
  });

  it('rejects the removed --env-file option and points to --file', async () => {
    const r = await cli(['verify', '--env-file', '.env.local'], { token: null });
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/^toggle: Unknown option '--env-file'\. Use --file <path> instead\./);
  });

  it('reports a revoked or wrong token clearly', async () => {
    const r = await cli(['flags', 'list', '--project', 'default'], { token: 'tgl_pat_not_a_real_token' });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/^toggle: .*run "toggle login" or set TOGGLE_TOKEN\.$/);
  });
});

describe('toggle MCP server against the real API', () => {
  it('creates a flag, writes an SDK key to .env.local and verifies it without returning the secret', async () => {
    const api = new ApiClient({ baseUrl: 'http://localhost', token: serviceToken, fetch: handlerFetch });
    const server = createToggleMcpServer({ toggle: new Toggle({ api }), cwd: project, env: {}, gitCheck: () => 'ignored' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    const client = new Client({ name: 'e2e', version: '1.0.0' });
    await client.connect(a);
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
      return { text: res.content[0]!.text, data: JSON.parse(res.content[0]!.text), isError: Boolean(res.isError) };
    };

    const created = await call('create_flag', { key: 'mcp-e2e', type: 'string' });
    expect(created.isError, created.text).toBe(false);
    expect(created.data).toMatchObject({ key: 'mcp-e2e', type: 'string' });

    const listed = await call('list_flags', { environment: 'development' });
    expect(listed.data.map((f: { key: string }) => f.key)).toContain('mcp-e2e');

    const key = await call('create_sdk_key', { environment: 'development', kind: 'client', envFile: '.env.mcp' });
    expect(key.isError, key.text).toBe(false);
    const file = await readFile(join(project, '.env.mcp'), 'utf8');
    const secret = /^NEXT_PUBLIC_TOGGLE_CLIENT_KEY=(tgl_cli_\S+)$/m.exec(file)?.[1];
    expect(secret).toBeTruthy();
    expect(key.text).not.toContain(secret!);

    const verified = await call('verify_sdk_key', { envFile: '.env.mcp' });
    expect(verified.isError, verified.text).toBe(false);
    expect(verified.data).toMatchObject({ ok: true, environment: 'development', keyKind: 'client' });
    expect(verified.text).not.toContain(secret!);
  });
});
