import type { RulesetV1 } from '@x1991/toggle-engine';

/**
 * Interactive demonstration dataset for `/demo`.
 * Strictly demonstration data — clearly labelled in the UI as such.
 */
export const DEMO_RULESET: RulesetV1 = {
  schema: 'toggle.ruleset/v1',
  projectKey: 'storefront-demo',
  environmentKey: 'production',
  version: 42,
  generatedAt: '2026-12-05T12:00:00.000Z',
  segments: {
    'beta-testers': {
      key: 'beta-testers',
      includedKeys: ['usr_ada_101', 'usr_milo_204'],
      excludedKeys: ['usr_legacy_999'],
      rules: [
        {
          id: 'seg-staff',
          clauses: [{ attribute: 'email', operator: 'ends_with', values: ['@x1991labs.com'] }],
        },
      ],
      version: 3,
    },
  },
  flags: {
    'one-click-checkout': {
      key: 'one-click-checkout',
      valueType: 'boolean',
      enabled: true,
      offVariation: 'off',
      defaultServe: {
        kind: 'rollout',
        bucketBy: 'key',
        weights: [
          { variation: 'on', weight: 25_000 },
          { variation: 'off', weight: 75_000 },
        ],
      },
      variations: [
        { key: 'on', value: true, name: 'Enabled' },
        { key: 'off', value: false, name: 'Control' },
      ],
      targets: {
        on: ['usr_vip_001'],
      },
      rules: [
        {
          id: 'rule-beta-segment',
          description: 'Serve beta testers unconditionally',
          clauses: [{ attribute: '', operator: 'segment_match', values: ['beta-testers'] }],
          serve: { kind: 'variation', variation: 'on' },
        },
        {
          id: 'rule-pro-eu',
          description: 'Pro plans on app >= 2.2.0',
          clauses: [
            { attribute: 'plan', operator: 'in', values: ['pro', 'team'] },
            { attribute: 'appVersion', operator: 'semver_gte', values: ['2.2.0'] },
          ],
          serve: { kind: 'variation', variation: 'on' },
        },
      ],
      prerequisites: [],
      salt: 'demo-checkout-v1',
      version: 14,
      clientSideAvailable: true,
    },
    'checkout-cta-copy': {
      key: 'checkout-cta-copy',
      valueType: 'string',
      enabled: true,
      offVariation: 'standard',
      defaultServe: {
        kind: 'rollout',
        bucketBy: 'key',
        weights: [
          { variation: 'standard', weight: 50_000 },
          { variation: 'express', weight: 50_000 },
        ],
      },
      variations: [
        { key: 'standard', value: 'Continue to payment', name: 'Standard' },
        { key: 'express', value: 'Complete order', name: 'Concise' },
      ],
      targets: {},
      rules: [],
      prerequisites: [{ flagKey: 'one-click-checkout', variation: 'on' }],
      salt: 'demo-cta-v2',
      version: 6,
      clientSideAvailable: true,
    },
    'rate-limit-tier': {
      key: 'rate-limit-tier',
      valueType: 'number',
      enabled: true,
      offVariation: 'default',
      defaultServe: { kind: 'variation', variation: 'default' },
      variations: [
        { key: 'default', value: 60, name: 'Standard (60 rpm)' },
        { key: 'elevated', value: 600, name: 'Elevated (600 rpm)' },
      ],
      targets: {},
      rules: [
        {
          id: 'rule-paid-tier',
          clauses: [{ attribute: 'plan', operator: 'in', values: ['pro', 'team'] }],
          serve: { kind: 'variation', variation: 'elevated' },
        },
      ],
      prerequisites: [],
      salt: 'demo-rate-v1',
      version: 2,
      clientSideAvailable: false,
    },
  },
};
