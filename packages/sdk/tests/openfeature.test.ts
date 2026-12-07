import { describe, expect, it } from 'vitest';
import { createToggleClient } from '../src/client.ts';
import { PROVIDER_CONFIGURATION_CHANGED, ToggleOpenFeatureProvider } from '../src/openfeature.ts';
import { boolFlag, makeRuleset } from './helpers.ts';

const fullRollout = { kind: 'rollout' as const, weights: [{ variation: 'on', weight: 100_000 }] };

function reasonsRuleset(version = 1) {
  return makeRuleset(version, true, {
    'static-flag': boolFlag('static-flag'),
    'default-flag': boolFlag('default-flag', {
      rules: [
        {
          id: 'r1',
          clauses: [{ attribute: 'plan', operator: 'in', values: ['enterprise'] }],
          serve: { kind: 'variation', variation: 'off' },
        },
      ],
    }),
    'split-flag': boolFlag('split-flag', { defaultServe: fullRollout }),
    'rule-split-flag': boolFlag('rule-split-flag', {
      rules: [{ id: 'r1', clauses: [{ attribute: 'plan', operator: 'in', values: ['pro'] }], serve: fullRollout }],
    }),
    'rule-fixed-flag': boolFlag('rule-fixed-flag', {
      rules: [
        {
          id: 'r1',
          clauses: [{ attribute: 'plan', operator: 'in', values: ['pro'] }],
          serve: { kind: 'variation', variation: 'off' },
        },
      ],
    }),
    'target-flag': boolFlag('target-flag', { targets: { off: ['u1'] } }),
    'broken-flag': boolFlag('broken-flag', { enabled: false, offVariation: 'missing' }),
  });
}

describe('ToggleOpenFeatureProvider reasons', () => {
  it('maps STATIC, DEFAULT, SPLIT and TARGETING_MATCH by how the value was chosen', async () => {
    const provider = new ToggleOpenFeatureProvider(createToggleClient({ bootstrap: reasonsRuleset(), telemetry: false }));
    await provider.initialize();
    const ctx = { targetingKey: 'u1', plan: 'pro' };
    const reason = async (key: string) => (await provider.resolveBooleanEvaluation(key, false, ctx)).reason;

    expect(await reason('static-flag')).toBe('STATIC');
    expect(await reason('default-flag')).toBe('DEFAULT');
    expect(await reason('split-flag')).toBe('SPLIT');
    expect(await reason('rule-split-flag')).toBe('SPLIT');
    expect(await reason('rule-fixed-flag')).toBe('TARGETING_MATCH');
    expect(await reason('target-flag')).toBe('TARGETING_MATCH');
    await provider.onClose();
  });

  it('maps Toggle error codes to OpenFeature error codes', async () => {
    const provider = new ToggleOpenFeatureProvider(createToggleClient({ bootstrap: reasonsRuleset(), telemetry: false }));
    await provider.initialize();
    expect((await provider.resolveBooleanEvaluation('nope', false)).errorCode).toBe('FLAG_NOT_FOUND');
    expect(await provider.resolveStringEvaluation('static-flag', 'x')).toMatchObject({
      value: 'x',
      reason: 'ERROR',
      errorCode: 'TYPE_MISMATCH',
    });
    expect((await provider.resolveBooleanEvaluation('broken-flag', false)).errorCode).toBe('GENERAL');

    const notReady = new ToggleOpenFeatureProvider(createToggleClient({ telemetry: false }));
    expect(await notReady.resolveBooleanEvaluation('static-flag', true)).toMatchObject({
      value: true,
      reason: 'ERROR',
      errorCode: 'PROVIDER_NOT_READY',
    });
    await provider.onClose();
  });
});

describe('ToggleOpenFeatureProvider rollouts by attribute', () => {
  it('serves the off variation as DEFAULT, not an error, when bucketBy is missing', async () => {
    const rs = makeRuleset(1, true, {
      'org-rollout': boolFlag('org-rollout', {
        defaultServe: { kind: 'rollout', bucketBy: 'orgId', weights: [{ variation: 'on', weight: 100_000 }] },
      }),
    });
    const provider = new ToggleOpenFeatureProvider(createToggleClient({ bootstrap: rs, telemetry: false }));
    await provider.initialize();
    expect(await provider.resolveBooleanEvaluation('org-rollout', true, { targetingKey: 'u1' })).toMatchObject({
      value: false,
      variant: 'off',
      reason: 'DEFAULT',
    });
    expect(await provider.resolveBooleanEvaluation('org-rollout', false, { targetingKey: 'u1', orgId: 'acme' })).toMatchObject({
      value: true,
      reason: 'SPLIT',
    });
    await provider.onClose();
  });
});

describe('ToggleOpenFeatureProvider lifecycle', () => {
  it('initialize() throws when the client cannot become ready', async () => {
    const client = createToggleClient({
      sdkKey: 'tgl_srv_bad',
      baseUrl: 'https://toggle.local',
      telemetry: false,
      fetch: async () => new Response(null, { status: 401 }),
    });
    const provider = new ToggleOpenFeatureProvider(client);
    await expect(provider.initialize()).rejects.toThrow('SDK key rejected (401)');
    await provider.onClose();
  });

  it('emits PROVIDER_CONFIGURATION_CHANGED when the ruleset changes', async () => {
    const client = createToggleClient({ bootstrap: reasonsRuleset(1), telemetry: false });
    const provider = new ToggleOpenFeatureProvider(client);
    await provider.initialize();
    const events: Array<{ flagsChanged?: string[] }> = [];
    provider.events.addHandler(PROVIDER_CONFIGURATION_CHANGED, (details) => {
      events.push(details ?? {});
    });

    client.setContext({ key: 'other' }); // context-only change: no event
    expect(events).toHaveLength(0);

    const next = reasonsRuleset(2);
    next.flags['split-flag'] = { ...next.flags['split-flag']!, version: 2 };
    next.flags['static-flag'] = { ...next.flags['static-flag']!, version: 1 };
    client.applyBootstrap(next);
    expect(events).toHaveLength(1);
    expect(events[0]?.flagsChanged).toEqual(expect.arrayContaining(['new-nav', 'split-flag']));
    expect(events[0]?.flagsChanged).not.toContain('static-flag');
    await provider.onClose();
  });
});
