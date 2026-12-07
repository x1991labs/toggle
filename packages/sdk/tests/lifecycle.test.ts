import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createToggleClient, ToggleError } from '../src/client.ts';
import { jsonResponse, makeRuleset } from './helpers.ts';

const BASE = 'https://toggle.local';

function fakeTime() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('polling', () => {
  beforeEach(fakeTime);

  it('backs off exponentially on failures instead of polling on a fixed interval', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(1);
    const callTimes: number[] = [];
    const client = createToggleClient({
      sdkKey: 'tgl_srv_poll',
      baseUrl: BASE,
      refreshIntervalMs: 10_000,
      telemetry: false,
      fetch: async () => {
        callTimes.push(Date.now());
        return callTimes.length <= 3 ? new Response(null, { status: 500 }) : jsonResponse(makeRuleset(1));
      },
    });

    void client.ready(0);
    await vi.advanceTimersByTimeAsync(1_000 + 2_000 + 4_000 + 10_000);
    const gaps = callTimes.slice(1).map((t, i) => t - callTimes[i]!);
    expect(gaps).toEqual([1_000, 2_000, 4_000, 10_000]);
    expect(client.isReady()).toBe(true);
    await client.close();
  });

  it('honours Retry-After on 429', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(1);
    const callTimes: number[] = [];
    const client = createToggleClient({
      sdkKey: 'tgl_srv_poll',
      baseUrl: BASE,
      refreshIntervalMs: 10_000,
      telemetry: false,
      fetch: async () => {
        callTimes.push(Date.now());
        if (callTimes.length === 2) {
          return new Response(null, { status: 429, headers: { 'Retry-After': '45' } });
        }
        return jsonResponse(makeRuleset(1));
      },
    });

    void client.ready(0);
    await vi.advanceTimersByTimeAsync(10_000); // 2nd call -> 429
    expect(callTimes).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(44_999);
    expect(callTimes).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(callTimes).toHaveLength(3);
    expect(callTimes[2]! - callTimes[1]!).toBe(45_000);
    await client.close();
  });

  it('stops polling on 401 and reports a clear error', async () => {
    const errors: Error[] = [];
    let calls = 0;
    const client = createToggleClient({
      sdkKey: 'tgl_srv_wrong',
      baseUrl: BASE,
      refreshIntervalMs: 10_000,
      streaming: true,
      telemetry: false,
      onError: (e) => errors.push(e),
      fetch: async () => {
        calls++;
        return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
      },
    });

    const result = await client.ready();
    expect(result.status).toBe('error');
    expect(result.error?.message).toMatch(/^SDK key rejected \(401\) by https?:\/\/\S+\. Check the env variable/);
    expect(errors.map((e) => e.message)).toEqual([result.error?.message]);
    expect((errors[0] as ToggleError).code).toBe('UNAUTHORIZED');

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(calls).toBe(1); // no polling, no stream
    await client.close();
  });

  it('retries the first fetch when refreshIntervalMs is 0', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(1);
    let calls = 0;
    const client = createToggleClient({
      sdkKey: 'tgl_srv_retry',
      baseUrl: BASE,
      refreshIntervalMs: 0,
      telemetry: false,
      fetch: async () => {
        calls++;
        if (calls <= 2) throw new TypeError('fetch failed');
        return jsonResponse(makeRuleset(1));
      },
    });

    const pending = client.ready(0);
    await vi.advanceTimersByTimeAsync(1_000 + 2_000);
    expect(await pending).toEqual({ status: 'ready' });
    expect(calls).toBe(3);
    expect(client.bool('new-nav', false)).toBe(true);

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(calls).toBe(3); // no polling once loaded
    await client.close();
  });

  it('bounds first-fetch retries when refreshIntervalMs is 0', async () => {
    let calls = 0;
    const client = createToggleClient({
      sdkKey: 'tgl_srv_retry',
      baseUrl: BASE,
      refreshIntervalMs: 0,
      telemetry: false,
      fetch: async () => {
        calls++;
        return new Response(null, { status: 502 });
      },
    });

    const pending = client.ready(0);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const result = await pending;
    expect(result.status).toBe('error');
    expect(result.error?.message).toContain('HTTP 502');
    expect(calls).toBe(4); // first attempt + 3 retries
    await client.close();
  });
});

