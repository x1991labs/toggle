import { describe, expect, it } from 'vitest';
import { evaluateAll, evaluateFlag } from '../src/evaluate.ts';
import type { RulesetV1 } from '../src/types.ts';

function sampleRuleset(): RulesetV1 {
  return {
    schema: 'toggle.ruleset/v1',
    projectKey: 'default',
    environmentKey: 'production',
    version: 12,
    generatedAt: '2026-12-05T00:00:00.000Z',
    segments: {
      'beta-orgs': {
        key: 'beta-orgs',
        includedKeys: ['user_vip'],
        excludedKeys: ['user_blocked'],
        rules: [
          {
            id: 'seg-r1',
            clauses: [{ attribute: 'plan', operator: 'in', values: ['pro', 'team'] }],
          },
        ],
        version: 2,
      },
    },
    flags: {
      'kill-switched': {
        key: 'kill-switched',
        valueType: 'boolean',
        enabled: false,
        offVariation: 'off',
        defaultServe: { kind: 'variation', variation: 'on' },
        variations: [
          { key: 'on', value: true },
          { key: 'off', value: false },
        ],
        targets: { on: ['user_1'] },
        rules: [],
        prerequisites: [],
        salt: 's1',
        version: 4,
        clientSideAvailable: true,
      },
      'checkout-v2': {
        key: 'checkout-v2',
        valueType: 'boolean',
        enabled: true,
        offVariation: 'off',
        defaultServe: {
          kind: 'rollout',
          weights: [
            { variation: 'on', weight: 50_000 },
            { variation: 'off', weight: 50_000 },
          ],
        },
        variations: [
          { key: 'on', value: true },
          { key: 'off', value: false },
        ],
        targets: {
          on: ['user_explicit_on'],
          off: ['user_explicit_off'],
        },
        rules: [
          {
            id: 'rule-beta',
            clauses: [{ attribute: '', operator: 'segment_match', values: ['beta-orgs'] }],
            serve: { kind: 'variation', variation: 'on' },
          },
          {
            id: 'rule-semver',
            clauses: [
              { attribute: 'appVersion', operator: 'semver_gte', values: ['2.4.0'] },
              { attribute: 'email', operator: 'ends_with', values: ['@x1991labs.com'] },
            ],
            serve: { kind: 'variation', variation: 'on' },
          },
        ],
        prerequisites: [{ flagKey: 'billing-ready', variation: 'on' }],
        salt: 'checkout-salt',
        version: 7,
        clientSideAvailable: true,
      },
      'billing-ready': {
        key: 'billing-ready',
        valueType: 'boolean',
        enabled: true,
        offVariation: 'off',
        defaultServe: { kind: 'variation', variation: 'on' },
        variations: [
          { key: 'on', value: true },
          { key: 'off', value: false },
        ],
        targets: {},
        rules: [],
        prerequisites: [],
        salt: 'bill-salt',
        version: 1,
        clientSideAvailable: false,
      },
      'banner-copy': {
        key: 'banner-copy',
        valueType: 'string',
        enabled: true,
        offVariation: 'default',
        defaultServe: { kind: 'variation', variation: 'default' },
        variations: [
          { key: 'default', value: 'Standard checkout' },
          { key: 'promo', value: 'Fast checkout' },
        ],
        targets: {},
        rules: [
          {
            id: 'r-num',
            clauses: [
              { attribute: 'seats', operator: 'gte', values: [5] },
              { attribute: 'org.tier', operator: 'eq', values: ['enterprise'] },
              { attribute: 'disabled', operator: 'exists', values: [], negate: true },
            ],
            serve: { kind: 'variation', variation: 'promo' },
          },
        ],
        prerequisites: [],
        salt: 'copy-salt',
        version: 3,
        clientSideAvailable: true,
      },
    },
  };
}

