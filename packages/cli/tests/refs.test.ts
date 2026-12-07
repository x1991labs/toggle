import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ToggleError } from '../src/api.ts';
import {
  findFlagReferences,
  insideRoot,
  planFlagRemoval,
  scanText,
  sdkCallBefore,
  singleServedVariation,
  type FlagRefsReport,
} from '../src/refs.ts';
import { generateFlagTypes } from '../src/typegen.ts';
import type { FlagConfig, FlagDetail } from '../src/types.ts';
import { config, detail, flag, tempDir } from './helpers.ts';

const KEY = 'new-checkout';

const CHECKOUT_TS = `import { toggle } from './toggle';
export function checkout(ctx) {
  if (toggle.bool('new-checkout', false, ctx)) return 'new';
  const flagged = toggle?.evaluate<boolean>(\`new-checkout\`, false);
  const ofValue = await client.getBooleanValue(
    'new-checkout',
    false,
  );
  const other = 'new-checkout-v2';
  const label = "new-checkout";
  return 'old';
}
`;

const BUTTON_TSX = `export function Button() {
  const on = useFlag("new-checkout", false);
  const { reason } = useFlagDetail('new-checkout', false);
  return on ? <New /> : <Old />;
}
`;

async function put(root: string, files: Record<string, string | Buffer>) {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
}

async function fixture(): Promise<string> {
  const root = await tempDir();
  await put(root, {
    'src/checkout.ts': CHECKOUT_TS,
    'src/button.tsx': BUTTON_TSX,
    'src/toggle-flags.d.ts': generateFlagTypes([flag() as never], { org: 'acme', project: 'default' }),
    'src/unrelated.ts': "export const x = 'old-header';\n",
    'README.md': 'Turn on new-checkout first, not new-checkout-v2. See `new-checkout`.\n',
    '.env.example': 'FEATURE=new-checkout\n',
    'flags.json': '{ "flags": ["new-checkout"], "note": "uses new-checkout" }\n',
    'ignored.ts': "toggle.bool('new-checkout', false);\n",
    '.gitignore': 'ignored.ts\n',
    'node_modules/pkg/index.js': "toggle.bool('new-checkout', false);\n",
    'dist/app.js': "toggle.bool('new-checkout', false);\n",
    'build/app.js': "toggle.bool('new-checkout', false);\n",
    'coverage/app.js': "toggle.bool('new-checkout', false);\n",
    '.next-preview/app.js': "toggle.bool('new-checkout', false);\n",
    'logo.png': Buffer.from("PNG 'new-checkout'"),
    'data.bin': Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from("'new-checkout'")]),
    'big.txt': `${'x'.repeat(1024 * 1024)}\n'new-checkout'\n`,
  });
  return root;
}

const where = (report: FlagRefsReport) => report.references.map((r) => `${r.file}:${r.line}:${r.column} ${r.usage}`);

