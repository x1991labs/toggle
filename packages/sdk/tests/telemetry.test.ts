import { afterEach, describe, expect, it, vi } from 'vitest';
import { createToggleClient, type TelemetryFlushBatch } from '../src/client.ts';
import { manyFlags, makeRuleset } from './helpers.ts';

const BASE = 'https://toggle.local';

function telemetryClient(
  ruleset: ReturnType<typeof makeRuleset>,
  respond: (batch: TelemetryFlushBatch, init?: RequestInit) => Response | Promise<Response>,
  onError?: (e: Error) => void,
) {
  return createToggleClient({
    sdkKey: 'tgl_srv_telemetry',
    baseUrl: BASE,
    bootstrap: ruleset,
    refreshIntervalMs: 0,
    telemetryFlushIntervalMs: 0,
    ...(onError ? { onError } : {}),
    fetch: async (input, init) => {
      if (String(input).endsWith('/telemetry')) {
        return respond(JSON.parse(String(init?.body)) as TelemetryFlushBatch, init);
      }
      return new Response(null, { status: 304 });
    },
  });
}

const total = (batches: TelemetryFlushBatch[]) =>
  batches.reduce((sum, b) => sum + b.counts.reduce((s, c) => s + c.count, 0), 0);

afterEach(() => {
  vi.restoreAllMocks();
  delete (globalThis as { window?: unknown }).window;
});

describe('telemetry', () => {
  it('splits flushes into batches of at most 500 counts', async () => {
    const sent: TelemetryFlushBatch[] = [];
    const client = telemetryClient(manyFlags(1, 1_201), (batch) => {
      sent.push(batch);
      return new Response('{}', { status: 200 });
    });
    client.allFlags(undefined, { recordExposure: true });
    await client.flushTelemetry();
    expect(sent.map((b) => b.counts.length)).toEqual([500, 500, 201]);
    await client.close();
  });

  it('drops a batch the server rejects with 400 and reports it once', async () => {
    const errors: Error[] = [];
    let posts = 0;
    const client = telemetryClient(
      makeRuleset(1),
      () => {
        posts++;
        return new Response('{"error":"bad"}', { status: 400 });
      },
      (e) => errors.push(e),
    );
    client.bool('new-nav', false);
    await client.flushTelemetry();
    await client.flushTelemetry(); // nothing re-queued
    expect(posts).toBe(1);
    client.bool('new-nav', false);
    await client.flushTelemetry();
    expect(posts).toBe(2);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain('400');
    await client.close();
  });

  it('re-queues on 5xx and 429 and sends the counts on the next flush', async () => {
    const statuses = [503, 429, 200];
    const accepted: TelemetryFlushBatch[] = [];
    const client = telemetryClient(makeRuleset(1), (batch) => {
      const status = statuses.shift() ?? 200;
      if (status === 200) accepted.push(batch);
      return new Response('{}', { status });
    });
    client.bool('new-nav', false);
    client.bool('new-nav', false);
    await client.flushTelemetry(); // 503
    client.bool('new-nav', false);
    await client.flushTelemetry(); // 429
    await client.flushTelemetry(); // 200
    expect(accepted).toHaveLength(1);
    expect(accepted[0]?.counts).toEqual([{ flagKey: 'new-nav', variationKey: 'on', count: 3 }]);
    await client.close();
  });

  it('caps the queue so counts cannot grow without bound while the server is down', async () => {
    let failing = true;
    const accepted: TelemetryFlushBatch[] = [];
    const client = telemetryClient(manyFlags(1, 6_000), (batch) => {
      if (failing) return new Response('{}', { status: 503 });
      accepted.push(batch);
      return new Response('{}', { status: 200 });
    });
    client.allFlags(undefined, { recordExposure: true });
    await client.flushTelemetry();
    client.allFlags(undefined, { recordExposure: true });
    await client.flushTelemetry();
    failing = false;
    await client.flushTelemetry();
    const pairs = accepted.reduce((n, b) => n + b.counts.length, 0);
    expect(pairs).toBeLessThanOrEqual(5_000);
    expect(accepted.every((b) => b.counts.length <= 500)).toBe(true);
    await client.close();
  });

  it('flushes with fetch keepalive on pagehide in the browser', async () => {
    const handlers = new Map<string, () => void>();
    (globalThis as { window?: unknown }).window = {
      addEventListener: (type: string, fn: () => void) => handlers.set(type, fn),
      removeEventListener: (type: string) => handlers.delete(type),
    };
    const inits: RequestInit[] = [];
    const client = telemetryClient(makeRuleset(1), (_batch, init) => {
      inits.push(init ?? {});
      return new Response('{}', { status: 200 });
    });
    client.bool('new-nav', false);
    expect(handlers.has('pagehide')).toBe(true);
    handlers.get('pagehide')!();
    await new Promise((r) => setTimeout(r, 0));
    expect(inits).toHaveLength(1);
    expect(inits[0]?.keepalive).toBe(true);
    await client.close();
    expect(handlers.has('pagehide')).toBe(false);
  });
});

describe('allFlags exposures', () => {
  it('does not count exposures by default', async () => {
    const sent: TelemetryFlushBatch[] = [];
    const client = telemetryClient(makeRuleset(1), (batch) => {
      sent.push(batch);
      return new Response('{}', { status: 200 });
    });
    client.allFlags();
    client.allFlags({ key: 'u1' });
    await client.flushTelemetry();
    expect(total(sent)).toBe(0);

    client.allFlags(undefined, { recordExposure: true });
    await client.flushTelemetry();
    expect(total(sent)).toBe(1);
    await client.close();
  });
});
