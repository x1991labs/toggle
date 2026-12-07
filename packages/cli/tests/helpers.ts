import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, type CliIO } from '../src/cli.ts';
import type { FetchLike } from '../src/api.ts';
import type { GitIgnoreStatus } from '../src/envfile.ts';

export interface RecordedCall {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Record<string, string>;
  body: unknown;
}

export interface MockReply {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export type Route = [method: string, path: string | RegExp, reply: MockReply | ((call: RecordedCall) => MockReply)];

/** A fetch that answers from a route table and records every request. Unmatched requests get a 404. */
export function mockFetch(routes: Route[]): { fetch: FetchLike; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetch: FetchLike = async (input, init) => {
    const url = new URL(input);
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const call: RecordedCall = {
      method: init?.method ?? 'GET',
      path: url.pathname,
      query: url.searchParams,
      headers,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const route = routes.find(
      ([m, p]) => m === call.method && (typeof p === 'string' ? p === call.path : p.test(call.path)),
    );
    if (!route) {
      return new Response(JSON.stringify({ error: { code: 'not_found', message: `No mock for ${call.method} ${call.path}` } }), {
        status: 404,
      });
    }
    const reply = typeof route[2] === 'function' ? route[2](call) : route[2];
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status ?? 200,
      headers: { 'Content-Type': 'application/json', ...(reply.headers ?? {}) },
    });
  };
  return { fetch, calls };
}

export async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'toggle-cli-test-'));
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  calls: RecordedCall[];
  opened: string[];
}

export async function cli(
  argv: string[],
  options: {
    routes?: Route[];
    env?: NodeJS.ProcessEnv;
    cwd?: string;
    configPath?: string;
    stdin?: string;
    gitStatus?: GitIgnoreStatus;
    now?: () => number;
  } = {},
): Promise<RunResult> {
  const { fetch, calls } = mockFetch(options.routes ?? []);
  const out: string[] = [];
  const err: string[] = [];
  const opened: string[] = [];
  const cwd = options.cwd ?? (await tempDir());
  const io: CliIO = {
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    env: {
      TOGGLE_TOKEN: 'tgl_pat_test',
      TOGGLE_BASE_URL: 'http://localhost:3418',
      TOGGLE_ORG: 'acme',
      TOGGLE_PROJECT: 'default',
      ...(options.env ?? {}),
    },
    cwd,
    fetch,
    sleep: async () => {},
    openBrowser: (url) => opened.push(url),
    gitCheck: () => options.gitStatus ?? 'ignored',
    readStdin: async () => options.stdin ?? '',
    configPath: options.configPath ?? join(cwd, 'config.json'),
    ...(options.now ? { now: options.now } : {}),
  };
  for (const [k, v] of Object.entries(io.env)) if (v === undefined) delete io.env[k];
  const code = await run(argv, io);
  return { code, stdout: out.join('\n'), stderr: err.join('\n'), calls, opened };
}

export const ORG = '/api/orgs/acme';
export const PROJ = `${ORG}/projects/default`;

export const whoamiRoute: Route = [
  'GET',
  '/api/v1/whoami',
  { body: { kind: 'personal', org: { slug: 'acme', name: 'Acme' }, role: 'admin', user: { email: 'dev@example.com' }, tokenName: 'laptop' } },
];

export const projectsRoute: Route = [
  'GET',
  `${ORG}/projects`,
  { body: { projects: [{ id: 'prj_1', slug: 'default', name: 'Default', description: '', flag_count: 2, env_count: 2 }] } },
];

export function config(overrides: Record<string, unknown> = {}) {
  return {
    flag_id: 'flg_1',
    environment_id: 'env_dev',
    env_key: 'development',
    env_name: 'Development',
    is_protected: false,
    enabled: false,
    off_variation: 'off',
    default_serve: { kind: 'variation', variation: 'on' },
    targets: {},
    rules: [],
    prerequisites: [],
    version: 1,
    updated_at: Date.UTC(2026, 10, 1),
    ...overrides,
  };
}

export function flag(overrides: Record<string, unknown> = {}) {
  return {
    id: 'flg_1',
    key: 'new-checkout',
    name: 'New checkout',
    description: '',
    value_type: 'boolean',
    variations: [
      { key: 'on', value: true, name: 'Enabled' },
      { key: 'off', value: false, name: 'Disabled' },
    ],
    client_side_available: false,
    tags: [],
    temporary: true,
    created_at: Date.UTC(2026, 9, 1),
    updated_at: Date.UTC(2026, 9, 1),
    ...overrides,
  };
}

export function detail(configs = [config(), config({ environment_id: 'env_prod', env_key: 'production', env_name: 'Production', is_protected: true })]) {
  return { flag: flag(), configs };
}

/** Route answering PUT .../flags/:flag/environments/:env by echoing the body merged onto a config. */
export function putRoute(env = 'development'): Route {
  return [
    'PUT',
    new RegExp(`/flags/[^/]+/environments/${env}$`),
    (call) => {
      const b = call.body as Record<string, unknown>;
      return {
        body: {
          config: config({
            env_key: undefined,
            ...(b.enabled !== undefined ? { enabled: b.enabled } : {}),
            ...(b.defaultServe ? { default_serve: b.defaultServe } : {}),
            ...(b.targets ? { targets: b.targets } : {}),
          }),
          rulesetVersion: 7,
        },
      };
    },
  ];
}