describe('scanText', () => {
  it('labels SDK calls, plain strings and generated types', () => {
    const { references, mentions } = scanText(KEY, 'src/checkout.ts', CHECKOUT_TS);
    expect(references.map((r) => [r.line, r.column, r.kind, r.usage])).toEqual([
      [3, 19, 'sdk_call', 'bool'],
      [4, 45, 'sdk_call', 'evaluate'],
      [6, 5, 'sdk_call', 'getBooleanValue'],
      [10, 17, 'string_literal', 'string literal'],
    ]);
    expect(references[0]!.text).toBe("if (toggle.bool('new-checkout', false, ctx)) return 'new';");
    expect(mentions).toEqual([]);
    const tsx = scanText(KEY, 'src/button.tsx', BUTTON_TSX).references.map((r) => r.usage);
    expect(tsx).toEqual(['useFlag', 'useFlagDetail']);
    const types = scanText(KEY, 'src/toggle-flags.d.ts', '  "new-checkout": boolean;\n').references;
    expect(types).toMatchObject([{ kind: 'type_definition', usage: 'type definition', line: 1, column: 3, text: '"new-checkout": boolean;' }]);
  });

  it('knows which calls are SDK calls', () => {
    const at = (code: string) => sdkCallBefore(code, code.indexOf("'"));
    expect(at("toggle.string('k'")).toBe('string');
    expect(at("toggle.json<Config>('k'")).toBe('json');
    expect(at("client.getObjectDetails<Map<string, number>>( 'k'")).toBe('getObjectDetails');
    expect(at("testClient.setFlag('k'")).toBe('setFlag');
    expect(at("bool('k'")).toBeNull(); // a bare bool() is not the SDK method
    expect(at("String('k'")).toBeNull();
    expect(at("toggle.bool(user, 'k'")).toBeNull(); // the key must be the first argument
  });

  it('finds whole-word mentions only in env, Markdown and JSON files', () => {
    const md = scanText(KEY, 'README.md', 'Turn on new-checkout first, not new-checkout-v2 or new-checkout.v2. Done with new-checkout.\nSee `new-checkout`.\n');
    expect(md.mentions.map((m) => [m.line, m.column])).toEqual([
      [1, 9],
      [1, 79],
    ]);
    expect(md.references).toMatchObject([{ line: 2, kind: 'string_literal' }]);
    expect(scanText(KEY, '.env.local', 'FLAG=new-checkout').mentions).toHaveLength(1);
    expect(scanText(KEY, 'notes.txt', 'FLAG=new-checkout').mentions).toHaveLength(0);
    expect(scanText(KEY, 'a.json', '{"k":"new-checkout","n":"x new-checkout"}')).toMatchObject({
      references: [{ column: 6 }],
      mentions: [{ column: 28 }],
    });
  });

  it('keeps the match in view on long lines', () => {
    const line = `${'a'.repeat(400)} toggle.bool('new-checkout', false) ${'b'.repeat(400)}`;
    const [ref] = scanText(KEY, 'min.js', line).references;
    expect(ref!.text.length).toBeLessThanOrEqual(166);
    expect(ref!.text).toContain("'new-checkout'");
    expect(ref!.text.startsWith('...')).toBe(true);
    expect(ref!.text.endsWith('...')).toBe(true);
    expect(ref!.usage).toBe('bool');
  });
});

