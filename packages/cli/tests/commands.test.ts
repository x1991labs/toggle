import { spawnSync } from 'node:child_process';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseAttributes } from '../src/cli.ts';
import { cli, config, detail, flag, ORG, PROJ, projectsRoute, putRoute, tempDir, whoamiRoute, type Route } from './helpers.ts';

const SECRET = 'tgl_srv_0123456789abcdef0123456789abcdef';

describe('usage', () => {
  it('prints help and the version', async () => {
    expect((await cli(['--help'])).stdout).toContain('flags rollout');
    expect((await cli(['--version'])).stdout).toBe('0.2.1');
    expect((await cli(['flags', 'on', '--help'])).stdout).toContain('Usage: toggle flags on <key> --env <env>');
  });

  it('rejects unknown commands and options with exit code 2', async () => {
    const a = await cli(['nope']);
    expect(a.code).toBe(2);
    expect(a.stderr).toBe('toggle: Unknown command "nope". Run "toggle --help" to see commands.');
    const b = await cli(['flags', 'explode']);
    expect(b.code).toBe(2);
    expect(b.stderr).toMatch(/Unknown "flags" command/);
    const c = await cli(['flags', 'list', '--bogus']);
    expect(c.code).toBe(2);
    expect(c.stderr).toMatch(/Unknown option '--bogus'\.\nUsage: toggle flags list/);
    const d = await cli(['flags', 'get']);
    expect(d.code).toBe(2);
    expect(d.stderr).toMatch(/Missing an argument/);
  });

  it('prints errors as JSON on stderr with --json', async () => {
    const r = await cli(['flags', 'get', 'missing', '--json'], {
      routes: [['GET', `${PROJ}/flags/missing`, { status: 404, body: { error: { code: 'not_found', message: 'Flag not found' } } }]],
    });
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(JSON.parse(r.stderr)).toEqual({ error: { code: 'not_found', message: 'Flag not found.' } });
  });

  it('asks you to sign in when there is no token', async () => {
    const r = await cli(['flags', 'list'], { env: { TOGGLE_TOKEN: undefined } });
    expect(r.code).toBe(1);
    expect(r.stderr).toBe('toggle: Not signed in. Run "toggle login", or set TOGGLE_TOKEN to an API token.');
    expect(r.calls).toHaveLength(0);
  });
});

