import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ApiClient, ApiError, ToggleError } from '../src/api.ts';
import { loadConfig, normalizeBaseUrl, resolveSettings, saveConfig } from '../src/config.ts';
import { deviceLogin } from '../src/device.ts';
import { parseEnvVar, readEnvVar, upsertEnvVar } from '../src/envfile.ts';
import { describeServe, parsePercent } from '../src/ops.ts';
import { flagValueType, generateFlagTypes } from '../src/typegen.ts';
import { flag, mockFetch, tempDir } from './helpers.ts';

describe('config', () => {
  it('prefers flags, then env, then the saved file', () => {
    const stored = { baseUrl: 'https://toggle.x1991labs.com', token: 'tgl_pat_saved', org: 'saved-org', project: 'saved-proj' };
    expect(resolveSettings({}, {}, stored)).toEqual({
      baseUrl: 'https://toggle.x1991labs.com',
      token: 'tgl_pat_saved',
      tokenSource: 'config',
      org: 'saved-org',
      project: 'saved-proj',
    });
    const fromEnv = resolveSettings({}, { TOGGLE_TOKEN: 'tgl_svc_env', TOGGLE_BASE_URL: 'http://localhost:3418/' }, stored);
    expect(fromEnv).toMatchObject({ baseUrl: 'http://localhost:3418', token: 'tgl_svc_env', tokenSource: 'env' });
    // The saved org belongs to the saved token, so it is not reused with another token.
    expect(fromEnv.org).toBeUndefined();
    expect(resolveSettings({ token: 'tgl_pat_flag', org: 'o', project: 'p' }, { TOGGLE_TOKEN: 'x' }, stored)).toMatchObject({
      token: 'tgl_pat_flag',
      tokenSource: 'flag',
      org: 'o',
      project: 'p',
    });
  });

  it('does not send a saved token to a different server', () => {
    const s = resolveSettings({ baseUrl: 'https://other.example.com' }, {}, { token: 'tgl_pat_saved' });
    expect(s.token).toBeUndefined();
  });

  it('refuses plain http except for local hosts', () => {
    expect(normalizeBaseUrl('http://localhost:3418/')).toBe('http://localhost:3418');
    expect(normalizeBaseUrl('http://toggle.test')).toBe('http://toggle.test');
    expect(() => normalizeBaseUrl('http://toggle.example.com')).toThrow(/plain http/);
    expect(() => normalizeBaseUrl('not a url')).toThrow(/not a valid URL/);
  });

  it('saves with owner-only permissions and reads it back', async () => {
    const dir = await tempDir();
    const path = join(dir, 'nested', 'config.json');
    await saveConfig(path, { baseUrl: 'http://localhost:3418', token: 'tgl_pat_x', org: 'acme' });
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(join(dir, 'nested'))).mode & 0o777).toBe(0o700);
    expect(await loadConfig(path)).toEqual({ baseUrl: 'http://localhost:3418', token: 'tgl_pat_x', org: 'acme' });
    expect(await loadConfig(join(dir, 'missing.json'))).toEqual({});
    await writeFile(path, '{oops');
    await expect(loadConfig(path)).rejects.toThrow(/not valid JSON/);
  });
});

describe('api client', () => {
  const client = (routes: Parameters<typeof mockFetch>[0], sleeps: number[] = []) => {
    const m = mockFetch(routes);
    return {
      ...m,
      api: new ApiClient({ baseUrl: 'http://localhost:3418', token: 'tgl_pat_t', fetch: m.fetch, sleep: async (ms) => void sleeps.push(ms) }),
    };
  };

  it('sends the bearer token and JSON body', async () => {
    const { api, calls } = client([['POST', '/x', { body: { ok: true } }]]);
    expect(await api.post('/x', { a: 1 })).toEqual({ ok: true });
    expect(calls[0]!.headers.authorization).toBe('Bearer tgl_pat_t');
    expect(calls[0]!.headers['content-type']).toBe('application/json');
    expect(calls[0]!.body).toEqual({ a: 1 });
  });

  it('maps API errors to one-line messages', async () => {
    const { api } = client([
      ['GET', '/401', { status: 401, body: { error: { code: 'unauthorized', message: 'Authentication required' } } }],
      ['GET', '/403', { status: 403, body: { error: { code: 'forbidden', message: 'Admin role required' } } }],
      ['GET', '/404', { status: 404, body: { error: { code: 'not_found', message: 'Flag not found' } } }],
      ['GET', '/500', { status: 500, body: { error: { code: 'internal', message: 'Internal server error' } } }],
      ['GET', '/html', { status: 502 }],
    ]);
    await expect(api.get('/401')).rejects.toMatchObject({ status: 401, message: expect.stringMatching(/toggle login/) });
    await expect(api.get('/403')).rejects.toMatchObject({ code: 'forbidden', message: 'Not allowed: Admin role required.' });
    await expect(api.get('/404')).rejects.toMatchObject({ code: 'not_found', message: 'Flag not found.' });
    await expect(api.get('/500')).rejects.toMatchObject({ message: expect.stringMatching(/server error \(HTTP 500\)/) });
    await expect(api.get('/html')).rejects.toMatchObject({ code: 'server_error' });
  });

  it('waits out a short Retry-After on 429 and retries', async () => {
    let n = 0;
    const sleeps: number[] = [];
    const { api, calls } = client(
      [['GET', '/r', () => (++n === 1 ? { status: 429, headers: { 'Retry-After': '2' }, body: { error: { code: 'rate_limited', message: 'Slow down' } } } : { body: { ok: 1 } })]],
      sleeps,
    );
    expect(await api.get('/r')).toEqual({ ok: 1 });
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([2000]);
  });

  it('gives up on a long Retry-After with a clear message', async () => {
    const { api, calls } = client([['GET', '/r', { status: 429, headers: { 'Retry-After': '120' }, body: { error: { code: 'rate_limited', message: 'x' } } }]]);
    await expect(api.get('/r')).rejects.toMatchObject({ retryAfter: 120, message: 'Rate limited by Toggle. Try again in 120s.' });
    expect(calls).toHaveLength(1);
  });

  it('explains network failures', async () => {
    const api = new ApiClient({
      baseUrl: 'http://localhost:1',
      fetch: async () => {
        throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
      },
    });
    await expect(api.get('/x')).rejects.toThrow('Could not reach http://localhost:1 (ECONNREFUSED). Check your connection or --base-url.');
  });
});

