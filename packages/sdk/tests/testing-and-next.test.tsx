import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { ToggleOpenFeatureProvider } from '../src/openfeature.ts';
import { ToggleProvider, useFlag, useFlagDetail } from '../src/react.tsx';
import { createTestClient } from '../src/testing.ts';
import { getToggleSnapshot, ToggleNextProvider } from '../src/next.ts';
import { boolFlag, jsonResponse, makeRuleset, signedHeaders, testKeys } from './helpers.ts';

describe('createTestClient', () => {
  it('serves fixed values synchronously with the client API', async () => {
    const client = createTestClient({
      flags: { 'new-checkout': true, 'button-copy': 'Pay now', 'max-items': 5, layout: { dense: true } },
    });
    expect(client.isReady()).toBe(true);
    expect(client.bool('new-checkout', false)).toBe(true);
    expect(client.string('button-copy', 'Continue')).toBe('Pay now');
    expect(client.number('max-items', 1)).toBe(5);
    expect(client.json('layout', { dense: false })).toEqual({ dense: true });
    expect(client.evaluate('new-checkout', false)).toMatchObject({ variation: 'on', reason: 'FALLTHROUGH' });
    // Missing flags and wrong types behave like production.
    expect(client.evaluate('missing', 'x')).toMatchObject({ value: 'x', reason: 'FLAG_NOT_FOUND' });
    expect(client.evaluate('max-items', 'x')).toMatchObject({ value: 'x', reason: 'TYPE_MISMATCH' });
    expect((await client.ready()).status).toBe('ready');
  });

  it('setFlag, setFlags and removeFlag notify listeners', () => {
    const client = createTestClient({ flags: { a: true, b: 1 } });
    const changes: string[][] = [];
    client.on('change', (e) => changes.push(e.flagKeys));
    client.setFlag('a', false);
    expect(client.bool('a', true)).toBe(false);
    client.setFlags({ b: 2, c: 'new' });
    expect(client.number('b', 0)).toBe(2);
    expect(client.string('c', '')).toBe('new');
    client.removeFlag('a');
    expect(client.evaluate('a', true).reason).toBe('FLAG_NOT_FOUND');
    expect(changes).toEqual([['a'], expect.arrayContaining(['b', 'c']), ['a']]);
  });

  it('pins detail fields for code that reads reasons, and works with OpenFeature', async () => {
    const client = createTestClient({
      flags: { checkout: 'treatment' },
      details: { checkout: { variation: 'treatment-b', reason: 'RULE_MATCH', ruleId: 'beta', bucket: 120 } },
    });
    expect(client.evaluate('checkout', 'control')).toMatchObject({
      value: 'treatment',
      variation: 'treatment-b',
      reason: 'RULE_MATCH',
      ruleId: 'beta',
      bucket: 120,
    });
    expect(client.allFlags().checkout).toMatchObject({ reason: 'RULE_MATCH' });
    const provider = new ToggleOpenFeatureProvider(client);
    await provider.initialize();
    expect(await provider.resolveStringEvaluation('checkout', 'control')).toMatchObject({
      value: 'treatment',
      variant: 'treatment-b',
      reason: 'SPLIT',
    });
  });

  it('works with ToggleProvider and re-renders after setFlag', () => {
    const client = createTestClient({ flags: { 'new-nav': true } });
    function Nav() {
      const on = useFlag('new-nav', false);
      const detail = useFlagDetail('new-nav', false);
      return <span>{`${on ? 'new' : 'old'}:${detail.reason}`}</span>;
    }
    const render = () =>
      renderToString(
        <ToggleProvider client={client}>
          <Nav />
        </ToggleProvider>,
      );
    expect(render()).toContain('new:FALLTHROUGH');
    client.setFlag('new-nav', false);
    expect(render()).toContain('old:FALLTHROUGH');
  });
});

const serverRuleset = () =>
  makeRuleset(3, true, {
    'server-only': boolFlag('server-only', { clientSideAvailable: false }),
  });

describe('getToggleSnapshot', () => {
  it('returns a client-safe ruleset by default, even with a server key', async () => {
    const seen: Array<{ url: string; auth: string | null; next: unknown }> = [];
    const snapshot = await getToggleSnapshot({
      sdkKey: 'tgl_srv_next',
      baseUrl: 'https://toggle.local/',
      fetchInit: { next: { revalidate: 5 } },
      fetch: async (input, init) => {
        seen.push({
          url: String(input),
          auth: new Headers(init?.headers).get('authorization'),
          next: (init as { next?: unknown }).next,
        });
        return jsonResponse(serverRuleset());
      },
    });
    expect(seen).toEqual([{ url: 'https://toggle.local/api/v1/sdk/ruleset', auth: 'Bearer tgl_srv_next', next: { revalidate: 5 } }]);
    expect(Object.keys(snapshot?.flags ?? {})).toEqual(['new-nav']);

    const full = await getToggleSnapshot({
      sdkKey: 'tgl_srv_next',
      clientSide: false,
      fetch: async () => jsonResponse(serverRuleset()),
    });
    expect(Object.keys(full?.flags ?? {}).sort()).toEqual(['new-nav', 'server-only']);
  });

  it('returns null and reports the error when Toggle is unreachable, rejects the key, or is too slow', async () => {
    const errors: string[] = [];
    const onError = (e: Error) => errors.push(e.message);
    expect(
      await getToggleSnapshot({ sdkKey: 'tgl_cli_x', onError, fetch: async () => Promise.reject(new TypeError('down')) }),
    ).toBeNull();
    expect(await getToggleSnapshot({ sdkKey: 'tgl_cli_x', onError, fetch: async () => new Response(null, { status: 401 }) })).toBeNull();
    expect(
      await getToggleSnapshot({
        sdkKey: 'tgl_cli_x',
        onError,
        timeoutMs: 10,
        fetch: (_input, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          }),
      }),
    ).toBeNull();
    expect(errors).toEqual(['down', expect.stringContaining('SDK key rejected (401)'), expect.stringContaining('within 10 ms')]);
  });

  it('verifies the signature when given the public key', async () => {
    const keys = await testKeys();
    const rs = serverRuleset();
    const ok = await getToggleSnapshot({
      sdkKey: 'tgl_cli_x',
      signingPublicKey: keys.publicKey,
      fetch: async () => jsonResponse(rs, { headers: await signedHeaders(rs, keys) }),
    });
    expect(ok?.version).toBe(3);
    const tampered = await getToggleSnapshot({
      sdkKey: 'tgl_cli_x',
      signingPublicKey: keys.publicKey,
      fetch: async () => jsonResponse({ ...rs, version: 4 }, { headers: await signedHeaders(rs, keys) }),
    });
    expect(tampered).toBeNull();
  });
});

describe('ToggleNextProvider', () => {
  it('renders from the bootstrap on the server without network', () => {
    const html = renderToString(
      <ToggleNextProvider
        sdkKey="tgl_cli_next"
        baseUrl="https://unreachable.invalid"
        bootstrap={makeRuleset(1, true)}
        context={{ key: 'u1' }}
      >
        <Flag />
      </ToggleNextProvider>,
    );
    expect(html).toContain('flag-on');
  });

  it('refuses a server key, which would be sent to the browser', () => {
    expect(() =>
      renderToString(
        <ToggleNextProvider sdkKey="tgl_srv_secret" bootstrap={null}>
          <Flag />
        </ToggleNextProvider>,
      ),
    ).toThrow(/client SDK key/);
  });
});

function Flag() {
  return <span>{useFlag('new-nav', false) ? 'flag-on' : 'flag-off'}</span>;
}
