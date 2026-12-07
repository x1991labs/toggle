import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createToggleClient } from '../src/client.ts';
import { jsonResponse, makeRuleset, rulesetEvent, sseResponse } from './helpers.ts';

const BASE = 'https://toggle.local';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('SSE streaming reconnects', () => {
  it('reconnects when the server ends the stream, and stops after close()', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(1);
    const rs = makeRuleset(1);
    let streamCalls = 0;
    const client = createToggleClient({
      sdkKey: 'tgl_srv_stream',
      baseUrl: BASE,
      refreshIntervalMs: 0,
      streaming: true,
      telemetry: false,
      fetch: async (input) => {
        if (String(input).endsWith('/stream')) {
          streamCalls++;
          return sseResponse([rulesetEvent(rs)]);
        }
        return jsonResponse(rs);
      },
    });

    void client.ready(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(streamCalls).toBe(1);

    await vi.advanceTimersByTimeAsync(999);
    expect(streamCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(2);
    expect(streamCalls).toBe(2);

    await client.close();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(streamCalls).toBe(2);
  });

  it('backs off exponentially on errors, caps at 30 s, and resets after a successful event', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(1); // jitter at its maximum: delay == step
    const rs = makeRuleset(1);
    const connectTimes: number[] = [];
    let healthy = false;
    const client = createToggleClient({
      sdkKey: 'tgl_srv_stream',
      baseUrl: BASE,
      refreshIntervalMs: 0,
      streaming: true,
      telemetry: false,
      fetch: async (input) => {
        if (String(input).endsWith('/stream')) {
          connectTimes.push(Date.now());
          if (!healthy) throw new TypeError('network down');
          return sseResponse([rulesetEvent(rs)]);
        }
        return jsonResponse(rs);
      },
    });

    void client.ready(0);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1_000 + 2_000 + 4_000 + 8_000 + 16_000 + 30_000 + 30_000);
    const gaps = connectTimes.slice(1).map((t, i) => t - connectTimes[i]!);
    expect(gaps).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);

    healthy = true;
    await vi.advanceTimersByTimeAsync(30_000); // next scheduled attempt succeeds
    const afterSuccess = connectTimes.length;
    await vi.advanceTimersByTimeAsync(1_000); // backoff was reset by the event
    expect(connectTimes.length).toBe(afterSuccess + 1);
    expect(connectTimes.at(-1)! - connectTimes.at(-2)!).toBe(1_000);

    await client.close();
  });

  it('honours the SSE retry: field', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0); // smallest jitter; retry: must still be respected
    const rs = makeRuleset(1);
    const connectTimes: number[] = [];
    const client = createToggleClient({
      sdkKey: 'tgl_srv_stream',
      baseUrl: BASE,
      refreshIntervalMs: 0,
      streaming: true,
      telemetry: false,
      fetch: async (input) => {
        if (String(input).endsWith('/stream')) {
          connectTimes.push(Date.now());
          return sseResponse([`retry: 5000\n\n`, rulesetEvent(rs)]);
        }
        return jsonResponse(rs);
      },
    });

    void client.ready(0);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(connectTimes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(connectTimes).toHaveLength(2);
    expect(connectTimes[1]! - connectTimes[0]!).toBe(5_000);
    await client.close();
  });

  it('skips polling while the stream is healthy and polls as a fallback while disconnected', async () => {
    const rs = makeRuleset(1);
    const encoder = new TextEncoder();
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    let streamUp = true;
    let pollCalls = 0;
    const client = createToggleClient({
      sdkKey: 'tgl_srv_stream',
      baseUrl: BASE,
      refreshIntervalMs: 10_000,
      streaming: true,
      telemetry: false,
      fetch: async (input) => {
        if (String(input).endsWith('/stream')) {
          if (!streamUp) throw new TypeError('network down');
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller;
              controller.enqueue(encoder.encode(rulesetEvent(rs)));
            },
          });
          return new Response(body, { status: 200 });
        }
        pollCalls++;
        return jsonResponse(rs);
      },
    });

    void client.ready(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(pollCalls).toBe(1);

    // Connected, with the server's keepalives every 5 s: no polling.
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(5_000);
      streamController!.enqueue(encoder.encode(': keepalive\n\n'));
    }
    expect(pollCalls).toBe(1);

    // Stream drops and cannot reconnect: polling takes over.
    streamUp = false;
    streamController!.error(new Error('connection reset'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(pollCalls).toBeGreaterThanOrEqual(3);

    await client.close();
  });
});