describe('login, logout, whoami', () => {
  const deviceRoutes: Route[] = [
    ['POST', '/api/cli/device', { body: { deviceCode: 'd1', userCode: 'WXYZ-1234', verificationUrl: 'http://localhost:3418/cli/device', expiresIn: 600, interval: 1 } }],
    ['POST', '/api/cli/token', { body: { token: 'tgl_pat_secret_value', org: { slug: 'acme', name: 'Acme' }, role: 'admin' } }],
  ];

  it('runs the device flow, opens the browser and saves the token 0600 without printing it', async () => {
    const cwd = await tempDir();
    const r = await cli(['login'], { cwd, routes: deviceRoutes, env: { TOGGLE_TOKEN: undefined, TOGGLE_ORG: undefined, TOGGLE_PROJECT: undefined } });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('Open http://localhost:3418/cli/device and confirm the code WXYZ-1234.');
    expect(r.opened).toEqual(['http://localhost:3418/cli/device']);
    expect(r.stdout).toBe(`Signed in to acme (Acme) as admin. Token saved to ${join(cwd, 'config.json')}.`);
    expect(r.stdout + r.stderr).not.toContain('tgl_pat_secret_value');
    const path = join(cwd, 'config.json');
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ baseUrl: 'http://localhost:3418', token: 'tgl_pat_secret_value', org: 'acme' });
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    // The token is named after this machine.
    expect(r.calls[0]!.body).toEqual({ clientName: hostname().replace(/\.local$/, '').slice(0, 80) });
  });

  it('does not open a browser with --no-browser or in CI', async () => {
    const env = { TOGGLE_TOKEN: undefined };
    expect((await cli(['login', '--no-browser'], { routes: deviceRoutes, env })).opened).toEqual([]);
    expect((await cli(['login'], { routes: deviceRoutes, env: { ...env, CI: 'true' } })).opened).toEqual([]);
  });

  it('keeps --json output free of the token', async () => {
    const r = await cli(['login', '--json'], { routes: deviceRoutes, env: { TOGGLE_TOKEN: undefined } });
    expect(JSON.parse(r.stdout)).toMatchObject({ org: { slug: 'acme' }, role: 'admin', saved: true });
    expect(r.stdout).not.toContain('tgl_pat_secret_value');
  });

  it('validates and saves a token passed with --token', async () => {
    const cwd = await tempDir();
    const r = await cli(['login', '--token', 'tgl_svc_ci'], { cwd, routes: [whoamiRoute], env: { TOGGLE_TOKEN: undefined } });
    expect(r.code).toBe(0);
    expect(r.calls[0]!.headers.authorization).toBe('Bearer tgl_svc_ci');
    expect(JSON.parse(await readFile(join(cwd, 'config.json'), 'utf8')).token).toBe('tgl_svc_ci');
  });

  it('reads the token from stdin with --with-token', async () => {
    const cwd = await tempDir();
    const r = await cli(['login', '--with-token'], { cwd, routes: [whoamiRoute], stdin: 'tgl_pat_piped\n', env: { TOGGLE_TOKEN: undefined } });
    expect(r.code).toBe(0);
    expect(JSON.parse(await readFile(join(cwd, 'config.json'), 'utf8')).token).toBe('tgl_pat_piped');
  });

  it('does not save a bad token', async () => {
    const cwd = await tempDir();
    const r = await cli(['login', '--token', 'tgl_pat_bad'], {
      cwd,
      routes: [['GET', '/api/v1/whoami', { status: 401, body: { error: { code: 'unauthorized', message: 'Invalid token' } } }]],
      env: { TOGGLE_TOKEN: undefined },
    });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/Invalid token/);
    await expect(stat(join(cwd, 'config.json'))).rejects.toThrow();
  });

  it('uses TOGGLE_TOKEN without saving anything', async () => {
    const cwd = await tempDir();
    const r = await cli(['login'], { cwd, routes: [whoamiRoute] });
    expect(r.stdout).toMatch(/TOGGLE_TOKEN is set/);
    await expect(stat(join(cwd, 'config.json'))).rejects.toThrow();
  });

  it('logs out by removing the saved token', async () => {
    const cwd = await tempDir();
    const path = join(cwd, 'config.json');
    await writeFile(path, JSON.stringify({ baseUrl: 'http://localhost:3418', token: 'tgl_pat_x', org: 'acme' }));
    const r = await cli(['logout'], { cwd, env: { TOGGLE_TOKEN: undefined } });
    expect(r.stdout).toMatch(/Signed out/);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ baseUrl: 'http://localhost:3418' });
  });

  it('uses the saved login for later commands', async () => {
    const cwd = await tempDir();
    await writeFile(join(cwd, 'config.json'), JSON.stringify({ baseUrl: 'http://localhost:3418', token: 'tgl_pat_saved', org: 'acme' }));
    const r = await cli(['whoami'], { cwd, routes: [whoamiRoute], env: { TOGGLE_TOKEN: undefined } });
    expect(r.calls[0]!.headers.authorization).toBe('Bearer tgl_pat_saved');
    expect(r.stdout).toContain('acme (Acme)');
    expect(r.stdout).toContain('personal "laptop"');
    const j = await cli(['whoami', '--json'], { cwd, routes: [whoamiRoute], env: { TOGGLE_TOKEN: undefined } });
    expect(JSON.parse(j.stdout)).toMatchObject({ org: { slug: 'acme' }, role: 'admin', baseUrl: 'http://localhost:3418' });
  });
});

describe('projects and environments', () => {
  it('lists projects and saves a default with use', async () => {
    const cwd = await tempDir();
    const list = await cli(['projects', 'list'], { cwd, routes: [projectsRoute] });
    expect(list.stdout).toMatch(/\*\s+default\s+Default\s+2\s+2/);
    const use = await cli(['use', 'default'], { cwd, routes: [projectsRoute] });
    expect(use.stdout).toBe('Default project is now default.');
    expect(JSON.parse(await readFile(join(cwd, 'config.json'), 'utf8')).project).toBe('default');
    const bad = await cli(['use', 'nope'], { cwd, routes: [projectsRoute] });
    expect(bad.code).toBe(1);
    expect(bad.stderr).toMatch(/No project "nope"/);
  });

  it('finds the org from the token and picks the only project', async () => {
    const r = await cli(['envs', 'list', '--json'], {
      env: { TOGGLE_ORG: undefined, TOGGLE_PROJECT: undefined },
      routes: [
        whoamiRoute,
        projectsRoute,
        ['GET', `${PROJ}/environments`, { body: { environments: [{ id: 'e1', key: 'development', name: 'Development', is_protected: false, ruleset_version: 3 }] } }],
      ],
    });
    expect(r.code).toBe(0);
    expect(r.calls.map((c) => c.path)).toEqual(['/api/v1/whoami', `${ORG}/projects`, `${PROJ}/environments`]);
    expect(JSON.parse(r.stdout)).toEqual([{ key: 'development', name: 'Development', protected: false, rulesetVersion: 3 }]);
  });

  it('asks for --project when there are several', async () => {
    const r = await cli(['flags', 'list'], {
      env: { TOGGLE_PROJECT: undefined },
      routes: [['GET', `${ORG}/projects`, { body: { projects: [{ slug: 'web' }, { slug: 'api' }] } }]],
    });
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/2 projects \(web, api\)\. Pass --project <slug>/);
  });
});

