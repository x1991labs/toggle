import { describe, expect, it } from 'vitest';
import { generateSigningKeyPair } from '@x1991/toggle-engine';
import { createToggleClient } from '../src/client.ts';
import { jsonResponse, makeRuleset, rulesetEvent, signedHeaders, signFor, sseResponse, testKeys } from './helpers.ts';

const BASE = 'https://toggle.local';
const tick = () => new Promise((r) => setTimeout(r, 20));

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    storage: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    },
  };
}

describe('single ruleset apply path', () => {
  it('refuses a polled ruleset older than the current one', async () => {
    const client = createToggleClient({
      sdkKey: 'tgl_srv_apply',
      baseUrl: BASE,
      bootstrap: makeRuleset(5, true),
      refreshIntervalMs: 0,
      telemetry: false,
      fetch: async () => jsonResponse(makeRuleset(3, false), { headers: { ETag: '"v3"' } }),
    });
    expect(await client.refresh()).toBe(false);
    expect(client.getRuleset()?.version).toBe(5);
    expect(client.bool('new-nav', false)).toBe(true);
    expect(client.getEtag()).toBeNull();
    await client.close();
  });

  it('refuses a streamed ruleset older than the current one', async () => {
    const client = createToggleClient({
      sdkKey: 'tgl_srv_apply',
      baseUrl: BASE,
      bootstrap: makeRuleset(5, true),
      refreshIntervalMs: 0,
      streaming: true,
      telemetry: false,
      fetch: async (input) =>
        String(input).endsWith('/stream')
          ? sseResponse([rulesetEvent(makeRuleset(2, false))])
          : new Response(null, { status: 304 }),
    });
    void client.ready(0);
    await tick();
    expect(client.getRuleset()?.version).toBe(5);
    await client.close();
  });

  it('persists streamed rulesets to storage and notifies subscribers', async () => {
    const { map, storage } = memoryStorage();
    const client = createToggleClient({
      sdkKey: 'tgl_srv_apply_stream',
      baseUrl: BASE,
      bootstrap: makeRuleset(1, true),
      refreshIntervalMs: 0,
      streaming: true,
      telemetry: false,
      storage,
      fetch: async (input) =>
        String(input).endsWith('/stream')
          ? sseResponse([rulesetEvent(makeRuleset(2, false))])
          : new Response(null, { status: 304 }),
    });
    let notified = 0;
    client.subscribe(() => notified++);
    await tick();
    expect(client.getRuleset()?.version).toBe(2);
    expect(notified).toBeGreaterThanOrEqual(1);
    const saved = JSON.parse(map.get('toggle:ruleset:tgl_srv_apply_st') ?? '{}') as { ruleset?: { version: number } };
    expect(saved.ruleset?.version).toBe(2);
    await client.close();
  });

  it('verifies signed stream events and rejects unsigned or forged ones without refetching', async () => {
    const keys = await testKeys();
    const signed = makeRuleset(2, false);
    const forged = { ...makeRuleset(3, true), generatedAt: 'forged' };
    const unsigned = makeRuleset(4, true);
    const events = [
      rulesetEvent(signed, await signFor(signed, keys)),
      rulesetEvent(forged, await signFor(makeRuleset(3, false), keys)),
      rulesetEvent(unsigned),
    ];
    let rulesetFetches = 0;
    const errors: string[] = [];
    const client = createToggleClient({
      sdkKey: 'tgl_srv_apply_sig',
      baseUrl: BASE,
      bootstrap: makeRuleset(1, true),
      signingPublicKey: keys.publicKey,
      refreshIntervalMs: 0,
      streaming: true,
      telemetry: false,
      onError: (e) => errors.push(e.message),
      fetch: async (input) => {
        if (String(input).endsWith('/stream')) return sseResponse(events);
        rulesetFetches++;
        return new Response(null, { status: 304 });
      },
    });
    void client.ready(0);
    await tick();
    expect(client.getRuleset()?.version).toBe(2);
    expect(client.bool('new-nav', true)).toBe(false);
    expect(rulesetFetches).toBe(1); // the initial poll only: events are not a hint to refetch
    expect(errors.filter((m) => m.includes('verification failed'))).not.toHaveLength(0);
    expect(errors.filter((m) => m.includes('signature missing'))).not.toHaveLength(0);
    await client.close();
  });

  it('verifies the signature of a cached ruleset when verification is on', async () => {
    const keys = await testKeys();
    const cached = makeRuleset(7);
    const good = memoryStorage({
      'toggle:ruleset:tgl_srv_apply_ca': JSON.stringify({ etag: '"v7"', ...(await signFor(cached, keys)), ruleset: cached }),
    });
    const bad = memoryStorage({
      'toggle:ruleset:tgl_srv_apply_ca': JSON.stringify({ etag: '"v7"', signature: 'ed25519=AAAA', ruleset: cached }),
    });
    const make = (storage: ReturnType<typeof memoryStorage>['storage'], errors: string[]) =>
      createToggleClient({
        sdkKey: 'tgl_srv_apply_cache',
        baseUrl: BASE,
        signingPublicKey: keys.publicKey,
        refreshIntervalMs: 0,
        telemetry: false,
        storage,
        onError: (e) => errors.push(e.message),
        fetch: async () => {
          throw new TypeError('offline');
        },
      });

    const goodErrors: string[] = [];
    const goodClient = make(good.storage, goodErrors);
    void goodClient.ready(0);
    await tick();
    expect(goodClient.getRuleset()?.version).toBe(7);

    const badErrors: string[] = [];
    const badClient = make(bad.storage, badErrors);
    void badClient.ready(0);
    await tick();
    expect(badClient.getRuleset()).toBeNull();
    expect(badErrors.some((m) => m.includes('signature'))).toBe(true);
    await Promise.all([goodClient.close(), badClient.close()]);
  });

  it('explains a key mismatch after the environment key was rotated', async () => {
    const pinned = await testKeys();
    const rotated = await generateSigningKeyPair();
    const rs = makeRuleset(2, false);
    const errors: string[] = [];
    const client = createToggleClient({
      sdkKey: 'tgl_srv_apply_rot',
      baseUrl: BASE,
      bootstrap: makeRuleset(1, true),
      signingPublicKey: pinned.publicKey,
      refreshIntervalMs: 0,
      telemetry: false,
      onError: (e) => errors.push(e.message),
      fetch: async () => jsonResponse(rs, { headers: await signedHeaders(rs, rotated) }),
    });
    expect(await client.refresh()).toBe(false);
    expect(client.getRuleset()?.version).toBe(1);
    expect(errors.join('\n')).toContain(`signed with key ${rotated.keyId}, but signingPublicKey is key ${pinned.keyId}`);
    await client.close();
  });

  it('reports a malformed signingPublicKey and refuses network rulesets', async () => {
    const errors: Array<{ code?: string }> = [];
    const rs = makeRuleset(2, false);
    const client = createToggleClient({
      sdkKey: 'tgl_srv_apply_badkey',
      baseUrl: BASE,
      bootstrap: makeRuleset(1, true),
      signingPublicKey: 'not-a-key',
      refreshIntervalMs: 0,
      telemetry: false,
      onError: (e) => errors.push(e as { code?: string }),
      fetch: async () => jsonResponse(rs, { headers: await signedHeaders(rs, await testKeys()) }),
    });
    await client.ready();
    expect(client.getRuleset()?.version).toBe(1);
    expect(errors.some((e) => e.code === 'SIGNING_KEY_INVALID')).toBe(true);
    await client.close();
  });

  it('ignores a malformed bootstrap ruleset', () => {
    const client = createToggleClient({
      bootstrap: { schema: 'something-else' } as never,
      telemetry: false,
    });
    expect(client.isReady()).toBe(false);
    expect(client.getRuleset()).toBeNull();
    expect(client.bool('new-nav', false)).toBe(false);
  });

  it('applyBootstrap applies only newer rulesets', () => {
    const client = createToggleClient({ bootstrap: makeRuleset(3), telemetry: false });
    expect(client.applyBootstrap(makeRuleset(2))).toBe(false);
    expect(client.applyBootstrap(makeRuleset(4))).toBe(true);
    expect(client.getRuleset()?.version).toBe(4);
  });
});