describe('findFlagReferences', () => {
  it('walks a plain directory, skipping build output, dependencies, binaries and big files', async () => {
    const root = await fixture();
    const report = await findFlagReferences(KEY, { dir: root, displayDir: '.', git: false });
    expect(report.search).toBe('walk');
    expect(report.dir).toBe('.');
    expect(where(report)).toEqual([
      'README.md:1:54 string literal',
      'flags.json:1:13 string literal',
      'ignored.ts:1:13 bool',
      'src/button.tsx:2:22 useFlag',
      'src/button.tsx:3:36 useFlagDetail',
      'src/checkout.ts:3:19 bool',
      'src/checkout.ts:4:45 evaluate',
      'src/checkout.ts:6:5 getBooleanValue',
      'src/checkout.ts:10:17 string literal',
      `src/toggle-flags.d.ts:${report.references.find((r) => r.kind === 'type_definition')!.line}:3 type definition`,
    ]);
    expect(report.mentions.map((m) => `${m.file}:${m.line}:${m.column}`)).toEqual(['.env.example:1:9', 'README.md:1:9', 'flags.json:1:44']);
    // .gitignore, README.md, .env.example, flags.json, ignored.ts and four files under src.
    expect(report.filesScanned).toBe(9);
  });

  it('uses git ls-files inside a repository, so ignored files are left out and untracked ones are in', async () => {
    const root = await fixture();
    const init = spawnSync('git', ['init', '-q'], { cwd: root });
    if (init.status !== 0) return; // git is not installed here
    const report = await findFlagReferences(KEY, { dir: root });
    expect(report.search).toBe('git');
    const files = new Set(report.references.map((r) => r.file));
    expect(files.has('ignored.ts')).toBe(false);
    expect(files.has('src/checkout.ts')).toBe(true);
    expect(files.has('src/toggle-flags.d.ts')).toBe(true);
    // A subfolder searches only that folder, with paths relative to it.
    const sub = await findFlagReferences(KEY, { dir: join(root, 'src'), displayDir: 'src' });
    expect(sub.search).toBe('git');
    expect([...new Set(sub.references.map((r) => r.file))]).toEqual(['button.tsx', 'checkout.ts', 'toggle-flags.d.ts']);
  });

  it('finds nothing for a key that is not used, and rejects keys and folders that are not valid', async () => {
    const root = await fixture();
    const none = await findFlagReferences('old-header-x', { dir: root, git: false });
    expect(none.references).toEqual([]);
    expect(none.mentions).toEqual([]);
    await expect(findFlagReferences('Not A Key', { dir: root })).rejects.toThrow(/is not a flag key/);
    await expect(findFlagReferences(KEY, { dir: join(root, 'missing'), displayDir: 'missing' })).rejects.toThrow('missing is not a directory.');
  });

  it('checks a directory stays inside a root', () => {
    expect(insideRoot('/a/b', '/a/b')).toBe(true);
    expect(insideRoot('/a/b', '/a/b/c')).toBe(true);
    expect(insideRoot('/a/b', '/a/bc')).toBe(false);
    expect(insideRoot('/a/b', '/a')).toBe(false);
    expect(insideRoot('/a/b', '/etc')).toBe(false);
  });
});

