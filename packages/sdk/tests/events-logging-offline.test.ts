import { afterEach, describe, expect, it, vi } from 'vitest';
import { changedFlagKeys, createToggleClient, type FlagChangeEvent, type ToggleLogger } from '../src/client.ts';
import { boolFlag, jsonResponse, makeRuleset } from './helpers.ts';

const BASE = 'https://toggle.local';
const tick = () => new Promise((r) => setTimeout(r, 20));

afterEach(() => {
  vi.restoreAllMocks();
});

function withSegments(version: number, segmentIncludes: string[]) {
  const rs = makeRuleset(version, true, {
    'uses-segment': boolFlag('uses-segment', {
      rules: [
        {
          id: 'r1',
          clauses: [{ attribute: '', operator: 'segment_match', values: ['outer'] }],
          serve: { kind: 'variation', variation: 'off' },
        },
      ],
    }),
    'needs-segment-flag': boolFlag('needs-segment-flag', {
      prerequisites: [{ flagKey: 'uses-segment', variation: 'on' }],
    }),
    unrelated: boolFlag('unrelated'),
  });
  rs.flags['new-nav'] = boolFlag('new-nav'); // stable across versions
  rs.segments = {
    outer: {
      key: 'outer',
      includedKeys: [],
      excludedKeys: [],
      rules: [{ id: 's1', clauses: [{ attribute: '', operator: 'segment_match', values: ['inner'] }] }],
      version: 1,
    },
    inner: { key: 'inner', includedKeys: segmentIncludes, excludedKeys: [], rules: [], version: 1 },
  };
  return rs;
}

describe('change events', () => {
  it('lists flags affected through segments (nested) and prerequisites, but not unrelated ones', () => {
    const changed = changedFlagKeys(withSegments(1, ['a']), withSegments(2, ['a', 'b']));
    expect(changed.sort()).toEqual(['needs-segment-flag', 'uses-segment']);
    expect(changedFlagKeys(null, withSegments(1, []))).toHaveLength(4);
  });

  it('emits change and per-flag events, and unsubscribes cleanly', () => {
    const client = createToggleClient({ bootstrap: withSegments(1, ['a']), telemetry: false });
    const changes: FlagChangeEvent[] = [];
    const perFlag: string[] = [];
    let subscribed = 0;
    const offChange = client.on('change', (e) => changes.push(e));
    const offFlag = client.onFlagChange('uses-segment', (e) => perFlag.push(`${e.flagKey}:${e.cause}`));
    const offUnrelated = client.onFlagChange('unrelated', (e) => perFlag.push(`${e.flagKey}:${e.cause}`));
    client.subscribe(() => subscribed++);

    client.applyBootstrap(withSegments(2, ['a', 'b']));
    expect(changes).toHaveLength(1);
    expect(changes[0]?.cause).toBe('ruleset');
    expect(changes[0]?.flagKeys.sort()).toEqual(['needs-segment-flag', 'uses-segment']);
    expect(perFlag).toEqual(['uses-segment:ruleset']);
    expect(subscribed).toBe(1);

    client.setContext({ key: 'someone' });
    expect(changes[1]).toMatchObject({ cause: 'context' });
    expect(changes[1]?.flagKeys).toHaveLength(4);
    expect(perFlag).toEqual(['uses-segment:ruleset', 'uses-segment:context', 'unrelated:context']);

    offChange();
    offFlag();
    offUnrelated();
    client.applyBootstrap(withSegments(3, []));
    expect(changes).toHaveLength(2);
    expect(perFlag).toHaveLength(3);
    expect(subscribed).toBe(3); // subscribe() keeps working
  });

  it('isolates throwing listeners', () => {
    const client = createToggleClient({ bootstrap: makeRuleset(1), telemetry: false });
    const seen: number[] = [];
    client.on('change', () => {
      throw new Error('boom');
    });
    client.on('change', () => seen.push(1));
    client.applyBootstrap(makeRuleset(2, false));
    expect(seen).toEqual([1]);
  });

  it('emits ready once, and calls late ready listeners right away', async () => {
    const client = createToggleClient({
      sdkKey: 'tgl_srv_events',
      baseUrl: BASE,
      refreshIntervalMs: 0,
      telemetry: false,
      fetch: async () => jsonResponse(makeRuleset(1)),
    });
    let early = 0;
    client.on('ready', () => early++);
    await client.ready();
    await tick();
    let late = 0;
    const off = client.on('ready', () => late++);
    await tick();
    await client.refresh();
    expect(early).toBe(1);
    expect(late).toBe(1);
    off();
    await client.close();
  });

  it('emits error events for reported errors', async () => {
    const errors: string[] = [];
    const client = createToggleClient({
      sdkKey: 'tgl_srv_events_err',
      baseUrl: BASE,
      refreshIntervalMs: 0,
      telemetry: false,
      fetch: async () => new Response(null, { status: 401 }),
    });
    client.on('error', (e) => errors.push(e.message));
    await client.ready();
    expect(errors.some((m) => m.includes('SDK key rejected (401)'))).toBe(true);
    await client.close();
  });
});

