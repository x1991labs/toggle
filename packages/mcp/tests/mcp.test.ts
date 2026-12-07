import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ApiClient, Toggle, type GitIgnoreStatus } from '@x1991/toggle-cli';
import { describe, expect, it } from 'vitest';
import { createToggleMcpServer } from '../src/server.ts';
import { config, detail, flag, mockFetch, ORG, PROJ, putRoute, tempDir, type RecordedCall, type Route } from '../../cli/tests/helpers.ts';

const SECRET = 'tgl_srv_fedcba9876543210fedcba9876543210';

async function connect(routes: Route[], options: { cwd?: string; token?: string | undefined; gitStatus?: GitIgnoreStatus; env?: NodeJS.ProcessEnv } = {}) {
  const { fetch, calls } = mockFetch(routes);
  const api = new ApiClient({
    baseUrl: 'http://localhost:3418',
    token: 'token' in options ? options.token : 'tgl_svc_test',
    fetch,
    sleep: async () => {},
  });
  const cwd = options.cwd ?? (await tempDir());
  const server = createToggleMcpServer({
    toggle: new Toggle({ api, org: 'acme', project: 'default' }),
    cwd,
    env: options.env ?? {},
    gitCheck: () => options.gitStatus ?? 'ignored',
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(clientTransport);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as { content: Array<{ type: string; text: string }>; isError?: boolean };
    const text = res.content[0]!.text;
    let data: unknown = text;
    try {
      data = JSON.parse(text);
    } catch {
      // Input validation errors from the SDK are plain text.
    }
    return { data: data as any, text, isError: Boolean(res.isError) };
  };
  return { client, call, calls, cwd };
}

const flagRoute: Route = ['GET', `${PROJ}/flags/new-checkout`, { body: detail() }];

describe('toggle MCP server', () => {
  it('lists every tool with annotations and warns about destructive ones', async () => {
    const { client } = await connect([]);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        'add_targets',
        'archive_flag',
        'bulk_update_flags',
        'cancel_rollout_plan',
        'cancel_scheduled_change',
        'copy_flag_config',
        'create_flag',
        'create_sdk_key',
        'evaluate',
        'find_flag_references',
        'find_stale_flags',
        'flag_history',
        'get_flag',
        'list_environments',
        'list_flags',
        'list_projects',
        'list_rollout_plans',
        'list_scheduled_changes',
        'pause_rollout_plan',
        'plan_gradual_rollout',
        'remove_targets',
        'restore_flag',
        'resume_rollout_plan',
        'schedule_flag_change',
        'set_flag_enabled',
        'set_rollout',
        'verify_sdk_key',
      ].sort(),
    );
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(byName.archive_flag!.annotations?.destructiveHint).toBe(true);
    expect(byName.archive_flag!.description).toMatch(/SDKs stop receiving it/);
    expect(byName.set_flag_enabled!.description).toMatch(/protected environment \(production\).*confirm: true/);
    expect(byName.list_flags!.annotations?.readOnlyHint).toBe(true);
    expect(byName.verify_sdk_key!.description).toMatch(/Never returns the key/);
    expect(byName.find_flag_references!.annotations?.readOnlyHint).toBe(true);
    expect(byName.list_scheduled_changes!.annotations?.readOnlyHint).toBe(true);
    expect(byName.list_rollout_plans!.annotations?.readOnlyHint).toBe(true);
    for (const name of ['bulk_update_flags', 'schedule_flag_change', 'plan_gradual_rollout', 'resume_rollout_plan', 'cancel_rollout_plan']) {
      expect(byName[name]!.annotations?.destructiveHint, name).toBe(true);
    }
    expect(byName.bulk_update_flags!.description).toMatch(/protected environment \(production\).*confirm: true/);
    expect(byName.plan_gradual_rollout!.description).toMatch(/week = 1% now, 10% after 1 day, 50% after 3 days, 100% after 7 days/);
  });

  it('lists projects, environments and flags as concise JSON', async () => {
    const { call } = await connect([
      ['GET', `${ORG}/projects`, { body: { projects: [{ id: 'p', slug: 'default', name: 'Default', description: '', flag_count: 1, env_count: 2 }] } }],
      ['GET', `${PROJ}/environments`, { body: { environments: [{ id: 'e', key: 'production', name: 'Production', is_protected: true }] } }],
      ['GET', `${PROJ}/flags`, { body: { flags: [{ ...flag(), config: config({ enabled: true }) }] } }],
    ]);
    expect((await call('list_projects')).data).toEqual([{ slug: 'default', name: 'Default', flags: 1, environments: 2 }]);
    expect((await call('list_environments')).data).toEqual([{ key: 'production', name: 'Production', protected: true }]);
    const flags = (await call('list_flags', { environment: 'production' })).data;
    expect(flags[0]).toMatchObject({ key: 'new-checkout', type: 'boolean', environments: { production: { enabled: true, serving: 'on' } } });
  });

  it('gets and creates flags', async () => {
    const { call, calls } = await connect([flagRoute, ['POST', `${PROJ}/flags`, { status: 201, body: detail() }]]);
    const got = (await call('get_flag', { key: 'new-checkout' })).data;
    expect(got.environments.production).toMatchObject({ enabled: false, protected: true });
    const created = await call('create_flag', { key: 'new-checkout', name: 'New checkout', clientSide: true });
    expect(created.isError).toBe(false);
    expect(calls.at(-1)!.body).toEqual({ key: 'new-checkout', name: 'New checkout', valueType: 'boolean', clientSideAvailable: true });
  });

  it('needs confirm: true to enable in a protected environment', async () => {
    const { call, calls } = await connect([flagRoute, putRoute('production'), putRoute('development')]);
    const refused = await call('set_flag_enabled', { key: 'new-checkout', environment: 'production', enabled: true });
    expect(refused.isError).toBe(true);
    expect(refused.data.error.code).toBe('confirmation_required');
    expect(calls.some((c: RecordedCall) => c.method === 'PUT')).toBe(false);
    const ok = await call('set_flag_enabled', { key: 'new-checkout', environment: 'production', enabled: true, confirm: true });
    expect(ok.data).toMatchObject({ flag: 'new-checkout', environment: 'production', enabled: true, rulesetVersion: 7 });
    const dev = await call('set_flag_enabled', { key: 'new-checkout', environment: 'development', enabled: true });
    expect(dev.isError).toBe(false);
  });

  it('sets rollouts and targets', async () => {
    const { call, calls } = await connect([flagRoute, putRoute('development')]);
    const r = await call('set_rollout', { key: 'new-checkout', environment: 'development', percent: 10 });
    expect(r.data.serving).toBe('on 10%, off 90%');
    expect((calls.at(-1)!.body as any).defaultServe.weights).toEqual([{ variation: 'on', weight: 10_000 }, { variation: 'off', weight: 90_000 }]);
    const added = await call('add_targets', { key: 'new-checkout', environment: 'development', variation: 'on', contextKeys: ['u1'] });
    expect(added.data.targets).toEqual({ on: ['u1'] });
    await call('remove_targets', { key: 'new-checkout', environment: 'development', contextKeys: ['u1'] });
    expect(calls.at(-1)!.body).toEqual({ targets: {} });
    const invalid = await call('set_rollout', { key: 'new-checkout', environment: 'development', percent: 101 });
    expect(invalid.isError).toBe(true);
  });

  it('archives, restores, and reads history', async () => {
    const { call, calls } = await connect([
      flagRoute,
      ['DELETE', `${PROJ}/flags/new-checkout`, { body: { ok: true } }],
      ['POST', `${PROJ}/flags/new-checkout/restore`, { body: detail() }],
      ['GET', `${ORG}/audit`, { body: { events: [{ actor_email: 'a@example.com', action: 'flag.archived', summary: 'Archived', created_at: 0 }] } }],
    ]);
    expect((await call('archive_flag', { key: 'new-checkout' })).data).toEqual({ flag: 'new-checkout', archived: true });
    expect((await call('restore_flag', { key: 'new-checkout' })).data.key).toBe('new-checkout');
    const history = (await call('flag_history', { key: 'new-checkout', limit: 3 })).data;
    expect(history).toEqual([{ at: '1970-01-01T00:00:00.000Z', actor: 'a@example.com', action: 'flag.archived', summary: 'Archived' }]);
    expect(calls.at(-1)!.query.get('limit')).toBe('3');
  });

  it('evaluates a flag', async () => {
    const { call, calls } = await connect([
      ['POST', `${PROJ}/environments/development/evaluate`, { body: { rulesetVersion: 2, result: { key: 'new-checkout', value: false, variation: 'off', reason: 'OFF' } } }],
    ]);
    const r = await call('evaluate', { key: 'new-checkout', environment: 'development', contextKey: 'u1', attributes: { plan: 'pro' } });
    expect(r.data).toEqual({ environment: 'development', rulesetVersion: 2, key: 'new-checkout', value: false, variation: 'off', reason: 'OFF' });
    expect(calls[0]!.body).toEqual({ flagKey: 'new-checkout', context: { key: 'u1', attributes: { plan: 'pro' } } });
  });

  it('returns an error for a flag that does not exist', async () => {
    const { call } = await connect([
      [
        'POST',
        `${PROJ}/environments/development/evaluate`,
        { body: { rulesetVersion: 2, result: { key: 'nope', value: false, variation: null, reason: 'FLAG_NOT_FOUND', errorCode: 'FLAG_NOT_FOUND' } } },
      ],
    ]);
    const r = await call('evaluate', { key: 'nope', environment: 'development', contextKey: 'u1' });
    expect(r.isError).toBe(true);
    expect(r.data).toEqual({
      error: { code: 'flag_not_found', message: 'No flag "nope" in project default. Run "toggle flags list" to see flags.' },
    });
  });

  it('names client keys for Vite projects and lets variable override it', async () => {
    const clientKey = 'tgl_cli_fedcba9876543210fedcba9876543210';
    const keyRoute: Route = [
      'POST',
      `${PROJ}/environments/development/keys`,
      { body: { key: { id: 'key_2', kind: 'client', label: 'x', key_prefix: clientKey.slice(0, 14) }, secret: clientKey } },
    ];
    const cwd = await tempDir();
    await writeFile(join(cwd, 'package.json'), JSON.stringify({ dependencies: { vite: '^7.0.0', react: '^19.0.0' } }));
    const { call } = await connect([keyRoute], { cwd });
    const r = await call('create_sdk_key', { environment: 'development', kind: 'client' });
    expect(r.isError, r.text).toBe(false);
    expect(r.data).toMatchObject({ wrote: { file: '.env.local', variable: 'VITE_TOGGLE_CLIENT_KEY', action: 'added' } });
    expect(r.text).not.toContain(clientKey);
    const named = await call('create_sdk_key', { environment: 'development', kind: 'client', variable: 'PUBLIC_TOGGLE_KEY' });
    expect(named.data).toMatchObject({ wrote: { variable: 'PUBLIC_TOGGLE_KEY' } });
    expect(await readFile(join(cwd, '.env.local'), 'utf8')).toBe(`VITE_TOGGLE_CLIENT_KEY=${clientKey}\nPUBLIC_TOGGLE_KEY=${clientKey}\n`);

    const plain = await connect([keyRoute]);
    const next = await plain.call('create_sdk_key', { environment: 'development', kind: 'client' });
    expect(next.data).toMatchObject({ wrote: { variable: 'NEXT_PUBLIC_TOGGLE_CLIENT_KEY' } });
  });

  it('verifies a Vite client key and explains when no key is found', async () => {
    const verifyRoute: Route = [
      'GET',
      '/api/v1/sdk/verify',
      { body: { ok: true, projectKey: 'default', environmentKey: 'development', keyKind: 'client', rulesetVersion: 5, flagCount: 0, flags: [] } },
    ];
    const cwd = await tempDir();
    await writeFile(join(cwd, '.env.local'), 'VITE_TOGGLE_CLIENT_KEY=tgl_cli_vite\n');
    const { call, calls } = await connect([verifyRoute], { cwd });
    const r = await call('verify_sdk_key', {});
    expect(r.data).toMatchObject({ ok: true, source: '.env.local', variable: 'VITE_TOGGLE_CLIENT_KEY', keyKind: 'client' });
    expect(calls[0]!.headers.authorization).toBe('Bearer tgl_cli_vite');

    const empty = await connect([verifyRoute]);
    const missing = await empty.call('verify_sdk_key', {});
    expect(missing.isError).toBe(true);
    expect(missing.data.error.message).toMatch(
      /^No SDK key found in the environment, \.env\.local or \.env\. Looked for TOGGLE_SDK_KEY, NEXT_PUBLIC_TOGGLE_CLIENT_KEY or VITE_TOGGLE_CLIENT_KEY\..* See https:\/\/toggle\.x1991labs\.com\/docs\/cli$/,
    );
  });

  it('creates an SDK key into an env file without returning the secret', async () => {
    const keyRoute: Route = [
      'POST',
      `${PROJ}/environments/development/keys`,
      { body: { key: { id: 'key_1', kind: 'server', label: 'x', key_prefix: SECRET.slice(0, 14) }, secret: SECRET } },
    ];
    const { call, cwd } = await connect([keyRoute], { gitStatus: 'not-ignored' });
    const r = await call('create_sdk_key', { environment: 'development' });
    expect(r.isError).toBe(false);
    expect(r.text).not.toContain(SECRET);
    expect(r.text).not.toContain(SECRET.slice(0, 14));
    expect(r.data).toMatchObject({ wrote: { file: '.env.local', variable: 'TOGGLE_SDK_KEY', action: 'added' }, gitignored: 'not-ignored' });
    expect(r.data.warning).toMatch(/not ignored by git/);
    expect(await readFile(join(cwd, '.env.local'), 'utf8')).toBe(`TOGGLE_SDK_KEY=${SECRET}\n`);
    const refused = await call('create_sdk_key', { environment: 'development', envFile: 'src/index.ts' });
    expect(refused.isError).toBe(true);
    expect(refused.data.error.message).toMatch(/must start with \.env/);
  });

  it('verifies an SDK key from an env file without returning it', async () => {
    const cwd = await tempDir();
    await writeFile(join(cwd, '.env.local'), `TOGGLE_SDK_KEY=${SECRET}\n`);
    const { call, calls } = await connect(
      [['GET', '/api/v1/sdk/verify', { body: { ok: true, projectKey: 'default', environmentKey: 'development', keyKind: 'server', rulesetVersion: 5, flagCount: 0, flags: [] } }]],
      { cwd },
    );
    const r = await call('verify_sdk_key', { envFile: '.env.local' });
    expect(r.data).toEqual({
      ok: true,
      source: '.env.local',
      variable: 'TOGGLE_SDK_KEY',
      project: 'default',
      environment: 'development',
      keyKind: 'server',
      rulesetVersion: 5,
      flagCount: 0,
      flags: [],
    });
    expect(r.text).not.toContain(SECRET);
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${SECRET}`);
  });

  it('finds stale flags with the server report', async () => {
    const { call, calls } = await connect([
      [
        'GET',
        `${PROJ}/flags/stale`,
        { body: { days: 90, telemetry: false, flags: [{ key: 'new-checkout', name: 'N', temporary: true, serving: null, unchangedDays: 100, lastChangedAt: Date.UTC(2020, 0, 1), reasons: ['Temporary flag, unchanged for 100 days'], evaluations: null }] } },
      ],
    ]);
    const r = await call('find_stale_flags', { days: 90 });
    expect(calls[0]!.query.get('days')).toBe('90');
    expect(r.data).toMatchObject({ source: 'server', flags: [{ key: 'new-checkout', lastChangedAt: '2020-01-01T00:00:00.000Z', reasons: ['Temporary flag, unchanged for 100 days'] }] });
  });

  it('copies targeting, previewing first and confirming production', async () => {
    const changes = [{ field: 'enabled', label: 'State', before: ['Off'], after: ['On'] }];
    const { call, calls } = await connect([
      ['GET', `${PROJ}/flags/new-checkout/copy`, { body: { changes } }],
      ['POST', `${PROJ}/flags/new-checkout/copy`, { body: { changes, copied: true, rulesetVersion: 3 } }],
    ]);
    expect((await call('copy_flag_config', { key: 'new-checkout', from: 'development', to: 'production', dryRun: true })).data).toMatchObject({ dryRun: true, changes });
    const refused = await call('copy_flag_config', { key: 'new-checkout', from: 'development', to: 'production' });
    expect(refused.data.error.code).toBe('confirmation_required');
    const done = await call('copy_flag_config', { key: 'new-checkout', from: 'development', to: 'production', confirm: true });
    expect(done.data).toMatchObject({ copied: true, rulesetVersion: 3 });
    expect(calls.at(-1)!.body).toEqual({ from: 'development', to: 'production', confirm: 'production' });
  });

  it('turns API and auth failures into readable tool errors', async () => {
    const forbidden = await connect([['DELETE', `${PROJ}/flags/new-checkout`, { status: 403, body: { error: { code: 'forbidden', message: 'Admin role required' } } }]]);
    const r = await forbidden.call('archive_flag', { key: 'new-checkout' });
    expect(r.isError).toBe(true);
    expect(r.data).toEqual({ error: { code: 'forbidden', message: 'Not allowed: Admin role required.' } });
    const anonymous = await connect([], { token: undefined });
    const n = await anonymous.call('list_projects');
    expect(n.data.error.code).toBe('not_signed_in');
  });

  it('finds flag references in the project, and only inside it', async () => {
    const cwd = await tempDir();
    await mkdir(join(cwd, 'src'));
    await writeFile(join(cwd, 'src/app.tsx'), "const on = useFlag('new-checkout', false);\n");
    await writeFile(join(cwd, 'README.md'), 'Remove new-checkout after launch.\n');
    const { call, calls } = await connect([], { cwd });
    const r = await call('find_flag_references', { key: 'new-checkout' });
    expect(r.isError, r.text).toBe(false);
    expect(r.data).toMatchObject({
      key: 'new-checkout',
      dir: '.',
      references: [{ file: 'src/app.tsx', line: 1, column: 20, kind: 'sdk_call', usage: 'useFlag' }],
      mentions: [{ file: 'README.md', line: 1, column: 8 }],
    });
    const sub = await call('find_flag_references', { key: 'new-checkout', dir: 'src' });
    expect(sub.data).toMatchObject({ dir: 'src', references: [{ file: 'app.tsx' }], mentions: [] });
    for (const dir of ['..', '/etc', 'src/../..']) {
      const outside = await call('find_flag_references', { key: 'new-checkout', dir });
      expect(outside.isError, dir).toBe(true);
      expect(outside.data.error.message).toMatch(/^dir must be inside the project directory/);
    }
    const bad = await call('find_flag_references', { key: 'Bad Key' });
    expect(bad.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('changes flags in bulk, confirming production', async () => {
    const envs: Route = [
      'GET',
      `${PROJ}/environments`,
      { body: { environments: [{ id: 'e', key: 'production', name: 'Production', is_protected: true }] } },
    ];
    const bulk: Route = [
      'POST',
      `${PROJ}/flags/bulk`,
      (c) => ({ body: { action: (c.body as any).action, environment: (c.body as any).env ?? null, results: [{ key: 'a', status: 'updated' }], updated: 1, rulesetVersions: {} } }),
    ];
    const { call, calls } = await connect([envs, bulk]);
    const refused = await call('bulk_update_flags', { action: 'enable', keys: ['a'], environment: 'production' });
    expect(refused.data.error.code).toBe('confirmation_required');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    const ok = await call('bulk_update_flags', { action: 'enable', keys: ['a'], environment: 'production', confirm: true });
    expect(ok.data).toMatchObject({ action: 'enable', environment: 'production', updated: 1 });
    expect(calls.at(-1)!.body).toEqual({ action: 'enable', env: 'production', keys: ['a'] });
    const off = await call('bulk_update_flags', { action: 'disable', keys: ['a'], environment: 'production' });
    expect(off.isError).toBe(false);
    const archived = await call('bulk_update_flags', { action: 'archive', keys: ['a'] });
    expect(calls.at(-1)!.body).toEqual({ action: 'archive', keys: ['a'] });
    expect(archived.isError).toBe(false);
    const noEnv = await call('bulk_update_flags', { action: 'enable', keys: ['a'] });
    expect(noEnv.data.error.message).toMatch(/needs an environment/);
  });

  it('schedules, lists and cancels changes', async () => {
    const schedule = { id: 'sch_1', envKey: 'development', envName: 'Development', kind: 'rollout', summary: 'Set rollout to 25%', runAt: Date.UTC(2030, 0, 1, 9), status: 'pending', createdByEmail: 'a@example.com', createdAt: 0, appliedAt: null, error: null, change: { kind: 'rollout', percentage: 25 } };
    const { call, calls } = await connect([
      flagRoute,
      ['POST', `${PROJ}/flags/new-checkout/schedules`, { status: 201, body: { schedule } }],
      ['GET', `${PROJ}/flags/new-checkout/schedules`, { body: { schedules: [schedule] } }],
      ['DELETE', `${PROJ}/flags/new-checkout/schedules/sch_1`, { body: { schedule: { ...schedule, status: 'cancelled' } } }],
    ]);
    const r = await call('schedule_flag_change', { key: 'new-checkout', environment: 'development', at: '2030-01-01T09:00:00Z', change: 'rollout', percentage: 25 });
    expect(r.isError, r.text).toBe(false);
    expect(calls.at(-1)!.body).toEqual({ environment: 'development', runAt: Date.UTC(2030, 0, 1, 9), change: { kind: 'rollout', percentage: 25 } });
    expect(r.data).toMatchObject({ id: 'sch_1', runAtIso: '2030-01-01T09:00:00.000Z' });
    const prod = await call('schedule_flag_change', { key: 'new-checkout', environment: 'production', at: 'in 2h', change: 'turn_on' });
    expect(prod.data.error.code).toBe('confirmation_required');
    const noPct = await call('schedule_flag_change', { key: 'new-checkout', environment: 'development', at: 'in 2h', change: 'rollout' });
    expect(noPct.data.error.message).toBe('A rollout change needs percentage (0 to 100).');
    const badTime = await call('schedule_flag_change', { key: 'new-checkout', environment: 'development', at: 'whenever', change: 'turn_off' });
    expect(badTime.data.error.message).toMatch(/Couldn't read the time "whenever"/);
    expect((await call('list_scheduled_changes', { key: 'new-checkout' })).data).toMatchObject([{ id: 'sch_1', runAtIso: '2030-01-01T09:00:00.000Z' }]);
    expect((await call('cancel_scheduled_change', { key: 'new-checkout', scheduleId: 'sch_1' })).data).toMatchObject({ status: 'cancelled' });
  });

  it('plans, lists, pauses, resumes and cancels gradual rollouts', async () => {
    const plan = (status = 'running') => ({
      id: 'rp_1',
      environment: { key: 'production', name: 'Production' },
      variation: 'on',
      status,
      pausedReason: null,
      steps: [{ percentage: 10, at: 1, status: 'applied', appliedAt: 1 }, { percentage: 100, at: Date.UTC(2030, 0, 1), status: 'pending', appliedAt: null }],
      createdBy: 'a@example.com',
      createdAt: 0,
      updatedAt: 0,
    });
    const base = `${PROJ}/flags/new-checkout/rollout-plans`;
    const { call, calls } = await connect([
      flagRoute,
      ['GET', base, { body: { plans: [plan()] } }],
      ['POST', base, { status: 201, body: plan() }],
      ['POST', `${base}/rp_1/pause`, { body: plan('paused') }],
      ['POST', `${base}/rp_1/resume`, { body: plan() }],
      ['DELETE', `${base}/rp_1`, { body: plan('cancelled') }],
      ['GET', `${PROJ}/environments`, { body: { environments: [{ id: 'e', key: 'production', name: 'Production', is_protected: true }] } }],
    ]);
    const refused = await call('plan_gradual_rollout', { key: 'new-checkout', environment: 'production', preset: 'week' });
    expect(refused.data.error.code).toBe('confirmation_required');
    const created = await call('plan_gradual_rollout', {
      key: 'new-checkout',
      environment: 'production',
      steps: [{ percentage: 10, at: 'now' }, { percentage: 100, at: '2030-01-01T00:00:00Z' }],
      confirm: true,
    });
    expect(created.isError, created.text).toBe(false);
    expect(calls.at(-1)!.body).toEqual({ environment: 'production', steps: [{ percentage: 10, at: 'now' }, { percentage: 100, at: Date.UTC(2030, 0, 1) }] });
    const badSteps = await call('plan_gradual_rollout', {
      key: 'new-checkout',
      environment: 'development',
      steps: [{ percentage: 50, at: 'now' }, { percentage: 10, at: 'in 1 day' }],
    });
    expect(badSteps.data.error.message).toMatch(/Step 2: percentages can't go down/);
    const both = await call('plan_gradual_rollout', { key: 'new-checkout', environment: 'development', preset: 'week', steps: [{ percentage: 10, at: 'now' }] });
    expect(both.data.error.message).toBe('Pass either steps or preset.');
    expect((await call('list_rollout_plans', { key: 'new-checkout' })).data).toMatchObject([{ id: 'rp_1', status: 'running' }]);
    expect((await call('pause_rollout_plan', { key: 'new-checkout', planId: 'rp_1' })).data).toMatchObject({ status: 'paused' });
    expect((await call('resume_rollout_plan', { key: 'new-checkout', planId: 'rp_1' })).data.error.code).toBe('confirmation_required');
    expect((await call('resume_rollout_plan', { key: 'new-checkout', planId: 'rp_1', confirm: true })).data).toMatchObject({ status: 'running' });
    expect((await call('cancel_rollout_plan', { key: 'new-checkout', planId: 'rp_1' })).data).toMatchObject({ status: 'cancelled' });
  });

  it("says when the server doesn't support gradual rollouts", async () => {
    const { call } = await connect([flagRoute]);
    for (const [name, args] of [
      ['list_rollout_plans', { key: 'new-checkout' }],
      ['plan_gradual_rollout', { key: 'new-checkout', environment: 'development', preset: '3days' }],
      ['pause_rollout_plan', { key: 'new-checkout', planId: 'rp_1' }],
    ] as const) {
      const r = await call(name, args);
      expect(r.isError, name).toBe(true);
      expect(r.data).toEqual({ error: { code: 'unsupported', message: "This Toggle server doesn't support gradual rollouts yet." } });
    }
  });
});
