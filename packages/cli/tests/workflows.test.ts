import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cli, config, detail, PROJ, tempDir, type Route } from './helpers.ts';

const previousTz = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'Europe/Berlin';
});
afterAll(() => {
  if (previousTz === undefined) delete process.env.TZ;
  else process.env.TZ = previousTz;
});

// Wednesday 2 December 2026, 10:30 in Berlin.
const NOW = Date.UTC(2026, 11, 2, 9, 30);
const now = () => NOW;
const H = 3_600_000;

const flagRoute: Route = ['GET', `${PROJ}/flags/new-checkout`, { body: detail() }];
const envsRoute: Route = [
  'GET',
  `${PROJ}/environments`,
  {
    body: {
      environments: [
        { id: 'env_dev', key: 'development', name: 'Development', is_protected: false },
        { id: 'env_prod', key: 'production', name: 'Production', is_protected: true },
      ],
    },
  },
];

describe('flags refs', () => {
  async function project(): Promise<string> {
    const cwd = await tempDir();
    await mkdir(join(cwd, 'src'), { recursive: true });
    await writeFile(join(cwd, 'src/checkout.ts'), "if (toggle.bool('new-checkout', false, ctx)) {\n  newCheckout();\n}\nconst k = 'new-checkout';\n");
    await writeFile(join(cwd, 'src/toggle-flags.d.ts'), 'export interface ToggleFlags {\n  "new-checkout": boolean;\n}\n');
    await writeFile(join(cwd, 'README.md'), 'Ship new-checkout behind a flag.\n');
    return cwd;
  }

  it('lists references grouped by file, without signing in or calling the API', async () => {
    const cwd = await project();
    const r = await cli(['flags', 'refs', 'new-checkout'], { cwd, env: { TOGGLE_TOKEN: undefined } });
    expect(r.code, r.stderr).toBe(0);
    expect(r.calls).toHaveLength(0);
    expect(r.stdout).toBe(
      [
        '3 references to new-checkout in 2 files (searched 3 files in this folder):',
        '',
        'src/checkout.ts',
        "  1:17  bool             if (toggle.bool('new-checkout', false, ctx)) {",
        "  4:11  string literal   const k = 'new-checkout';",
        '',
        'src/toggle-flags.d.ts',
        '  2:3   type definition  "new-checkout": boolean;',
        '',
        'Also mentioned 1 time in 1 env, Markdown or JSON file:',
        '',
        'README.md',
        '  1:6   mention          Ship new-checkout behind a flag.',
      ].join('\n'),
    );
  });

  it('prints a stable JSON shape and searches --dir', async () => {
    const cwd = await project();
    const r = await cli(['flags', 'refs', 'new-checkout', '--dir', 'src', '--json'], { cwd });
    expect(r.code).toBe(0);
    const data = JSON.parse(r.stdout);
    expect(Object.keys(data)).toEqual(['key', 'dir', 'search', 'filesScanned', 'references', 'mentions']);
    expect(data).toMatchObject({ key: 'new-checkout', dir: 'src', search: 'walk', filesScanned: 2, mentions: [] });
    expect(data.references[0]).toEqual({
      file: 'checkout.ts',
      line: 1,
      column: 17,
      text: "if (toggle.bool('new-checkout', false, ctx)) {",
      kind: 'sdk_call',
      usage: 'bool',
    });
  });

  it('exits 1 with a hint when nothing is found', async () => {
    const cwd = await project();
    const r = await cli(['flags', 'refs', 'old-header'], { cwd });
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(
      'toggle: No references to "old-header" in 3 files in this folder. Check the key with "toggle flags list", or pass --dir to search another folder.',
    );
    const j = await cli(['flags', 'refs', 'old-header', '--json'], { cwd });
    expect(j.code).toBe(1);
    expect(JSON.parse(j.stdout)).toMatchObject({ key: 'old-header', references: [], mentions: [] });
  });

  it('validates its arguments', async () => {
    const cwd = await project();
    const bad = await cli(['flags', 'refs', 'New Checkout'], { cwd });
    expect(bad.code).toBe(2);
    expect(bad.stderr).toMatch(/is not a flag key/);
    const noEnv = await cli(['flags', 'refs', 'new-checkout', '--removal-plan'], { cwd });
    expect(noEnv.code).toBe(2);
    expect(noEnv.stderr).toBe('toggle: --removal-plan needs --env <env> (usually production): the plan keeps the value the flag serves there.');
    expect((await cli(['flags', 'refs', 'new-checkout', '--env', 'production'], { cwd })).code).toBe(2);
    const missing = await cli(['flags', 'refs', 'new-checkout', '--dir', 'nope'], { cwd });
    expect(missing.code).toBe(2);
    expect(missing.stderr).toBe('toggle: nope is not a directory.');
  });

  it('adds a removal plan from the flag state in --env', async () => {
    const cwd = await project();
    const prodOn = detail([config({ enabled: true }), config({ environment_id: 'env_prod', env_key: 'production', is_protected: true, enabled: true })]);
    const r = await cli(['flags', 'refs', 'new-checkout', '--removal-plan', '--env', 'production'], {
      cwd,
      routes: [['GET', `${PROJ}/flags/new-checkout`, { body: prodOn }]],
    });
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain(
      [
        'Removal plan (production)',
        'It is on in production and serves "on" (true) to everyone.',
        '',
        '  src/checkout.ts:1        bool             keep the true branch, delete the other',
        '  src/checkout.ts:4        string literal   check by hand: a test, fixture or config that names the flag',
        '  src/toggle-flags.d.ts:2  type definition  delete this line from the generated types',
        '',
        '1. Replace the flag check with true, delete the dead branch and anything only it used, and remove unused imports.',
        '2. Check the other string match by hand: tests, fixtures and config that name the flag.',
        '3. Delete the generated type: remove "new-checkout" from src/toggle-flags.d.ts.',
        '4. Update the mention in README.md.',
        '5. Run the tests and the build, then ship and deploy everywhere.',
        '6. Only after that deploy: toggle flags archive new-checkout.',
      ].join('\n'),
    );
    const j = await cli(['flags', 'refs', 'new-checkout', '--removal-plan', '--env', 'production', '--json'], {
      cwd,
      routes: [['GET', `${PROJ}/flags/new-checkout`, { body: prodOn }]],
    });
    expect(JSON.parse(j.stdout).removalPlan).toMatchObject({ flag: 'new-checkout', environment: 'production', keep: { variation: 'on', value: true } });
  });

  it('suggests archiving when the code is already gone', async () => {
    const r = await cli(['flags', 'refs', 'old-header', '--removal-plan', '--env', 'production'], { cwd: await project() });
    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.stderr).toMatch(/archive it: toggle flags archive old-header$/);
  });
});