describe('evaluateFlag', () => {
  it('returns OFF when enabled is false, even if explicit targets exist', () => {
    const res = evaluateFlag(sampleRuleset(), 'kill-switched', { key: 'user_1' }, true);
    expect(res).toMatchObject({
      key: 'kill-switched',
      value: false,
      variation: 'off',
      reason: 'OFF',
      flagVersion: 4,
    });
  });

  it('respects explicit target overrides before rules', () => {
    const rs = sampleRuleset();
    const on = evaluateFlag(rs, 'checkout-v2', { key: 'user_explicit_on' }, false);
    expect(on).toMatchObject({ value: true, variation: 'on', reason: 'TARGET_MATCH' });

    const off = evaluateFlag(rs, 'checkout-v2', { key: 'user_explicit_off', attributes: { plan: 'pro' } }, true);
    expect(off).toMatchObject({ value: false, variation: 'off', reason: 'TARGET_MATCH' });
  });

  it('evaluates segments with includedKeys, excludedKeys, and segment rules', () => {
    const rs = sampleRuleset();
    expect(evaluateFlag(rs, 'checkout-v2', { key: 'user_vip' }, false)).toMatchObject({
      value: true,
      reason: 'RULE_MATCH',
      ruleId: 'rule-beta',
    });

    // Excluded beats segment rule match
    const blocked = evaluateFlag(rs, 'checkout-v2', { key: 'user_blocked', attributes: { plan: 'pro' } }, false);
    expect(blocked.reason).toBe('FALLTHROUGH');

    const proUser = evaluateFlag(rs, 'checkout-v2', { key: 'user_pro', attributes: { plan: 'pro' } }, false);
    expect(proUser).toMatchObject({ value: true, reason: 'RULE_MATCH', ruleId: 'rule-beta' });
  });

  it('evaluates semver, dotted nested attributes, numeric, and negated exists clauses', () => {
    const rs = sampleRuleset();
    expect(
      evaluateFlag(
        rs,
        'checkout-v2',
        { key: 'u1', attributes: { appVersion: '2.4.0-rc.1', email: 'ada@x1991labs.com' } },
        false,
      ).reason,
    ).toBe('FALLTHROUGH'); // 2.4.0-rc.1 < 2.4.0

    expect(
      evaluateFlag(
        rs,
        'checkout-v2',
        { key: 'u1', attributes: { appVersion: '2.10.0', email: 'ada@x1991labs.com' } },
        false,
      ),
    ).toMatchObject({ value: true, reason: 'RULE_MATCH', ruleId: 'rule-semver' });

    expect(
      evaluateFlag(
        rs,
        'banner-copy',
        { key: 'u2', attributes: { seats: 8, org: { tier: 'enterprise' } } },
        'fallback',
      ),
    ).toMatchObject({ value: 'Fast checkout', variation: 'promo', reason: 'RULE_MATCH', ruleId: 'r-num' });
  });

  it('fails closed to offVariation when prerequisite is disabled or wrong variation', () => {
    const rs = sampleRuleset();
    rs.flags['billing-ready']!.enabled = false;
    const res = evaluateFlag(rs, 'checkout-v2', { key: 'user_explicit_on' }, false);
    expect(res).toMatchObject({ value: false, variation: 'off', reason: 'PREREQUISITE_FAILED' });
  });

  it('detects prerequisite cycles at runtime without infinite recursion', () => {
    const rs = sampleRuleset();
    rs.flags['billing-ready']!.prerequisites = [{ flagKey: 'checkout-v2', variation: 'on' }];
    const res = evaluateFlag(rs, 'checkout-v2', { key: 'user_1' }, false);
    expect(res).toMatchObject({ value: false, reason: 'ERROR', errorCode: 'PREREQUISITE_CYCLE' });
  });

  it('handles missing flags, missing rulesets, and type mismatches safely', () => {
    expect(evaluateFlag(null, 'any', { key: 'u' }, 'def')).toMatchObject({
      value: 'def',
      reason: 'ERROR',
      errorCode: 'RULESET_NOT_READY',
    });

    const rs = sampleRuleset();
    expect(evaluateFlag(rs, 'does-not-exist', { key: 'u' }, 42)).toMatchObject({
      value: 42,
      reason: 'FLAG_NOT_FOUND',
    });

    // Requesting boolean flag with a string default returns TYPE_MISMATCH + default
    expect(evaluateFlag(rs, 'billing-ready', { key: 'u' }, 'not-a-bool')).toMatchObject({
      value: 'not-a-bool',
      reason: 'TYPE_MISMATCH',
    });
  });

  it('treats inherited object names such as "constructor" as missing keys', () => {
    const rs = sampleRuleset();
    for (const key of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(evaluateFlag(rs, key, { key: 'u' }, 'def')).toMatchObject({ value: 'def', reason: 'FLAG_NOT_FOUND' });
    }
    rs.flags['checkout-v2']!.prerequisites = [{ flagKey: 'constructor', variation: 'on' }];
    expect(evaluateFlag(rs, 'checkout-v2', { key: 'user_1' }, false)).toMatchObject({ reason: 'PREREQUISITE_FAILED' });
  });

  it('evaluates all flags deterministically via evaluateAll', () => {
    const all = evaluateAll(sampleRuleset(), { key: 'user_vip' });
    expect(Object.keys(all)).toEqual(['kill-switched', 'checkout-v2', 'billing-ready', 'banner-copy']);
    expect(all['checkout-v2']?.value).toBe(true);
    expect(all['kill-switched']?.value).toBe(false);
  });
});