describe('flags', () => {
  it('lists flags with their state in one environment', async () => {
    const r = await cli(['flags', 'list', '--env', 'production'], {
      routes: [['GET', `${PROJ}/flags`, { body: { flags: [{ ...flag(), config: config({ enabled: true }) }] } }]],
    });
    expect(r.calls[0]!.query.get('env')).toBe('production');
    expect(r.stdout).toMatch(/KEY\s+TYPE\s+STATE\s+SERVING\s+NAME\nnew-checkout\s+boolean\s+on\s+on\s+New checkout/);
    const j = await cli(['flags', 'list', '--env', 'production', '--json'], {
      routes: [['GET', `${PROJ}/flags`, { body: { flags: [{ ...flag(), config: config({ enabled: true }) }] } }]],
    });
    expect(JSON.parse(j.stdout)[0]).toMatchObject({ key: 'new-checkout', type: 'boolean', environments: { production: { enabled: true, serving: 'on' } } });
  });

  it('lists archived flags', async () => {
    const r = await cli(['flags', 'list', '--archived'], {
      routes: [['GET', `${PROJ}/flags`, { body: { flags: [{ ...flag(), archived_at: Date.UTC(2026, 10, 2) }] } }]],
    });
    expect(r.calls[0]!.query.get('archived')).toBe('true');
    expect(r.stdout).toMatch(/new-checkout\s+boolean\s+2026-11-02/);
  });

  it('shows a flag across environments', async () => {
    const r = await cli(['flags', 'get', 'new-checkout'], { routes: [['GET', `${PROJ}/flags/new-checkout`, { body: detail() }]] });
    expect(r.stdout).toContain('new-checkout  (boolean, temporary, server only)');
    expect(r.stdout).toContain('Variations: on = true, off = false');
    expect(r.stdout).toMatch(/production \(protected\)\s+off\s+on\s+off/);
  });

  it('creates a flag', async () => {
    const r = await cli(['flags', 'create', 'new-checkout', '--name', 'New checkout', '--type', 'boolean', '--client', '--permanent'], {
      routes: [['POST', `${PROJ}/flags`, { status: 201, body: detail() }]],
    });
    expect(r.code).toBe(0);
    expect(r.calls[0]!.body).toEqual({ key: 'new-checkout', name: 'New checkout', valueType: 'boolean', clientSideAvailable: true, temporary: false });
    expect(r.stdout).toMatch(/^Created boolean flag new-checkout\. It is off in every environment\./);
    const bad = await cli(['flags', 'create', 'x', '--type', 'date']);
    expect(bad.code).toBe(2);
    expect(bad.calls).toHaveLength(0);
  });

  it('turns a flag on and off', async () => {
    const routes: Route[] = [['GET', `${PROJ}/flags/new-checkout`, { body: detail() }], putRoute('development')];
    const on = await cli(['flags', 'on', 'new-checkout', '--env', 'development'], { routes });
    expect(on.code).toBe(0);
    expect(on.calls[1]).toMatchObject({ method: 'PUT', path: `${PROJ}/flags/new-checkout/environments/development`, body: { enabled: true } });
    expect(on.stdout).toBe('Turned on new-checkout in development. Serving on. Ruleset version 7.');
    const off = await cli(['flags', 'off', 'new-checkout', '--env', 'development'], { routes });
    expect(off.calls[1]!.body).toEqual({ enabled: false });
    expect(off.stdout).toBe('Turned off new-checkout in development. Everyone gets the "off" variation. Ruleset version 7.');
    const missing = await cli(['flags', 'on', 'new-checkout'], { routes });
    expect(missing.code).toBe(2);
    expect(missing.stderr).toMatch(/Missing --env <value>/);
  });

  it('needs --yes to turn a flag on in a protected environment', async () => {
    const routes: Route[] = [['GET', `${PROJ}/flags/new-checkout`, { body: detail() }], putRoute('production')];
    const refused = await cli(['flags', 'on', 'new-checkout', '--env', 'production'], { routes });
    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/"production" is a protected environment.*--yes/);
    expect(refused.calls.some((c) => c.method === 'PUT')).toBe(false);
    const ok = await cli(['flags', 'on', 'new-checkout', '--env', 'production', '--yes'], { routes });
    expect(ok.code).toBe(0);
    // Turning off is the safe direction and is allowed without --yes.
    const off = await cli(['flags', 'off', 'new-checkout', '--env', 'production'], { routes });
    expect(off.code).toBe(0);
  });

  it('names the known environments when one is wrong', async () => {
    const r = await cli(['flags', 'on', 'new-checkout', '--env', 'staging'], { routes: [['GET', `${PROJ}/flags/new-checkout`, { body: detail() }]] });
    expect(r.stderr).toBe('toggle: Environment "staging" not found for flag "new-checkout". Known environments: development, production.');
  });

  it('sets a percentage rollout on a two-variation flag', async () => {
    const routes: Route[] = [['GET', `${PROJ}/flags/new-checkout`, { body: detail() }], putRoute('development')];
    const r = await cli(['flags', 'rollout', 'new-checkout', '--env', 'development', '--percent', '25'], { routes });
    expect(r.code).toBe(0);
    expect(r.calls[1]!.body).toEqual({
      defaultServe: { kind: 'rollout', weights: [{ variation: 'on', weight: 25_000 }, { variation: 'off', weight: 75_000 }] },
    });
    expect(r.stdout).toContain('new-checkout in development now serves on 25%, off 75%.');
    expect(r.stdout).toContain('The flag is off in development');
    const bad = await cli(['flags', 'rollout', 'new-checkout', '--env', 'development', '--percent', '150'], { routes });
    expect(bad.code).toBe(2);
  });

  it('refuses a CLI rollout on flags with more than two variations', async () => {
    const three = { ...detail(), flag: flag({ variations: [{ key: 'a', value: 'a' }, { key: 'b', value: 'b' }, { key: 'c', value: 'c' }] }) };
    const r = await cli(['flags', 'rollout', 'new-checkout', '--env', 'development', '--percent', '10'], {
      routes: [['GET', `${PROJ}/flags/new-checkout`, { body: three }]],
    });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/has 3 variations/);
  });

  it('adds and removes individual targets', async () => {
    const withTargets = detail([config({ targets: { off: ['u1', 'u9'], on: ['u5'] } })]);
    const routes: Route[] = [['GET', `${PROJ}/flags/new-checkout`, { body: withTargets }], putRoute('development')];
    const add = await cli(['flags', 'target', 'new-checkout', '--env', 'development', '--variation', 'on', '--add', 'u1, u2'], { routes });
    expect(add.code).toBe(0);
    // u1 moves out of "off" because a key can only be targeted once.
    expect(add.calls[1]!.body).toEqual({ targets: { off: ['u9'], on: ['u5', 'u1', 'u2'] } });
    expect(add.stdout).toBe('Targeted 2 keys to "on" for new-checkout in development.');
    const remove = await cli(['flags', 'target', 'new-checkout', '--env', 'development', '--remove', 'u9,u5'], { routes });
    expect(remove.calls[1]!.body).toEqual({ targets: { off: ['u1'] } });
    const neither = await cli(['flags', 'target', 'new-checkout', '--env', 'development'], { routes });
    expect(neither.code).toBe(2);
    const noVariation = await cli(['flags', 'target', 'new-checkout', '--env', 'development', '--add', 'u1'], { routes });
    expect(noVariation.stderr).toMatch(/--variation/);
    const badVariation = await cli(['flags', 'target', 'new-checkout', '--env', 'development', '--variation', 'maybe', '--add', 'u1'], { routes });
    expect(badVariation.stderr).toMatch(/no variation "maybe"\. Variations: on, off/);
  });

  it('archives and restores', async () => {
    const a = await cli(['flags', 'archive', 'new-checkout'], { routes: [['DELETE', `${PROJ}/flags/new-checkout`, { body: { ok: true } }]] });
    expect(a.code).toBe(0);
    expect(a.stdout).toMatch(/^Archived new-checkout\..*toggle flags restore new-checkout$/);
    const r = await cli(['flags', 'restore', 'new-checkout', '--json'], {
      routes: [['POST', `${PROJ}/flags/new-checkout/restore`, { body: detail() }]],
    });
    expect(JSON.parse(r.stdout)).toMatchObject({ key: 'new-checkout', environments: { development: { enabled: false } } });
  });

  it('shows history from the audit log', async () => {
    const r = await cli(['flags', 'history', 'new-checkout', '--limit', '5'], {
      routes: [
        ['GET', `${PROJ}/flags/new-checkout`, { body: detail() }],
        [
          'GET',
          `${ORG}/audit`,
          { body: { events: [{ id: 'a1', actor_email: 'dev@example.com', action: 'flag_config.updated', resource_type: 'flag_config', resource_id: 'flg_1:env', environment_id: 'env', summary: 'Turned on in Development', created_at: Date.UTC(2026, 10, 3, 9, 30) }] } },
        ],
      ],
    });
    expect(r.calls[1]!.query.get('resourceId')).toBe('flg_1');
    expect(r.calls[1]!.query.get('limit')).toBe('5');
    expect(r.stdout).toMatch(/2026-11-03 09:30\s+dev@example\.com\s+Turned on in Development/);
  });

  it('uses the server cleanup report for stale flags', async () => {
    const r = await cli(['flags', 'stale', '--days', '45'], {
      routes: [
        [
          'GET',
          `${PROJ}/flags/stale`,
          {
            body: {
              days: 45,
              telemetry: false,
              flags: [
                {
                  key: 'new-checkout',
                  name: 'New checkout',
                  valueType: 'boolean',
                  temporary: true,
                  serving: { variation: 'on', value: true, name: 'Enabled' },
                  unchangedDays: 60,
                  lastChangedAt: Date.UTC(2026, 9, 7),
                  reasons: ['Serving on to everyone in all environments for 60 days'],
                  evaluations: null,
                },
              ],
            },
          },
        ],
      ],
    });
    expect(r.code, r.stderr).toBe(0);
    expect(r.calls[0]!.query.get('days')).toBe('45');
    expect(r.stdout).toMatch(/new-checkout\s+60 days\s+Serving on to everyone in all environments for 60 days/);
    const j = await cli(['flags', 'stale', '--json'], { routes: [['GET', `${PROJ}/flags/stale`, { body: { days: 30, telemetry: true, flags: [] } }]] });
    expect(JSON.parse(j.stdout)).toEqual({ days: 30, source: 'server', telemetry: true, flags: [] });
  });

  it('works out stale flags itself on servers without the cleanup report', async () => {
    const now = Date.UTC(2026, 11, 6);
    const old = Date.UTC(2026, 8, 1);
    const routes: Route[] = [
      // A route the server does not have answers with a plain 404 page, not a JSON error.
      ['GET', `${PROJ}/flags/stale`, { status: 404 }],
      ['GET', `${PROJ}/environments`, { body: { environments: [{ key: 'development' }, { key: 'production' }] } }],
      [
        'GET',
        `${PROJ}/flags`,
        (call) => ({
          body: {
            flags: [
              { ...flag({ updated_at: old }), config: config({ updated_at: old, enabled: call.query.get('env') === 'production' }) },
              { ...flag({ key: 'fresh', updated_at: old }), config: config({ updated_at: call.query.get('env') === 'production' ? now - 86_400_000 : old }) },
            ],
          },
        }),
      ],
    ];
    const r = await cli(['flags', 'stale', '--days', '30', '--json'], { routes, now: () => now });
    const report = JSON.parse(r.stdout);
    expect(report.source).toBe('client');
    expect(report.flags).toHaveLength(1);
    expect(report.flags[0]).toMatchObject({
      key: 'new-checkout',
      daysSinceChange: 96,
      reasons: ['Unchanged for 96 days'],
      environments: { development: { enabled: false }, production: { enabled: true, serving: 'on' } },
    });
    // A real 404 from the API (a JSON error) is reported, not papered over.
    const missing = await cli(['flags', 'stale'], {
      routes: [['GET', `${PROJ}/flags/stale`, { status: 404, body: { error: { code: 'not_found', message: 'Project not found' } } }]],
    });
    expect(missing.stderr).toBe('toggle: Project not found.');
  });

  it('copies targeting between environments', async () => {
    const changes = [{ field: 'enabled', label: 'State', before: ['Off'], after: ['On'] }];
    const routes: Route[] = [
      ['GET', `${PROJ}/flags/new-checkout/copy`, { body: { from: {}, to: { key: 'staging', isProtected: false }, changes, missingSegments: [], blockedReason: null, needsConfirmation: false } }],
      ['POST', `${PROJ}/flags/new-checkout/copy`, (call) => ({ body: { changes, copied: true, rulesetVersion: 9, echo: call.body } })],
    ];
    const dry = await cli(['flags', 'copy', 'new-checkout', '--from', 'development', '--to', 'staging', '--dry-run'], { routes });
    expect(dry.calls[0]!.query.get('from')).toBe('development');
    expect(dry.stdout).toBe('Copying new-checkout from development to staging would change:\n  State: Off -> On');
    const done = await cli(['flags', 'copy', 'new-checkout', '--from', 'development', '--to', 'staging'], { routes });
    expect(done.calls[0]!.body).toEqual({ from: 'development', to: 'staging' });
    expect(done.stdout).toMatch(/^Copied new-checkout from development to staging \(ruleset version 9\):/);
    const prod = await cli(['flags', 'copy', 'new-checkout', '--from', 'development', '--to', 'production'], { routes });
    expect(prod.code).toBe(1);
    expect(prod.calls).toHaveLength(0);
    const prodYes = await cli(['flags', 'copy', 'new-checkout', '--from', 'development', '--to', 'production', '--yes'], { routes });
    expect(prodYes.calls[0]!.body).toEqual({ from: 'development', to: 'production', confirm: 'production' });
    const serverSays = await cli(['flags', 'copy', 'new-checkout', '--from', 'development', '--to', 'live'], {
      routes: [['POST', `${PROJ}/flags/new-checkout/copy`, { status: 400, body: { error: { code: 'bad_request', message: 'Live is protected', reason: 'confirmation_required' } } }]],
    });
    expect(serverSays.stderr).toMatch(/"live" is a protected environment/);
  });
});

