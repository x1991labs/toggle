import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { formatSignatureHeader, generateSigningKeyPair, signRulesetEd25519, type RulesetV1 } from '@x1991/toggle-engine';
import { createToggleClient, type TelemetryFlushBatch } from '../src/client.ts';
import { ToggleOpenFeatureProvider } from '../src/openfeature.ts';
import { ToggleProvider, useFlag, useFlagDetail } from '../src/react.tsx';

function makeRuleset(version: number, enabled = true): RulesetV1 {
  return {
    schema: 'toggle.ruleset/v1',
    projectKey: 'app',
    environmentKey: 'production',
    version,
    generatedAt: '2026-12-05T00:00:00.000Z',
    segments: {},
    flags: {
      'new-nav': {
        key: 'new-nav',
        valueType: 'boolean',
        enabled,
        offVariation: 'off',
        defaultServe: { kind: 'variation', variation: 'on' },
        variations: [
          { key: 'on', value: true },
          { key: 'off', value: false },
        ],
        targets: {},
        rules: [],
        prerequisites: [],
        salt: 's1',
        version,
        clientSideAvailable: true,
      },
      'max-retries': {
        key: 'max-retries',
        valueType: 'number',
        enabled: true,
        offVariation: 'low',
        defaultServe: { kind: 'variation', variation: 'high' },
        variations: [
          { key: 'low', value: 1 },
          { key: 'high', value: 5 },
        ],
        targets: {},
        rules: [],
        prerequisites: [],
        salt: 's2',
        version: 1,
        clientSideAvailable: true,
      },
      'ui-config': {
        key: 'ui-config',
        valueType: 'json',
        enabled: true,
        offVariation: 'base',
        defaultServe: { kind: 'variation', variation: 'base' },
        variations: [{ key: 'base', value: { layout: 'compact', density: 1 } }],
        targets: {},
        rules: [],
        prerequisites: [],
        salt: 's3',
        version: 1,
        clientSideAvailable: true,
      },
    },
  };
}