describe('logging', () => {
  it('logs nothing to the console by default, even on errors', async () => {
    const spies = (['debug', 'info', 'warn', 'error', 'log'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    const client = createToggleClient({
      sdkKey: 'tgl_srv_quiet',
      baseUrl: BASE,
      refreshIntervalMs: 0,
      telemetry: false,
      fetch: async () => new Response(null, { status: 500 }),
    });
    client.bool('new-nav', false);
    await client.refresh();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    await client.close();
  });

  it('sends errors and ruleset updates to a custom logger, but not evaluations without debug', async () => {
    const lines: string[] = [];
    const logger: ToggleLogger = {
      debug: (m) => lines.push(`debug ${m}`),
      info: (m) => lines.push(`info ${m}`),
      error: (m) => lines.push(`error ${m}`),
    };
    const client = createToggleClient({
      sdkKey: 'tgl_srv_logger',
      baseUrl: BASE,
      refreshIntervalMs: 0,
      telemetry: false,
      logger,
      fetch: async () => new Response(null, { status: 401 }),
    });
    client.applyBootstrap(makeRuleset(1));
    client.bool('new-nav', false);
    await client.refresh();
    expect(lines.some((l) => l.startsWith('info [toggle] applied ruleset v1 from bootstrap'))).toBe(true);
    expect(lines.some((l) => l.startsWith('error [toggle] SDK key rejected'))).toBe(true);
    expect(lines.some((l) => l.startsWith('debug'))).toBe(false);
    await client.close();
  });

  it('debug: true explains each evaluation without logging attributes', () => {
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const rs = makeRuleset(1, true, {
      rollout: boolFlag('rollout', {
        rules: [
          {
            id: 'pro-users',
            clauses: [{ attribute: 'plan', operator: 'eq', values: ['pro'] }],
            serve: { kind: 'rollout', weights: [{ variation: 'on', weight: 100_000 }] },
          },
        ],
      }),
      'org-rollout': boolFlag('org-rollout', {
        defaultServe: { kind: 'rollout', bucketBy: 'orgId', weights: [{ variation: 'on', weight: 100_000 }] },
      }),
    });
    const client = createToggleClient({ bootstrap: rs, telemetry: false, debug: true });
    client.bool('rollout', false, { key: 'u-42', attributes: { plan: 'pro', email: 'ada@example.com' } });
    client.bool('org-rollout', true, { key: 'u-42', kind: 'user', attributes: { email: 'ada@example.com' } });
    const messages = debugSpy.mock.calls.map((c) => String(c[0]));
    const line = messages.find((m) => m.includes('"rollout"'))!;
    expect(line).toMatch(/"rollout" = true \(variation "on", RULE_MATCH, rule "pro-users", bucket \d+\) for user "u-42"/);
    expect(messages.some((m) => m.includes('BUCKET_BY_MISSING') && m.includes('bucketBy'))).toBe(true);
    expect(messages.join('\n')).not.toContain('ada@example.com');
    expect(messages.join('\n')).not.toContain('pro"'); // attribute values stay out
  });
});

describe('offline mode', () => {
  it('serves bootstrap without any network, telemetry or timers', async () => {
    const fetchSpy = vi.fn(async () => jsonResponse(makeRuleset(9)));
    const client = createToggleClient({
      sdkKey: 'tgl_srv_offline_mode',
      baseUrl: BASE,
      bootstrap: makeRuleset(1),
      streaming: true,
      offline: true,
      fetch: fetchSpy,
    });
    expect((await client.ready()).status).toBe('ready');
    expect(client.bool('new-nav', false)).toBe(true);
    expect(await client.refresh()).toBe(false);
    await client.flushTelemetry();
    await client.close();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('uses a cached ruleset from storage, and reports an error when there is nothing', async () => {
    const storage = {
      getItem: () => JSON.stringify({ etag: '"v4"', ruleset: makeRuleset(4) }),
      setItem: () => {},
    };
    const cached = createToggleClient({ sdkKey: 'tgl_srv_offline_cache', offline: true, storage });
    expect((await cached.ready()).status).toBe('ready');
    expect(cached.getRuleset()?.version).toBe(4);

    const empty = createToggleClient({ sdkKey: 'tgl_srv_offline_none', offline: true });
    const result = await empty.ready();
    expect(result.status).toBe('error');
    expect(result.error?.message).toContain('Offline mode');
  });
});