describe('keys', () => {
  const keyRoute = (kind = 'server'): Route => [
    'POST',
    `${PROJ}/environments/development/keys`,
    (call) => ({ body: { key: { id: 'key_1', kind: (call.body as { kind: string }).kind ?? kind, label: (call.body as { label: string }).label, key_prefix: SECRET.slice(0, 14) }, secret: SECRET } }),
  ];

  it('writes the key to an env file without printing it', async () => {
    const cwd = await tempDir();
    const r = await cli(['keys', 'create', '--env', 'development', '--kind', 'server', '--write', '.env.local'], { cwd, routes: [keyRoute()] });
    expect(r.code).toBe(0);
    expect(r.calls[0]!.body).toEqual({ kind: 'server', label: 'Created by the Toggle CLI' });
    expect(r.stdout).toBe('Created a server SDK key for development.\nWrote TOGGLE_SDK_KEY to .env.local.');
    expect(r.stdout + r.stderr).not.toContain(SECRET);
    expect(r.stdout + r.stderr).not.toContain(SECRET.slice(0, 14));
    expect(await readFile(join(cwd, '.env.local'), 'utf8')).toBe(`TOGGLE_SDK_KEY=${SECRET}\n`);
  });

  it('replaces an existing key and keeps the rest of the file', async () => {
    const cwd = await tempDir();
    await writeFile(join(cwd, '.env.local'), 'A=1\nTOGGLE_SDK_KEY=tgl_srv_old\nB=2\n');
    const r = await cli(['keys', 'create', '--env', 'development', '--write', '.env.local', '--json'], { cwd, routes: [keyRoute()] });
    expect(JSON.parse(r.stdout)).toEqual({
      key: { id: 'key_1', kind: 'server', label: 'Created by the Toggle CLI', environment: 'development' },
      wrote: { file: '.env.local', variable: 'TOGGLE_SDK_KEY', action: 'replaced' },
      gitignored: 'ignored',
    });
    expect(r.stdout).not.toContain(SECRET);
    expect(await readFile(join(cwd, '.env.local'), 'utf8')).toBe(`A=1\nTOGGLE_SDK_KEY=${SECRET}\nB=2\n`);
  });

  it('uses the client variable name and a custom one', async () => {
    const cwd = await tempDir();
    await cli(['keys', 'create', '--env', 'development', '--kind', 'client', '--write', '.env.local'], { cwd, routes: [keyRoute('client')] });
    await cli(['keys', 'create', '--env', 'development', '--write', '.env.local', '--name', 'MY_KEY'], { cwd, routes: [keyRoute()] });
    expect(await readFile(join(cwd, '.env.local'), 'utf8')).toBe(`NEXT_PUBLIC_TOGGLE_CLIENT_KEY=${SECRET}\nMY_KEY=${SECRET}\n`);
  });

  it('names client keys for Vite when the project depends on vite, unless --name says otherwise', async () => {
    const cwd = await tempDir();
    await writeFile(join(cwd, 'package.json'), JSON.stringify({ devDependencies: { vite: '^7.0.0' } }));
    const r = await cli(['keys', 'create', '--env', 'development', '--kind', 'client', '--write', '.env.local'], { cwd, routes: [keyRoute('client')] });
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toBe('Created a client SDK key for development.\nWrote VITE_TOGGLE_CLIENT_KEY to .env.local.');
    await cli(['keys', 'create', '--env', 'development', '--kind', 'client', '--write', '.env.local', '--name', 'PUBLIC_KEY'], { cwd, routes: [keyRoute('client')] });
    await cli(['keys', 'create', '--env', 'development', '--write', '.env.local'], { cwd, routes: [keyRoute()] });
    expect(await readFile(join(cwd, '.env.local'), 'utf8')).toBe(`VITE_TOGGLE_CLIENT_KEY=${SECRET}\nPUBLIC_KEY=${SECRET}\nTOGGLE_SDK_KEY=${SECRET}\n`);
    const shown = await cli(['keys', 'create', '--env', 'development', '--kind', 'client'], { cwd, routes: [keyRoute('client')] });
    expect(shown.stderr).toMatch(/store it as VITE_TOGGLE_CLIENT_KEY/);
  });

  it('keeps the Next.js client name when vite is missing or package.json is unreadable', async () => {
    const cwd = await tempDir();
    await writeFile(join(cwd, 'package.json'), JSON.stringify({ dependencies: { next: '16.0.0' }, devDependencies: { 'vite-plugin-x': '1.0.0' } }));
    await cli(['keys', 'create', '--env', 'development', '--kind', 'client', '--write', '.env.local'], { cwd, routes: [keyRoute('client')] });
    expect(await readFile(join(cwd, '.env.local'), 'utf8')).toBe(`NEXT_PUBLIC_TOGGLE_CLIENT_KEY=${SECRET}\n`);
    const broken = await tempDir();
    await writeFile(join(broken, 'package.json'), '{ not json');
    await cli(['keys', 'create', '--env', 'development', '--kind', 'client', '--write', '.env.local'], { cwd: broken, routes: [keyRoute('client')] });
    expect(await readFile(join(broken, '.env.local'), 'utf8')).toBe(`NEXT_PUBLIC_TOGGLE_CLIENT_KEY=${SECRET}\n`);
  });

  it('warns when the file is not gitignored', async () => {
    const r = await cli(['keys', 'create', '--env', 'development', '--write', '.env.local'], { routes: [keyRoute()], gitStatus: 'not-ignored' });
    expect(r.stderr).toBe('Warning: .env.local is not ignored by git. Add it to .gitignore so the key is never committed.');
  });

  it('prints the secret only when there is no file to write', async () => {
    const r = await cli(['keys', 'create', '--env', 'development'], { routes: [keyRoute()] });
    expect(r.stdout).toBe(SECRET);
    expect(r.stderr).toMatch(/shown once; store it as TOGGLE_SDK_KEY/);
  });

  it('validates its options before calling the API', async () => {
    expect((await cli(['keys', 'create', '--env', 'development', '--kind', 'admin'])).code).toBe(2);
    expect((await cli(['keys', 'create', '--env', 'development', '--write', '.env', '--name', 'bad-name'])).code).toBe(1);
    expect((await cli(['keys', 'create', '--kind', 'server'])).code).toBe(2);
  });
});