describe('createToggleClient', () => {
  it('supports ETag 304 caching, signature verification, and privacy-safe telemetry', async () => {
    const keys = await generateSigningKeyPair();
    const rs1 = makeRuleset(1, true);
    const rs2 = makeRuleset(2, false);
    let currentServerRuleset = rs1;
    let currentEtag = '"v1-abc"';
    const seenIfNoneMatch: Array<string | null> = [];
    const receivedTelemetry: TelemetryFlushBatch[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (url.endsWith('/api/v1/sdk/ruleset')) {
        const inm = headers.get('If-None-Match');
        seenIfNoneMatch.push(inm);
        if (inm === currentEtag) {
          return new Response(null, { status: 304, headers: { ETag: currentEtag } });
        }
        const sig = formatSignatureHeader(await signRulesetEd25519(currentServerRuleset, keys.privateKey));
        return new Response(JSON.stringify(currentServerRuleset), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            ETag: currentEtag,
            'X-Toggle-Signature': sig,
            'X-Toggle-Key-Id': keys.keyId,
          },
        });
      }
      if (url.endsWith('/api/v1/sdk/telemetry')) {
        receivedTelemetry.push(JSON.parse(String(init?.body)) as TelemetryFlushBatch);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    };

    const client = createToggleClient({
      sdkKey: 'tgl_srv_test123',
      baseUrl: 'https://toggle.local',
      signingPublicKey: keys.publicKey,
      refreshIntervalMs: 0,
      telemetryFlushIntervalMs: 0,
      fetch: mockFetch,
      context: { key: 'user_sensitive_99', attributes: { email: 'secret@example.com', plan: 'pro' } },
    });

    await client.ready();
    expect(client.bool('new-nav', false)).toBe(true);
    expect(client.bool('new-nav', false)).toBe(true);
    expect(client.getEtag()).toBe('"v1-abc"');

    // Second fetch returns 304
    expect(await client.refresh()).toBe(false);
    expect(seenIfNoneMatch).toEqual([null, '"v1-abc"']);

    // Server updates ruleset -> client fetches v2
    currentServerRuleset = rs2;
    currentEtag = '"v2-def"';
    expect(await client.refresh()).toBe(true);
    expect(client.bool('new-nav', true)).toBe(false);

    await client.close();

    // Assert telemetry contains ONLY counts and ZERO PII
    expect(receivedTelemetry.length).toBe(1);
    const rawJson = JSON.stringify(receivedTelemetry[0]);
    expect(rawJson).not.toContain('user_sensitive_99');
    expect(rawJson).not.toContain('secret@example.com');
    expect(receivedTelemetry[0]?.counts).toEqual(
      expect.arrayContaining([
        { flagKey: 'new-nav', variationKey: 'on', count: 2 },
        { flagKey: 'new-nav', variationKey: 'off', count: 1 },
      ]),
    );
  });

  it('rejects tampered rulesets when signingPublicKey is configured and falls back to bootstrap', async () => {
    const keys = await generateSigningKeyPair();
    const errors: string[] = [];
    const client = createToggleClient({
      sdkKey: 'tgl_srv_tamper',
      baseUrl: 'https://toggle.local',
      signingPublicKey: keys.publicKey,
      bootstrap: makeRuleset(1, true),
      refreshIntervalMs: 0,
      telemetry: false,
      onError: (e) => errors.push(e.message),
      fetch: async () =>
        new Response(JSON.stringify(makeRuleset(9, false)), {
          status: 200,
          // Signed by the right key, but for a different ruleset.
          headers: {
            'X-Toggle-Signature': formatSignatureHeader(await signRulesetEd25519(makeRuleset(9, true), keys.privateKey)),
          },
        }),
    });

    await client.ready();
    expect(await client.refresh()).toBe(false);
    expect(client.bool('new-nav', false)).toBe(true); // kept bootstrap
    expect(errors.some((m) => m.includes('signature'))).toBe(true);
    await client.close();
  });

  it('restores cached ruleset from storage when offline', async () => {
    const map = new Map<string, string>();
    map.set(
      'toggle:ruleset:tgl_srv_offline_',
      JSON.stringify({ etag: '"v4-cached"', ruleset: makeRuleset(4, true) }),
    );
    const client = createToggleClient({
      sdkKey: 'tgl_srv_offline_test',
      baseUrl: 'https://toggle.local',
      refreshIntervalMs: 0,
      telemetry: false,
      storage: {
        getItem: (k) => map.get(k) ?? null,
        setItem: (k, v) => {
          map.set(k, v);
        },
      },
      fetch: async () => {
        throw new Error('network down');
      },
    });

    await client.ready();
    expect(client.isReady()).toBe(true);
    expect(client.bool('new-nav', false)).toBe(true);
    await client.close();
  });

  it('applies live SSE ruleset updates', async () => {
    const rs2 = makeRuleset(2, false);
    const encoder = new TextEncoder();
    const client = createToggleClient({
      sdkKey: 'tgl_srv_stream',
      baseUrl: 'https://toggle.local',
      bootstrap: makeRuleset(1, true),
      refreshIntervalMs: 0,
      streaming: true,
      telemetry: false,
      fetch: async (input) => {
        if (String(input).endsWith('/stream')) {
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode(`event: ruleset\ndata: ${JSON.stringify({ ruleset: rs2 })}\n\n`));
              controller.close();
            },
          });
          return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
        }
        return new Response(null, { status: 304 });
      },
    });

    client.start();
    await new Promise((r) => setTimeout(r, 30));
    expect(client.bool('new-nav', true)).toBe(false);
    await client.close();
  });
});

describe('ToggleOpenFeatureProvider & React hooks', () => {
  it('resolves all OpenFeature value types and metadata', async () => {
    const client = createToggleClient({
      bootstrap: makeRuleset(3, true),
      telemetry: false,
    });
    const provider = new ToggleOpenFeatureProvider(client);
    await provider.initialize();

    expect(await provider.resolveBooleanEvaluation('new-nav', false, { targetingKey: 'u1' })).toMatchObject({
      value: true,
      variant: 'on',
      reason: 'STATIC',
    });
    expect((await provider.resolveNumberEvaluation('max-retries', 0, { targetingKey: 'u1' })).value).toBe(5);
    expect((await provider.resolveObjectEvaluation('ui-config', { layout: 'full' }, { targetingKey: 'u1' })).value).toEqual({
      layout: 'compact',
      density: 1,
    });
    expect(await provider.resolveStringEvaluation('missing-flag', 'default-str', { targetingKey: 'u1' })).toMatchObject({
      value: 'default-str',
      reason: 'ERROR',
      errorCode: 'FLAG_NOT_FOUND',
    });
    await provider.onClose();
  });

  it('renders React components via ToggleProvider + useFlag + useFlagDetail', () => {
    const client = createToggleClient({
      bootstrap: makeRuleset(5, true),
      telemetry: false,
      context: { key: 'u-react' },
    });

    function Sample() {
      const enabled = useFlag('new-nav', false);
      const retries = useFlagDetail('max-retries', 1);
      return (
        <div>
          {String(enabled)}:{retries.value}:{retries.reason}
        </div>
      );
    }

    const html = renderToString(
      <ToggleProvider client={client}>
        <Sample />
      </ToggleProvider>,
    );
    expect(html).toContain('true');
    expect(html).toContain('5');
    expect(html).toContain('FALLTHROUGH');
  });
});