describe('flags bulk', () => {
  const bulkRoute: Route = [
    'POST',
    `${PROJ}/flags/bulk`,
    (call) => {
      const body = call.body as { action: string; env?: string; keys: string[] };
      return {
        body: {
          action: body.action,
          environment: body.env ?? null,
          results: body.keys.map((key) =>
            key === 'ghost' ? { key, status: 'not_found', message: `No active flag "${key}" in this project.` } : { key, status: key === 'same' ? 'unchanged' : 'updated' },
          ),
          updated: body.keys.filter((k) => k !== 'ghost' && k !== 'same').length,
          rulesetVersions: body.env ? { [body.env]: 9 } : { development: 3, production: 4 },
        },
      };
    },
  ];

  it('turns flags on, asking for --yes in a protected environment', async () => {
    const refused = await cli(['flags', 'bulk', 'on', 'a', 'b', '--env', 'production'], { routes: [envsRoute, bulkRoute] });
    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/"production" is a protected environment, so turning these flags on affects real users\. Re-run with --yes/);
    expect(refused.calls.some((c) => c.method === 'POST')).toBe(false);

    const r = await cli(['flags', 'bulk', 'on', 'a', 'same', 'a', '--env', 'production', '--yes'], { routes: [envsRoute, bulkRoute] });
    expect(r.code, r.stderr).toBe(0);
    expect(r.calls.at(-1)!.body).toEqual({ action: 'enable', env: 'production', keys: ['a', 'same'] });
    expect(r.stdout).toBe(['Turned on 1 of 2 flags in production. Ruleset version 9.', 'KEY   RESULT', 'a     turned on', 'same  already on'].join('\n'));
  });

  it('turns flags off without --yes and exits 1 when a key is missing', async () => {
    const r = await cli(['flags', 'bulk', 'off', 'a', 'ghost', '--env', 'production'], { routes: [bulkRoute] });
    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]!.body).toEqual({ action: 'disable', env: 'production', keys: ['a', 'ghost'] });
    expect(r.stdout).toContain('ghost  not found: No active flag "ghost" in this project.');
  });

  it('exits 1 when the environment needs a review', async () => {
    const review: Route = [
      'POST',
      `${PROJ}/flags/bulk`,
      { body: { action: 'disable', environment: 'production', results: [{ key: 'a', status: 'review_required', message: 'Production needs a reviewed change request.' }], updated: 0, rulesetVersions: {} } },
    ];
    const r = await cli(['flags', 'bulk', 'off', 'a', '--env', 'production'], { routes: [review] });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('a    review required: Production needs a reviewed change request.');
  });

  it('archives and restores without an environment', async () => {
    const r = await cli(['flags', 'bulk', 'archive', 'a', 'b', '--json'], { routes: [bulkRoute] });
    expect(r.code).toBe(0);
    expect(r.calls[0]!.body).toEqual({ action: 'archive', keys: ['a', 'b'] });
    expect(JSON.parse(r.stdout)).toMatchObject({ action: 'archive', updated: 2, results: [{ key: 'a', status: 'updated' }, { key: 'b', status: 'updated' }] });
    const restored = await cli(['flags', 'bulk', 'restore', 'a'], { routes: [bulkRoute] });
    expect(restored.stdout).toMatch(/^Restored 1 of 1 flag\. Ruleset versions: development v3, production v4\./);
  });

  it('validates the action and options before calling the API', async () => {
    const cases: Array<[string[], RegExp]> = [
      [['flags', 'bulk', 'toggle', 'a'], /Unknown bulk action "toggle"\. Use on, off, archive or restore\./],
      [['flags', 'bulk', 'on', 'a'], /Missing --env <env> to turn flags on\./],
      [['flags', 'bulk', 'archive', 'a', '--env', 'production'], /Archiving applies to every environment, so leave out --env\./],
      [['flags', 'bulk', 'on'], /Missing an argument/],
      [['flags', 'bulk', 'off', ...Array.from({ length: 101 }, (_, i) => `f${i}`), '--env', 'development'], /up to 100 flags at once \(got 101\)/],
    ];
    for (const [argv, pattern] of cases) {
      const r = await cli(argv, { routes: [bulkRoute, envsRoute] });
      expect(r.code, argv.join(' ')).toBe(2);
      expect(r.stderr).toMatch(pattern);
      expect(r.calls).toHaveLength(0);
    }
  });
});