describe('verify', () => {
  const verifyRoute: Route = [
    'GET',
    '/api/v1/sdk/verify',
    {
      body: {
        ok: true,
        projectKey: 'default',
        environmentKey: 'development',
        keyKind: 'server',
        rulesetVersion: 12,
        flagCount: 1,
        flags: [{ key: 'new-checkout', valueType: 'boolean', enabled: true, clientSideAvailable: false, version: 3 }],
      },
    },
  ];

  it('reads the key from an env file and never prints it', async () => {
    const cwd = await tempDir();
    await writeFile(join(cwd, '.env.local'), `OTHER=1\nTOGGLE_SDK_KEY="${SECRET}"\n`);
    const r = await cli(['verify', '--file', '.env.local'], { cwd, routes: [verifyRoute], env: { TOGGLE_TOKEN: undefined } });
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.calls[0]!.headers.authorization).toBe(`Bearer ${SECRET}`);
    expect(r.stdout).toContain('The TOGGLE_SDK_KEY in .env.local works.');
    expect(r.stdout).toMatch(/Environment\s+development/);
    expect(r.stdout).toMatch(/new-checkout\s+boolean\s+on/);
    expect(r.stdout + r.stderr).not.toContain(SECRET);
    const j = await cli(['verify', '--file', '.env.local', '--json'], { cwd, routes: [verifyRoute] });
    expect(JSON.parse(j.stdout)).toMatchObject({ ok: true, source: '.env.local', variable: 'TOGGLE_SDK_KEY', environment: 'development', rulesetVersion: 12 });
    expect(j.stdout).not.toContain(SECRET);
  });

  it('shows --file in its usage', async () => {
    expect((await cli(['verify', '--help'])).stdout).toContain('Usage: toggle verify [--file <path>] [--var <NAME>]');
  });

  it('finds a Vite client key in the environment or an env file', async () => {
    const fromEnv = await cli(['verify'], { routes: [verifyRoute], env: { VITE_TOGGLE_CLIENT_KEY: 'tgl_cli_vite' } });
    expect(fromEnv.code).toBe(0);
    expect(fromEnv.calls[0]!.headers.authorization).toBe('Bearer tgl_cli_vite');
    expect(fromEnv.stdout).toContain('The VITE_TOGGLE_CLIENT_KEY in the environment works');
    const cwd = await tempDir();
    await writeFile(join(cwd, '.env'), 'VITE_TOGGLE_CLIENT_KEY=tgl_cli_file\n');
    const fromFile = await cli(['verify'], { cwd, routes: [verifyRoute] });
    expect(fromFile.calls[0]!.headers.authorization).toBe('Bearer tgl_cli_file');
    expect(fromFile.stdout).toContain('The VITE_TOGGLE_CLIENT_KEY in .env works');
  });

  it('falls back to the environment, then .env.local', async () => {
    const fromEnv = await cli(['verify'], { routes: [verifyRoute], env: { NEXT_PUBLIC_TOGGLE_CLIENT_KEY: 'tgl_cli_abc' } });
    expect(fromEnv.calls[0]!.headers.authorization).toBe('Bearer tgl_cli_abc');
    expect(fromEnv.stdout).toContain('in the environment works');
    const cwd = await tempDir();
    await writeFile(join(cwd, '.env.local'), 'TOGGLE_SDK_KEY=tgl_srv_file\n');
    const fromFile = await cli(['verify'], { cwd, routes: [verifyRoute] });
    expect(fromFile.calls[0]!.headers.authorization).toBe('Bearer tgl_srv_file');
  });

  it('explains a rejected key without echoing it', async () => {
    const cwd = await tempDir();
    await writeFile(join(cwd, '.env.local'), `TOGGLE_SDK_KEY=${SECRET}\n`);
    const r = await cli(['verify', '--file', '.env.local'], {
      cwd,
      routes: [['GET', '/api/v1/sdk/verify', { status: 401, body: { error: { code: 'invalid_sdk_key', message: 'Invalid SDK key' } } }]],
    });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/The SDK key from \.env\.local \(TOGGLE_SDK_KEY\) was rejected/);
    expect(r.stderr).not.toContain(SECRET);
  });

  it('reports a missing file or variable', async () => {
    const cwd = await tempDir();
    expect((await cli(['verify', '--file', '.env.nope'], { cwd })).stderr).toBe('toggle: .env.nope does not exist.');
    await writeFile(join(cwd, '.env'), 'A=1\n');
    expect((await cli(['verify', '--file', '.env'], { cwd })).stderr).toBe(
      'toggle: No SDK key found in .env. Looked for TOGGLE_SDK_KEY, NEXT_PUBLIC_TOGGLE_CLIENT_KEY or VITE_TOGGLE_CLIENT_KEY. ' +
        'Create one with: toggle keys create --env development --write .env.local. See https://toggle.x1991labs.com/docs/cli',
    );
    const none = await cli(['verify'], { cwd: await tempDir() });
    expect(none.code).toBe(1);
    expect(none.stderr).toMatch(
      /^toggle: No SDK key found in the environment, \.env\.local or \.env\. Looked for TOGGLE_SDK_KEY, NEXT_PUBLIC_TOGGLE_CLIENT_KEY or VITE_TOGGLE_CLIENT_KEY\..* See https:\/\/toggle\.x1991labs\.com\/docs\/cli$/,
    );
    const named = await cli(['verify', '--file', '.env', '--var', 'MY_KEY'], { cwd });
    expect(named.stderr).toMatch(/Looked for MY_KEY\./);
  });

  // Node.js reads --env-file anywhere on its own command line, even after the script, and exits
  // with "node: <file>: not found" (exit 9) before the CLI runs. --file must reach the CLI.
  it.skipIf(Number(process.versions.node.split('.')[0]) < 23)('reaches the CLI from a real node process', () => {
    const bin = fileURLToPath(new URL('../src/bin.ts', import.meta.url));
    const home = fileURLToPath(new URL('.', import.meta.url));
    const r = spawnSync(process.execPath, [bin, 'verify', '--file', 'missing'], {
      cwd: home,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, TOGGLE_CONFIG: join(home, 'no-such-config.json'), TOGGLE_BASE_URL: 'http://127.0.0.1:9' },
    });
    expect(r.stderr.trim()).toBe('toggle: missing does not exist.');
    expect(r.status).toBe(1);
  });
});