describe('removal plan', () => {
  const on = (overrides: Partial<FlagConfig> = {}) => config({ enabled: true, ...overrides }) as unknown as FlagConfig;

  it('works out the one value a config serves to everyone', () => {
    expect(singleServedVariation(config() as unknown as FlagConfig)).toEqual({ variation: 'off' });
    expect(singleServedVariation(on())).toEqual({ variation: 'on' });
    expect(
      singleServedVariation(on({ default_serve: { kind: 'rollout', weights: [{ variation: 'on', weight: 100_000 }, { variation: 'off', weight: 0 }] } })),
    ).toEqual({ variation: 'on' });
    expect(
      singleServedVariation(on({ default_serve: { kind: 'rollout', weights: [{ variation: 'on', weight: 10_000 }, { variation: 'off', weight: 90_000 }] } })),
    ).toEqual({ variation: null, reason: 'its default serve is a rollout (on 10%, off 90%)' });
    expect(singleServedVariation(on({ targets: { off: ['u1', 'u2'] } }))).toEqual({
      variation: null,
      reason: '2 context keys are targeted to "off"',
    });
    expect(singleServedVariation(on({ targets: { on: ['u1'] } }))).toEqual({ variation: 'on' });
    expect(singleServedVariation(on({ rules: [{ id: 'r', clauses: [], serve: { kind: 'variation', variation: 'on' } }] }))).toEqual({ variation: 'on' });
    expect(singleServedVariation(on({ rules: [{ id: 'r', clauses: [], serve: { kind: 'variation', variation: 'off' } }] }))).toEqual({
      variation: null,
      reason: '1 targeting rule serves something else',
    });
    expect(singleServedVariation(on({ prerequisites: [{ flagKey: 'other', variation: 'on' }] }))).toMatchObject({
      variation: null,
      reason: 'it has prerequisites, so some contexts can get "off"',
    });
  });

  async function report(): Promise<FlagRefsReport> {
    return findFlagReferences(KEY, { dir: await fixture(), displayDir: '.', git: false });
  }

  it('tells each call site which value to keep, then removes the type and archives last', async () => {
    const r = await report();
    const d = detail([config({ enabled: true }), config({ env_key: 'production', is_protected: true, enabled: true })]) as unknown as FlagDetail;
    const plan = planFlagRemoval(r, d, 'production');
    expect(plan.keep).toEqual({ variation: 'on', value: true });
    expect(plan.reason).toBe('It is on in production and serves "on" (true) to everyone.');
    expect(plan.differsIn).toEqual([]);
    const byUsage = Object.fromEntries(plan.callSites.map((c) => [c.usage, c.action]));
    expect(byUsage).toMatchObject({
      bool: 'keep the true branch, delete the other',
      useFlag: 'keep the true branch, delete the other',
      getBooleanValue: 'keep the true branch, delete the other',
      evaluate: 'replace with the value true (variation "on")',
      'string literal': 'check by hand: a test, fixture or config that names the flag',
      'type definition': 'delete this line from the generated types',
    });
    expect(plan.steps[0]).toBe(
      'Replace each of the 6 flag checks with true, delete the dead branch and anything only it used, and remove unused imports.',
    );
    expect(plan.steps).toContain('Delete the generated type: remove "new-checkout" from src/toggle-flags.d.ts.');
    expect(plan.steps).toContain('Update the 3 mentions in .env.example, README.md, flags.json.');
    expect(plan.steps.at(-2)).toBe('Run the tests and the build, then ship and deploy everywhere.');
    expect(plan.steps.at(-1)).toMatch(/^Only after that deploy: toggle flags archive new-checkout\./);
  });

  it('keeps the off variation when the flag is off, and flags environments that differ', async () => {
    const plan = planFlagRemoval(await report(), detail() as unknown as FlagDetail, 'development');
    expect(plan.keep).toEqual({ variation: 'off', value: false });
    expect(plan.reason).toBe('It is off in development, so everyone gets "off" (false).');
    const d = detail([config({ enabled: true }), config({ env_key: 'production', is_protected: true })]) as unknown as FlagDetail;
    const differs = planFlagRemoval(await report(), d, 'production');
    expect(differs.differsIn).toEqual(['development']);
    expect(differs.steps[0]).toMatch(/^Check with the user: development serves something else/);
  });

  it('asks to settle on one value first while a rollout is running', async () => {
    const d = detail([
      config({ env_key: 'production', enabled: true, default_serve: { kind: 'rollout', weights: [{ variation: 'on', weight: 25_000 }, { variation: 'off', weight: 75_000 }] } }),
    ]) as unknown as FlagDetail;
    const plan = planFlagRemoval(await report(), d, 'production');
    expect(plan.keep).toBeNull();
    expect(plan.reason).toBe("It doesn't serve one value to everyone in production yet: its default serve is a rollout (on 25%, off 75%).");
    expect(plan.steps[0]).toMatch(/^Settle on one value first: finish the rollout \(toggle flags rollout new-checkout --env production --percent 100 --yes\)/);
    expect(plan.callSites.find((c) => c.usage === 'bool')!.action).toBe('decide which value wins first');
  });

  it('replaces non-boolean checks with the value', () => {
    const r: FlagRefsReport = {
      key: 'banner',
      dir: '.',
      search: 'walk',
      filesScanned: 1,
      references: [{ file: 'a.ts', line: 1, column: 1, text: '', kind: 'sdk_call', usage: 'string' }],
      mentions: [],
    };
    const d = {
      flag: flag({ key: 'banner', value_type: 'string', variations: [{ key: 'a', value: 'Free shipping' }, { key: 'b', value: '20% off' }] }),
      configs: [config({ env_key: 'production', enabled: true, default_serve: { kind: 'variation', variation: 'b' } })],
    } as unknown as FlagDetail;
    const plan = planFlagRemoval(r, d, 'production');
    expect(plan.callSites[0]!.action).toBe('replace with "20% off"');
    expect(() => planFlagRemoval(r, d, 'staging')).toThrow(ToggleError);
  });
});