describe('ready() and waitForInitialization()', () => {
  it('resolves with a status instead of void', async () => {
    const client = createToggleClient({
      sdkKey: 'tgl_srv_ok',
      baseUrl: BASE,
      refreshIntervalMs: 0,
      telemetry: false,
      fetch: async () => jsonResponse(makeRuleset(1)),
    });
    expect(await client.ready()).toEqual({ status: 'ready' });
    await expect(client.waitForInitialization()).resolves.toBeUndefined();
    await client.close();
  });

  it('reports timeout without throwing, and waitForInitialization rejects', async () => {
    fakeTime();
    const client = createToggleClient({
      sdkKey: 'tgl_srv_slow',
      baseUrl: BASE,
      refreshIntervalMs: 0,
      telemetry: false,
      fetch: () => new Promise<Response>(() => {}),
    });
    const r = client.ready(1_000);
    const w = client.waitForInitialization(1_000);
    const wSettled = w.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1_000);
    const result = await r;
    expect(result.status).toBe('timeout');
    expect(result.error).toBeInstanceOf(Error);
    const err = await wSettled;
    expect(err).toBeInstanceOf(ToggleError);
    expect((err as ToggleError).code).toBe('TIMEOUT');
    await client.close();
  });

  it('waitForInitialization rejects when the key is rejected', async () => {
    const client = createToggleClient({
      sdkKey: 'tgl_srv_bad',
      baseUrl: BASE,
      telemetry: false,
      fetch: async () => new Response(null, { status: 403 }),
    });
    await expect(client.waitForInitialization()).rejects.toThrow('SDK key rejected (403)');
    await client.close();
  });

  it('reports an error when there is neither an sdkKey nor a bootstrap ruleset', async () => {
    const client = createToggleClient({ telemetry: false });
    const result = await client.ready();
    expect(result.status).toBe('error');
    expect(client.isReady()).toBe(false);
  });
});

describe('lazy start', () => {
  it('does no I/O and sets no timers in the constructor', () => {
    const fetchSpy = vi.fn(async () => jsonResponse(makeRuleset(1)));
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    const getItem = vi.fn(() => null);

    createToggleClient({
      sdkKey: 'tgl_srv_lazy',
      baseUrl: BASE,
      streaming: true,
      storage: { getItem, setItem: () => {} },
      fetch: fetchSpy,
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(getItem).not.toHaveBeenCalled();
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(setIntervalSpy).not.toHaveBeenCalled();
  });

  it('starts on ready(), on first evaluation, on subscribe, or on start()', async () => {
    const make = () => {
      const fetchSpy = vi.fn(async () => jsonResponse(makeRuleset(1)));
      const client = createToggleClient({
        sdkKey: 'tgl_srv_lazy',
        baseUrl: BASE,
        refreshIntervalMs: 0,
        telemetry: false,
        fetch: fetchSpy,
      });
      return { client, fetchSpy };
    };

    const a = make();
    await a.client.ready();
    expect(a.fetchSpy).toHaveBeenCalledTimes(1);

    const b = make();
    b.client.bool('new-nav', false);
    await new Promise((r) => setTimeout(r, 0));
    expect(b.fetchSpy).toHaveBeenCalledTimes(1);

    const c = make();
    c.client.subscribe(() => {});
    await new Promise((r) => setTimeout(r, 0));
    expect(c.fetchSpy).toHaveBeenCalledTimes(1);

    const d = make();
    d.client.start();
    d.client.start();
    await new Promise((r) => setTimeout(r, 0));
    expect(d.fetchSpy).toHaveBeenCalledTimes(1);

    await Promise.all([a, b, c, d].map(({ client }) => client.close()));
  });
});