describe('eval and types', () => {
  it('parses --attr values', () => {
    expect(parseAttributes(['plan=pro', 'seats=12', 'beta=true', 'tags=["a"]', 'note=a=b', 'ver=1.2.3'])).toEqual({
      plan: 'pro',
      seats: 12,
      beta: true,
      tags: ['a'],
      note: 'a=b',
      ver: '1.2.3',
    });
    expect(() => parseAttributes(['nokey'])).toThrow(/key=value/);
  });

  it('evaluates a flag for a user', async () => {
    const r = await cli(['eval', 'new-checkout', '--env', 'development', '--user', 'u1', '--attr', 'plan=pro', '--attr', 'seats=3'], {
      routes: [
        [
          'POST',
          `${PROJ}/environments/development/evaluate`,
          { body: { rulesetVersion: 4, draft: false, result: { key: 'new-checkout', value: true, variation: 'on', reason: 'RULE_MATCH', ruleId: 'r1' } } },
        ],
      ],
    });
    expect(r.code).toBe(0);
    expect(r.calls[0]!.body).toEqual({ flagKey: 'new-checkout', context: { key: 'u1', attributes: { plan: 'pro', seats: 3 } } });
    expect(r.stdout).toMatch(/^new-checkout for u1 in development: true\nVariation\s+on\nReason\s+RULE_MATCH \(rule r1\)\nRuleset\s+v4$/);
    expect((await cli(['eval', 'new-checkout', '--env', 'development'])).code).toBe(2);
  });

  it('fails on a flag that does not exist instead of printing the default', async () => {
    const routes: Route[] = [
      [
        'POST',
        `${PROJ}/environments/development/evaluate`,
        { body: { rulesetVersion: 4, draft: false, result: { key: 'nope', value: false, variation: null, reason: 'FLAG_NOT_FOUND', flagVersion: 0, errorCode: 'FLAG_NOT_FOUND' } } },
      ],
    ];
    const r = await cli(['eval', 'nope', '--env', 'development', '--user', 'u1'], { routes });
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('toggle: No flag "nope" in project default. Run "toggle flags list" to see flags.');
    const j = await cli(['eval', 'nope', '--env', 'development', '--user', 'u1', '--json'], { routes });
    expect(j.code).toBe(1);
    expect(JSON.parse(j.stderr)).toEqual({
      error: { code: 'flag_not_found', message: 'No flag "nope" in project default. Run "toggle flags list" to see flags.' },
    });
  });

  it('generates types to stdout or a file', async () => {
    const cwd = await tempDir();
    const routes: Route[] = [['GET', `${PROJ}/flags`, { body: { flags: [flag()] } }]];
    const printed = await cli(['types'], { cwd, routes });
    expect(printed.stdout).toContain('"new-checkout": boolean;');
    const written = await cli(['types', '--out', 'toggle-flags.d.ts'], { cwd, routes });
    expect(written.stdout).toBe('Wrote ToggleFlags (1 flag) to toggle-flags.d.ts.');
    expect(await readFile(join(cwd, 'toggle-flags.d.ts'), 'utf8')).toContain('export interface ToggleFlags');
  });
});