describe('flags schedule', () => {
  const schedule = (overrides: Record<string, unknown> = {}) => ({
    id: 'sch_1',
    envKey: 'development',
    envName: 'Development',
    kind: 'turn_on',
    summary: 'Turn on',
    runAt: Date.UTC(2026, 11, 3, 8),
    status: 'pending',
    createdByEmail: 'dev@example.com',
    createdAt: NOW,
    appliedAt: null,
    error: null,
    change: { kind: 'turn_on' },
    ...overrides,
  });
  const createRoute: Route = [
    'POST',
    `${PROJ}/flags/new-checkout/schedules`,
    (call) => {
      const b = call.body as { environment: string; runAt: number; change: { kind: string; percentage?: number } };
      const summary = b.change.kind === 'rollout' ? `Set rollout to ${b.change.percentage}%` : b.change.kind === 'turn_on' ? 'Turn on' : 'Turn off';
      return { status: 201, body: { schedule: schedule({ envKey: b.environment, runAt: b.runAt, kind: b.change.kind, change: b.change, summary }) } };
    },
  ];

  it('schedules a change at a local time and shows it in local time and UTC', async () => {
    const r = await cli(['flags', 'schedule', 'new-checkout', '--env', 'development', '--at', 'tomorrow 09:00', '--on'], {
      routes: [flagRoute, createRoute],
      now,
    });
    expect(r.code, r.stderr).toBe(0);
    expect(r.calls.at(-1)!.body).toEqual({ environment: 'development', runAt: Date.UTC(2026, 11, 3, 8), change: { kind: 'turn_on' } });
    expect(r.stdout).toBe(
      'Scheduled "Turn on" for new-checkout in development: Thu 2026-12-03 09:00 Europe/Berlin (2026-12-03 08:00 UTC).\nCancel with: toggle flags unschedule new-checkout sch_1',
    );
    const j = await cli(['flags', 'schedule', 'new-checkout', '--env', 'development', '--at', 'in 2h', '--rollout', '25%', '--json'], {
      routes: [flagRoute, createRoute],
      now,
    });
    expect(j.calls.at(-1)!.body).toEqual({ environment: 'development', runAt: NOW + 2 * H, change: { kind: 'rollout', percentage: 25 } });
    expect(JSON.parse(j.stdout)).toMatchObject({ id: 'sch_1', summary: 'Set rollout to 25%', runAtIso: '2026-12-02T11:30:00.000Z' });
  });

  it('needs --yes to schedule turning on in a protected environment, but never to turn off', async () => {
    const refused = await cli(['flags', 'schedule', 'new-checkout', '--env', 'production', '--at', 'fri 09:00', '--on'], {
      routes: [flagRoute, createRoute],
      now,
    });
    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/"production" is a protected environment.*--yes/);
    expect(refused.calls.some((c) => c.method === 'POST')).toBe(false);
    const off = await cli(['flags', 'schedule', 'new-checkout', '--env', 'production', '--at', 'fri 09:00', '--off'], {
      routes: [flagRoute, createRoute],
      now,
    });
    expect(off.code, off.stderr).toBe(0);
    const yes = await cli(['flags', 'schedule', 'new-checkout', '--env', 'production', '--at', 'fri 09:00', '--rollout', '50', '--yes'], {
      routes: [flagRoute, createRoute],
      now,
    });
    expect(yes.code, yes.stderr).toBe(0);
    expect(yes.calls.at(-1)!.body).toMatchObject({ runAt: Date.UTC(2026, 11, 4, 8), change: { kind: 'rollout', percentage: 50 } });
  });

  it('validates the change and the time before calling the API', async () => {
    const base = ['flags', 'schedule', 'new-checkout', '--env', 'development'];
    const cases: Array<[string[], RegExp]> = [
      [[...base, '--on'], /Missing --at <time>/],
      [[...base, '--at', 'in 1h'], /Pass exactly one of --on, --off or --rollout <0-100>\./],
      [[...base, '--at', 'in 1h', '--on', '--off'], /exactly one of .* \(got --on and --off\)/],
      [[...base, '--at', 'in 1h', '--rollout', '12.5'], /--rollout takes a whole percentage from 0 to 100 \(got "12\.5"\)/],
      [[...base, '--at', 'whenever', '--on'], /Couldn't read the time "whenever"/],
      [[...base, '--at', '2020-01-01T00:00Z', '--on'], /That time has already passed/],
    ];
    for (const [argv, pattern] of cases) {
      const r = await cli(argv, { routes: [flagRoute, createRoute], now });
      expect(r.code, argv.join(' ')).toBe(2);
      expect(r.stderr).toMatch(pattern);
      expect(r.calls).toHaveLength(0);
    }
  });

  it('lists and cancels scheduled changes', async () => {
    const routes: Route[] = [
      [
        'GET',
        `${PROJ}/flags/new-checkout/schedules`,
        {
          body: {
            schedules: [
              schedule(),
              schedule({ id: 'sch_2', envKey: 'production', summary: 'Set rollout to 50%', status: 'failed', error: 'The flag was archived' }),
            ],
          },
        },
      ],
      ['DELETE', `${PROJ}/flags/new-checkout/schedules/sch_1`, { body: { schedule: schedule({ status: 'cancelled' }) } }],
    ];
    const list = await cli(['flags', 'schedules', 'new-checkout'], { routes, now });
    expect(list.stdout).toBe(
      [
        'ID     ENVIRONMENT  CHANGE              WHEN (Europe/Berlin)  UTC               STATUS',
        'sch_1  development  Turn on             Thu 2026-12-03 09:00  2026-12-03 08:00  pending',
        'sch_2  production   Set rollout to 50%  Thu 2026-12-03 09:00  2026-12-03 08:00  failed: The flag was archived',
      ].join('\n'),
    );
    const j = await cli(['flags', 'schedules', 'new-checkout', '--json'], { routes, now });
    expect(JSON.parse(j.stdout)[0]).toMatchObject({ id: 'sch_1', runAt: Date.UTC(2026, 11, 3, 8), runAtIso: '2026-12-03T08:00:00.000Z' });
    const cancel = await cli(['flags', 'unschedule', 'new-checkout', 'sch_1'], { routes, now });
    expect(cancel.code).toBe(0);
    expect(cancel.stdout).toBe('Cancelled "Turn on" for new-checkout in development (was due Thu 2026-12-03 09:00 Europe/Berlin (2026-12-03 08:00 UTC)).');
    const empty = await cli(['flags', 'schedules', 'new-checkout'], { routes: [['GET', `${PROJ}/flags/new-checkout/schedules`, { body: { schedules: [] } }]] });
    expect(empty.stdout).toMatch(/^No scheduled changes for new-checkout\. Add one with: toggle flags schedule new-checkout/);
  });
});