describe('device login', () => {
  const start = { deviceCode: 'dev_123', userCode: 'ABCD-EFGH', verificationUrl: 'http://localhost:3418/cli', expiresIn: 600, interval: 5 };

  function setup(replies: Array<{ status: number; body: unknown }>) {
    let i = 0;
    const m = mockFetch([
      ['POST', '/api/cli/device', { body: start }],
      ['POST', '/api/cli/token', () => replies[Math.min(i++, replies.length - 1)]!],
    ]);
    const sleeps: number[] = [];
    let clock = 0;
    const hooks = {
      onCode: () => {},
      sleep: async (ms: number) => {
        sleeps.push(ms);
        clock += ms;
      },
      now: () => clock,
    };
    return { api: new ApiClient({ baseUrl: 'http://localhost:3418', fetch: m.fetch }), calls: m.calls, sleeps, hooks };
  }
  const pending = { status: 428, body: { error: { code: 'authorization_pending', message: 'Waiting' } } };

  it('polls until approved and never sends a bearer', async () => {
    const s = setup([pending, pending, { status: 200, body: { token: 'tgl_pat_new', org: { slug: 'acme', name: 'Acme' }, role: 'admin' } }]);
    const result = await deviceLogin(s.api, 'Toggle CLI', s.hooks);
    expect(result.token).toBe('tgl_pat_new');
    expect(s.sleeps).toEqual([5000, 5000, 5000]);
    expect(s.calls.filter((c) => c.path === '/api/cli/token')).toHaveLength(3);
    expect(s.calls.every((c) => !c.headers.authorization)).toBe(true);
    expect(s.calls[0]!.body).toEqual({ clientName: 'Toggle CLI' });
    expect(s.calls[1]!.body).toEqual({ deviceCode: 'dev_123' });
  });

  it('backs off on slow_down', async () => {
    const s = setup([{ status: 400, body: { error: { code: 'slow_down', message: 'Slow down' } } }, { status: 200, body: { token: 't', org: { slug: 'a', name: 'A' }, role: 'member' } }]);
    await deviceLogin(s.api, 'Toggle CLI', s.hooks);
    expect(s.sleeps).toEqual([5000, 10000]);
  });

  it('reports a denied login', async () => {
    const s = setup([pending, { status: 403, body: { error: { code: 'access_denied', message: 'Denied' } } }]);
    await expect(deviceLogin(s.api, 'Toggle CLI', s.hooks)).rejects.toMatchObject({ code: 'access_denied', message: expect.stringMatching(/denied in the browser/) });
  });

  it('reports an expired code from the server', async () => {
    const s = setup([{ status: 410, body: { error: { code: 'expired_token', message: 'Expired' } } }]);
    await expect(deviceLogin(s.api, 'Toggle CLI', s.hooks)).rejects.toMatchObject({ code: 'expired_token' });
  });

  it('stops polling when the code runs out locally', async () => {
    const s = setup([pending]);
    await expect(deviceLogin(s.api, 'Toggle CLI', s.hooks)).rejects.toMatchObject({ code: 'expired_token' });
    expect(s.calls.filter((c) => c.path === '/api/cli/token').length).toBe(120);
  });

  it('passes through unexpected errors', async () => {
    const s = setup([{ status: 500, body: { error: { code: 'internal', message: 'boom' } } }]);
    await expect(deviceLogin(s.api, 'Toggle CLI', s.hooks)).rejects.toBeInstanceOf(ApiError);
  });
});

