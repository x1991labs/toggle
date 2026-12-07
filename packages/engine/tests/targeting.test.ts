import { describe, expect, it } from 'vitest';
import { computeBucket } from '../src/hash.ts';
import { evaluateFlag } from '../src/evaluate.ts';
import type { CompiledFlag, JsonValue, RulesetV1 } from '../src/types.ts';

function flag(overrides: Partial<CompiledFlag> = {}): CompiledFlag {
  return {
    key: 'org-rollout',
    valueType: 'boolean',
    enabled: true,
    offVariation: 'off',
    defaultServe: { kind: 'variation', variation: 'off' },
    variations: [
      { key: 'on', value: true },
      { key: 'off', value: false },
    ],
    targets: {},
    rules: [],
    prerequisites: [],
    salt: 'salt-1',
    version: 3,
    clientSideAvailable: true,
    ...overrides,
  };
}

function ruleset(f: CompiledFlag, segments: RulesetV1['segments'] = {}): RulesetV1 {
  return {
    schema: 'toggle.ruleset/v1',
    projectKey: 'p',
    environmentKey: 'production',
    version: 1,
    generatedAt: '2026-12-06T00:00:00.000Z',
    flags: { [f.key]: f },
    segments,
  };
}

const allOnByOrg = { kind: 'rollout' as const, bucketBy: 'orgId', weights: [{ variation: 'on', weight: 100_000 }] };
const halfByOrg = {
  kind: 'rollout' as const,
  bucketBy: 'orgId',
  weights: [
    { variation: 'on', weight: 50_000 },
    { variation: 'off', weight: 50_000 },
  ],
};

describe('rollouts with bucketBy', () => {
  it('buckets every member of an organisation together', () => {
    const rs = ruleset(flag({ defaultServe: halfByOrg }));
    const values = new Set(
      ['u1', 'u2', 'u3', 'u4', 'u5', 'u6'].map(
        (key) => evaluateFlag(rs, 'org-rollout', { key, attributes: { orgId: 'acme' } }, false).value,
      ),
    );
    expect(values.size).toBe(1);
    const detail = evaluateFlag(rs, 'org-rollout', { key: 'u1', attributes: { orgId: 'acme' } }, false);
    expect(detail.bucket).toBe(computeBucket('org-rollout', 'salt-1', 'acme'));
    expect(detail.errorCode).toBeUndefined();
  });

  it('serves the off variation with BUCKET_BY_MISSING when the default rollout cannot bucket', () => {
    const rs = ruleset(flag({ defaultServe: allOnByOrg }));
    const cases: Array<Record<string, JsonValue> | undefined> = [undefined, {}, { orgId: null }, { orgId: '' }, { orgId: { id: 1 } }, { orgId: [1] }];
    for (const attributes of cases) {
      expect(evaluateFlag(rs, 'org-rollout', { key: 'u1', ...(attributes ? { attributes } : {}) }, true)).toMatchObject({
        value: false,
        variation: 'off',
        reason: 'FALLTHROUGH',
        errorCode: 'BUCKET_BY_MISSING',
      });
    }
    // Numbers and booleans are usable bucketing values.
    expect(evaluateFlag(rs, 'org-rollout', { key: 'u1', attributes: { orgId: 42 } }, false).value).toBe(true);
    expect(evaluateFlag(rs, 'org-rollout', { key: 'u1', attributes: { orgId: true } }, false).value).toBe(true);
  });

  it('skips a rollout rule the context cannot be bucketed for and keeps evaluating', () => {
    const rs = ruleset(
      flag({
        rules: [
          { id: 'by-org', clauses: [{ attribute: 'plan', operator: 'eq', values: ['pro'] }], serve: allOnByOrg },
          {
            id: 'pro-fixed',
            clauses: [{ attribute: 'plan', operator: 'eq', values: ['pro'] }],
            serve: { kind: 'variation', variation: 'off' },
          },
        ],
        defaultServe: { kind: 'variation', variation: 'on' },
      }),
    );
    expect(evaluateFlag(rs, 'org-rollout', { key: 'u1', attributes: { plan: 'pro', orgId: 'acme' } }, false)).toMatchObject({
      value: true,
      ruleId: 'by-org',
    });
    const missing = evaluateFlag(rs, 'org-rollout', { key: 'u1', attributes: { plan: 'pro' } }, true);
    expect(missing).toMatchObject({ value: false, reason: 'RULE_MATCH', ruleId: 'pro-fixed' });
    expect(missing.errorCode).toBeUndefined();
  });

  it('leaves rollouts by the context key unchanged', () => {
    const rs = ruleset(flag({ defaultServe: { kind: 'rollout', weights: halfByOrg.weights } }));
    const detail = evaluateFlag(rs, 'org-rollout', { key: 'user_123' }, false);
    expect(detail.bucket).toBe(computeBucket('org-rollout', 'salt-1', 'user_123'));
    expect(detail.errorCode).toBeUndefined();
  });
});

describe('kind-aware targets', () => {
  it('matches plain entries for any kind and qualified entries only for that kind', () => {
    const rs = ruleset(flag({ targets: { on: ['plain-key', 'organization:acme', 'user:ada'] } }));
    const ev = (key: string, kind?: string) =>
      evaluateFlag(rs, 'org-rollout', { key, ...(kind ? { kind } : {}) }, false).reason;
    expect(ev('plain-key')).toBe('TARGET_MATCH');
    expect(ev('plain-key', 'organization')).toBe('TARGET_MATCH');
    expect(ev('acme', 'organization')).toBe('TARGET_MATCH');
    expect(ev('acme')).toBe('FALLTHROUGH'); // a user called "acme" is not the organisation
    expect(ev('acme', 'device')).toBe('FALLTHROUGH');
    expect(ev('ada')).toBe('TARGET_MATCH'); // kind defaults to "user"
    expect(ev('ada', 'organization')).toBe('FALLTHROUGH');
  });

  it('keeps matching existing keys that contain a colon', () => {
    const rs = ruleset(flag({ targets: { on: ['tenant:42'] } }));
    expect(evaluateFlag(rs, 'org-rollout', { key: 'tenant:42' }, false).reason).toBe('TARGET_MATCH');
    expect(evaluateFlag(rs, 'org-rollout', { key: '42', kind: 'tenant' }, false).reason).toBe('TARGET_MATCH');
  });

  it('applies to segment included and excluded keys', () => {
    const rs = ruleset(
      flag({
        rules: [
          {
            id: 'seg',
            clauses: [{ attribute: '', operator: 'segment_match', values: ['beta'] }],
            serve: { kind: 'variation', variation: 'on' },
          },
        ],
      }),
      {
        beta: {
          key: 'beta',
          includedKeys: ['organization:acme'],
          excludedKeys: ['organization:blocked'],
          rules: [{ id: 'all-orgs', clauses: [{ attribute: 'kind', operator: 'eq', values: ['organization'] }] }],
          version: 1,
        },
      },
    );
    const value = (key: string, kind?: string) =>
      evaluateFlag(rs, 'org-rollout', { key, ...(kind ? { kind } : {}) }, false).value;
    expect(value('acme', 'organization')).toBe(true);
    expect(value('acme')).toBe(false);
    expect(value('blocked', 'organization')).toBe(false);
    expect(value('other', 'organization')).toBe(true);
  });
});