describe('flags ramp', () => {
  const step = (percentage: number, at: number, status = 'pending') => ({ percentage, at, status, appliedAt: status === 'applied' ? at : null });
  const plan = (overrides: Record<string, unknown> = {}) => ({
    id: 'rp_1',
    environment: { key: 'production', name: 'Production' },
    variation: 'on',
    status: 'running',
    pausedReason: null,
    steps: [
      step(1, NOW - 2 * 24 * H, 'applied'),
      step(10, NOW - 24 * H, 'applied'),
      step(50, Date.UTC(2026, 11, 4, 8)),
      step(100, Date.UTC(2026, 11, 7, 8)),
    ],
    createdBy: 'dev@example.com',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  });
  const createRoute: Route = [
    'POST',
    `${PROJ}/flags/new-checkout/rollout-plans`,
    (call) => {
      const b = call.body as { environment: string; variation?: string; steps: Array<{ percentage: number; at: number | 'now' }> };
      return {
        status: 201,
        body: plan({
          environment: { key: b.environment, name: b.environment },
          variation: b.variation ?? 'on',
          steps: b.steps.map((s) => step(s.percentage, s.at === 'now' ? NOW : s.at, s.at === 'now' ? 'applied' : 'pending')),
        }),
      };
    },
  ];
  const plansRoute: Route = ['GET', `${PROJ}/flags/new-checkout/rollout-plans`, { body: { plans: [plan()] } }];

  it('plans a rollout from --steps', async () => {
    const r = await cli(
      ['flags', 'ramp', 'new-checkout', '--env', 'development', '--steps', '1%:now,10%:tomorrow 09:00,50%:fri 09:00,100%:mon 09:00'],
      { routes: [flagRoute, createRoute], now },
    );
    expect(r.code, r.stderr).toBe(0);
    expect(r.calls.at(-1)!.body).toEqual({
      environment: 'development',
      steps: [
        { percentage: 1, at: 'now' },
        { percentage: 10, at: Date.UTC(2026, 11, 3, 8) },
        { percentage: 50, at: Date.UTC(2026, 11, 4, 8) },
        { percentage: 100, at: Date.UTC(2026, 11, 7, 8) },
      ],
    });
    expect(r.stdout).toBe(
      [
        'Planned a gradual rollout of new-checkout in development (plan rp_1), serving "on":',
        '  1%    Wed 2026-12-02 10:30 Europe/Berlin (2026-12-02 09:30 UTC)  applied',
        '  10%   Thu 2026-12-03 09:00 Europe/Berlin (2026-12-03 08:00 UTC)  pending',
        '  50%   Fri 2026-12-04 09:00 Europe/Berlin (2026-12-04 08:00 UTC)  pending',
        '  100%  Mon 2026-12-07 09:00 Europe/Berlin (2026-12-07 08:00 UTC)  pending',
        'See progress with: toggle flags ramps new-checkout',
        'Pause with: toggle flags ramp pause new-checkout rp_1',
      ].join('\n'),
    );
  });

  it('plans a preset, with a variation, and asks for --yes in production', async () => {
    const refused = await cli(['flags', 'ramp', 'new-checkout', '--env', 'production', '--preset', 'week'], { routes: [flagRoute, createRoute], now });
    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/protected environment.*--yes/);
    expect(refused.calls.some((c) => c.method === 'POST')).toBe(false);
    const r = await cli(['flags', 'ramp', 'new-checkout', '--env', 'production', '--preset', '3days', '--variation', 'off', '--yes', '--json'], {
      routes: [flagRoute, createRoute],
      now,
    });
    expect(r.code, r.stderr).toBe(0);
    expect(r.calls.at(-1)!.body).toEqual({
      environment: 'production',
      variation: 'off',
      steps: [
        { percentage: 10, at: 'now' },
        { percentage: 50, at: NOW + 24 * H },
        { percentage: 100, at: NOW + 72 * H },
      ],
    });
    expect(JSON.parse(r.stdout)).toMatchObject({ id: 'rp_1', variation: 'off' });
    const badVariation = await cli(['flags', 'ramp', 'new-checkout', '--env', 'development', '--preset', 'week', '--variation', 'blue'], {
      routes: [flagRoute, createRoute],
      now,
    });
    expect(badVariation.code).toBe(2);
    expect(badVariation.stderr).toBe('toggle: "new-checkout" has no variation "blue". Variations: on, off.');
  });

  it('rejects invalid steps before calling the API', async () => {
    const base = ['flags', 'ramp', 'new-checkout', '--env', 'development'];
    const cases: Array<[string[], RegExp]> = [
      [[...base, '--steps', '10%:now,5%:tomorrow 09:00'], /Step 2: percentages can't go down/],
      [[...base, '--steps', '10%:tomorrow 09:00,50%:now'], /only the first step can be "now"/],
      [[...base, '--steps', '10%'], /should look like "10%:tomorrow 09:00"/],
      [[...base, '--preset', 'month'], /Unknown preset "month"/],
      [[...base], /Pass either --steps .* or --preset week\|3days\./],
      [[...base, '--preset', 'week', '--steps', '1%:now'], /Pass either --steps/],
      [['flags', 'ramp', 'new-checkout', '--preset', 'week'], /Missing --env <value>/],
      [['flags', 'ramp', 'pause', 'new-checkout'], /Use "toggle flags ramp <key> --env <env> \.\.\."/],
    ];
    for (const [argv, pattern] of cases) {
      const r = await cli(argv, { routes: [flagRoute, createRoute], now });
      expect(r.code, argv.join(' ')).toBe(2);
      expect(r.stderr).toMatch(pattern);
      expect(r.calls).toHaveLength(0);
    }
  });

  it('says clearly when the server has no gradual rollouts', async () => {
    const r = await cli(['flags', 'ramp', 'new-checkout', '--env', 'development', '--preset', 'week'], { routes: [flagRoute], now });
    expect(r.code).toBe(1);
    expect(r.stderr).toBe("toggle: This Toggle server doesn't support gradual rollouts yet.");
    const list = await cli(['flags', 'ramps', 'new-checkout'], { routes: [flagRoute], now });
    expect(list.stderr).toBe("toggle: This Toggle server doesn't support gradual rollouts yet.");
    // An HTML 404 page (no JSON error) means the same.
    const html = await cli(['flags', 'ramps', 'new-checkout'], {
      routes: [['GET', `${PROJ}/flags/new-checkout/rollout-plans`, { status: 404, body: undefined }]],
      now,
    });
    expect(html.stderr).toBe("toggle: This Toggle server doesn't support gradual rollouts yet.");
    // A flag that doesn't exist is still reported as that.
    const missing = await cli(['flags', 'ramps', 'nope'], {
      routes: [['GET', `${PROJ}/flags/nope`, { status: 404, body: { error: { code: 'not_found', message: 'Flag not found' } } }]],
      now,
    });
    expect(missing.stderr).toBe('toggle: Flag not found.');
  });

  it('lists rollouts with a progress track', async () => {
    const plans = [
      plan(),
      plan({ id: 'rp_2', status: 'paused', pausedReason: 'Error rate went up' }),
      plan({ id: 'rp_3', status: 'completed', steps: [step(50, NOW - H, 'applied'), step(100, NOW - 1, 'applied')] }),
      plan({ id: 'rp_4', environment: { key: 'development', name: 'Development' }, steps: [step(10, NOW, 'applied'), step(100, NOW + 2 * H)] }),
    ];
    const r = await cli(['flags', 'ramps', 'new-checkout'], { routes: [['GET', `${PROJ}/flags/new-checkout/rollout-plans`, { body: { plans } }]], now });
    expect(r.stdout).toBe(
      [
        'ID    ENVIRONMENT  VARIATION  STATUS     PROGRESS',
        'rp_1  production   on         running    [##--] 10% → 50% next Fri 09:00',
        'rp_2  production   on         paused     [##--] 10%, paused: Error rate went up',
        'rp_3  production   on         completed  [##] 100%, done',
        'rp_4  development  on         running    [#-] 10% → 100% today 12:30',
      ].join('\n'),
    );
    // The server's own current percentage and next step time win (a step can be pushed back).
    const served = await cli(['flags', 'ramps', 'new-checkout'], {
      routes: [['GET', `${PROJ}/flags/new-checkout/rollout-plans`, { body: { plans: [plan({ currentPercentage: 12.5, nextStepAt: Date.UTC(2026, 11, 4, 8, 15) })] } }]],
      now,
    });
    expect(served.stdout).toContain('[##--] 12.5% → 50% next Fri 09:15');
    const empty = await cli(['flags', 'ramps', 'new-checkout'], { routes: [['GET', `${PROJ}/flags/new-checkout/rollout-plans`, { body: { plans: [] } }]] });
    expect(empty.stdout).toBe('No gradual rollouts for new-checkout. Plan one with: toggle flags ramp new-checkout --env <env> --preset week');
  });

  it('pauses, resumes (with --yes in production) and cancels', async () => {
    const routes: Route[] = [
      plansRoute,
      envsRoute,
      ['POST', `${PROJ}/flags/new-checkout/rollout-plans/rp_1/pause`, { body: plan({ status: 'paused' }) }],
      ['POST', `${PROJ}/flags/new-checkout/rollout-plans/rp_1/resume`, { body: plan() }],
      ['DELETE', `${PROJ}/flags/new-checkout/rollout-plans/rp_1`, { body: plan({ status: 'cancelled' }) }],
    ];
    const paused = await cli(['flags', 'ramp', 'pause', 'new-checkout', 'rp_1'], { routes, now });
    expect(paused.stdout).toBe('Paused the rollout of new-checkout in production at 10%. Resume with: toggle flags ramp resume new-checkout rp_1');
    const refused = await cli(['flags', 'ramp', 'resume', 'new-checkout', 'rp_1'], { routes, now });
    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/"production" is a protected environment, so resuming this rollout affects real users/);
    expect(refused.calls.some((c) => c.method === 'POST')).toBe(false);
    const resumed = await cli(['flags', 'ramp', 'resume', 'new-checkout', 'rp_1', '--yes'], { routes, now });
    expect(resumed.stdout).toBe('Resumed the rollout of new-checkout in production: [##--] 10% → 50% next Fri 09:00');
    const cancelled = await cli(['flags', 'ramp', 'cancel', 'new-checkout', 'rp_1'], { routes, now });
    expect(cancelled.stdout).toBe("Cancelled the gradual rollout of new-checkout in production. Its remaining steps won't run.");
    const unknown = await cli(['flags', 'ramp', 'pause', 'new-checkout', 'rp_9'], {
      routes: [plansRoute, ['POST', /rp_9\/pause$/, { status: 404, body: { error: { code: 'not_found', message: 'Rollout plan not found' } } }]],
      now,
    });
    expect(unknown.stderr).toBe('toggle: Rollout plan not found.');
  });
});

describe('removed options', () => {
  it('rejects --env-file and points to --file', async () => {
    for (const argv of [
      ['verify', '--env-file', '.env.local'],
      ['verify', '--env-file=.env.local'],
    ]) {
      const r = await cli(argv);
      expect(r.code).toBe(2);
      expect(r.stderr).toBe("toggle: Unknown option '--env-file'. Use --file <path> instead.\nUsage: toggle verify [--file <path>] [--var <NAME>]");
      expect(r.calls).toHaveLength(0);
    }
  });
});