describe('env files', () => {
  it('appends to a new file with 0600 permissions', async () => {
    const path = join(await tempDir(), '.env.local');
    expect(await upsertEnvVar(path, 'TOGGLE_SDK_KEY', 'tgl_srv_a')).toBe('added');
    expect(await readFile(path, 'utf8')).toBe('TOGGLE_SDK_KEY=tgl_srv_a\n');
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it('replaces an existing value in place and keeps other lines', async () => {
    const path = join(await tempDir(), '.env.local');
    await writeFile(path, '# app\nDATABASE_URL=postgres://x\nexport TOGGLE_SDK_KEY="old"\nOTHER=1\nTOGGLE_SDK_KEY=older\n');
    expect(await upsertEnvVar(path, 'TOGGLE_SDK_KEY', 'tgl_srv_new')).toBe('replaced');
    expect(await readFile(path, 'utf8')).toBe('# app\nDATABASE_URL=postgres://x\nTOGGLE_SDK_KEY=tgl_srv_new\nOTHER=1\n');
  });

  it('adds a newline before appending to a file without one', async () => {
    const path = join(await tempDir(), '.env');
    await writeFile(path, 'A=1');
    await upsertEnvVar(path, 'B', '2');
    expect(await readFile(path, 'utf8')).toBe('A=1\nB=2\n');
  });

  it('rejects bad names and multi-line values', async () => {
    const path = join(await tempDir(), '.env');
    await expect(upsertEnvVar(path, 'BAD-NAME', 'x')).rejects.toThrow(/not a valid/);
    await expect(upsertEnvVar(path, 'OK', 'a\nb')).rejects.toThrow(/newline/);
  });

  it('parses quoted, exported and commented values', async () => {
    expect(parseEnvVar('export K="a b"\n', 'K')).toBe('a b');
    expect(parseEnvVar("K='x'", 'K')).toBe('x');
    expect(parseEnvVar('K=abc # note', 'K')).toBe('abc');
    expect(parseEnvVar('KK=1\nK=2', 'K')).toBe('2');
    expect(parseEnvVar('OTHER=1', 'K')).toBeUndefined();
    expect(await readEnvVar(join(await tempDir(), 'missing'), 'K')).toBeUndefined();
  });
});

describe('helpers', () => {
  it('describes serve specs', () => {
    expect(describeServe({ kind: 'variation', variation: 'on' })).toBe('on');
    expect(
      describeServe({ kind: 'rollout', weights: [{ variation: 'on', weight: 12_500 }, { variation: 'off', weight: 87_500 }] }),
    ).toBe('on 12.5%, off 87.5%');
  });

  it('parses percentages into rollout weights', () => {
    expect(parsePercent('25')).toBe(25_000);
    expect(parsePercent('0.001%')).toBe(1);
    expect(parsePercent(100)).toBe(100_000);
    expect(() => parsePercent('101')).toThrow(ToggleError);
    expect(() => parsePercent('abc')).toThrow(/0 to 100/);
    expect(() => parsePercent('1.0005')).toThrow(/three decimal/);
  });
});

describe('type generation', () => {
  it('maps value types, sorts keys and quotes names', () => {
    const src = generateFlagTypes(
      [
        flag({ key: 'z-limit', value_type: 'number', variations: [{ key: 'low', value: 1 }, { key: 'high', value: 10 }] }) as never,
        flag({ key: 'banner', name: 'Banner */ text', value_type: 'string', variations: [{ key: 'a', value: 'x' }, { key: 'b', value: 'y' }] }) as never,
        flag({
          key: 'config',
          value_type: 'json',
          variations: [
            { key: 'a', value: { enabled: false, 'max-items': 3 } },
            { key: 'b', value: { enabled: true, 'max-items': 5 } },
            { key: 'c', value: null },
          ],
        }) as never,
        flag() as never,
      ],
      { org: 'acme', project: 'default' },
    );
    expect(src).toContain('export interface ToggleFlags {');
    expect(src).toContain('  "banner": string;');
    expect(src).toContain('  "z-limit": number;');
    expect(src).toContain('  "new-checkout": boolean;');
    expect(src).toContain('  "config": { enabled: boolean; "max-items": number; } | null;');
    expect(src).toContain('createToggleClient<ToggleFlags>');
    expect(src).toContain('Banner *\\/ text');
    expect(src.indexOf('"banner"')).toBeLessThan(src.indexOf('"z-limit"'));
    expect(flagValueType({ value_type: 'json', variations: [{ key: 'a', value: [1, 'x'] }] })).toBe('Array<number | string>');
  });
});
