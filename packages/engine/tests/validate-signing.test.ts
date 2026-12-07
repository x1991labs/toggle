import { describe, expect, it } from 'vitest';
import {
  computeRulesetEtag,
  detectPrerequisiteCycles,
  filterRulesetForClient,
  formatSignatureHeader,
  generateSigningKeyPair,
  parseSignatureHeader,
  signingKeyId,
  signRulesetEd25519,
  validateFlagConfig,
  validateRuleset,
  verifyRulesetEd25519,
} from '../src/index.ts';
import type { RulesetV1 } from '../src/types.ts';

const baseRuleset = (): RulesetV1 => ({
  schema: 'toggle.ruleset/v1',
  projectKey: 'app',
  environmentKey: 'prod',
  version: 5,
  generatedAt: '2026-12-05T01:00:00.000Z',
  segments: {},
  flags: {
    'server-secret-flag': {
      key: 'server-secret-flag',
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
      salt: 's1',
      version: 1,
      clientSideAvailable: false,
    },
    'public-ui-flag': {
      key: 'public-ui-flag',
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
      salt: 's2',
      version: 2,
      clientSideAvailable: true,
    },
  },
});

describe('validateFlagConfig & validateRuleset', () => {
  it('accepts valid configurations and rejects invalid rollout sums or cycles', () => {
    const rs = baseRuleset();
    expect(validateRuleset(rs)).toEqual([]);

    const badRollout = validateFlagConfig({
      key: 'bad-rollout',
      valueType: 'boolean',
      variations: [
        { key: 'on', value: true },
        { key: 'off', value: false },
      ],
      offVariation: 'off',
      defaultServe: {
        kind: 'rollout',
        weights: [
          { variation: 'on', weight: 50_000 },
          { variation: 'off', weight: 40_000 },
        ],
      },
      targets: {},
      rules: [],
      prerequisites: [],
    });
    expect(badRollout.some((i) => i.message.includes('100000'))).toBe(true);

    const cycles = detectPrerequisiteCycles({
      a: { key: 'a', prerequisites: [{ flagKey: 'b', variation: 'on' }] },
      b: { key: 'b', prerequisites: [{ flagKey: 'a', variation: 'on' }] },
    });
    expect(cycles.length).toBeGreaterThan(0);
  });
});

describe('signing, ETag, and client-side filtering', () => {
  it('computes identical ETag regardless of property order and detects tampering', async () => {
    const rsA = baseRuleset();
    const rsB: RulesetV1 = {
      generatedAt: rsA.generatedAt,
      version: rsA.version,
      environmentKey: rsA.environmentKey,
      projectKey: rsA.projectKey,
      schema: rsA.schema,
      flags: {
        'public-ui-flag': rsA.flags['public-ui-flag']!,
        'server-secret-flag': rsA.flags['server-secret-flag']!,
      },
      segments: {},
    };

    expect(await computeRulesetEtag(rsA)).toBe(await computeRulesetEtag(rsB));

    const keys = await generateSigningKeyPair();
    const sig = await signRulesetEd25519(rsA, keys.privateKey);
    expect(await verifyRulesetEd25519(rsB, sig, keys.publicKey)).toBe(true);

    rsB.version = 999;
    expect(await verifyRulesetEd25519(rsB, sig, keys.publicKey)).toBe(false);
  });

  it('signs with Ed25519 per key pair and refuses other keys, malformed input and HMAC hex', async () => {
    const rs = baseRuleset();
    const a = await generateSigningKeyPair();
    const b = await generateSigningKeyPair();
    expect(a.publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 raw bytes, unpadded base64url
    expect(a.keyId).toBe(await signingKeyId(a.publicKey));
    expect(a.keyId).toMatch(/^ed25519-[0-9a-f]{16}$/);
    expect(a.keyId).not.toBe(b.keyId);

    const sig = await signRulesetEd25519(rs, a.privateKey);
    const header = formatSignatureHeader(sig);
    expect(header.startsWith('ed25519=')).toBe(true);
    expect(parseSignatureHeader(header)).toEqual({ algorithm: 'ed25519', signature: sig });
    expect(await verifyRulesetEd25519(rs, header, a.publicKey)).toBe(true);
    expect(await verifyRulesetEd25519(rs, sig, b.publicKey)).toBe(false);
    expect(await verifyRulesetEd25519(rs, 'not-a-signature', a.publicKey)).toBe(false);
    expect(await verifyRulesetEd25519(rs, sig, 'bad-key')).toBe(false);
    // The retired HMAC header format is not accepted as a signature.
    expect(parseSignatureHeader('a'.repeat(64))).toBeNull();
    expect(parseSignatureHeader('hmac-sha256=abc')).toBeNull();
  });

  it('strips non-client flags and unreferenced segments in filterRulesetForClient', () => {
    const rs = baseRuleset();
    rs.segments = {
      'client-seg': { key: 'client-seg', includedKeys: ['u1'], excludedKeys: [], rules: [], version: 1 },
      'server-only-seg': { key: 'server-only-seg', includedKeys: ['u2'], excludedKeys: [], rules: [], version: 1 },
    };
    rs.flags['public-ui-flag']!.rules = [
      {
        id: 'r1',
        clauses: [{ attribute: '', operator: 'segment_match', values: ['client-seg'] }],
        serve: { kind: 'variation', variation: 'on' },
      },
    ];
    rs.flags['server-secret-flag']!.rules = [
      {
        id: 'r2',
        clauses: [{ attribute: '', operator: 'segment_match', values: ['server-only-seg'] }],
        serve: { kind: 'variation', variation: 'on' },
      },
    ];
    const client = filterRulesetForClient(rs);
    expect(Object.keys(client.flags)).toEqual(['public-ui-flag']);
    expect(client.flags['server-secret-flag']).toBeUndefined();
    expect(Object.keys(client.segments)).toEqual(['client-seg']);
    expect(client.segments['server-only-seg']).toBeUndefined();
  });

  it('keeps segments that client segments reference, so client and server agree', () => {
    const rs = baseRuleset();
    rs.segments = {
      outer: {
        key: 'outer',
        includedKeys: [],
        excludedKeys: [],
        rules: [{ id: 's1', clauses: [{ attribute: '', operator: 'segment_match', values: ['inner'] }] }],
        version: 1,
      },
      inner: { key: 'inner', includedKeys: ['u1'], excludedKeys: [], rules: [], version: 1 },
      unrelated: { key: 'unrelated', includedKeys: ['u2'], excludedKeys: [], rules: [], version: 1 },
    };
    rs.flags['public-ui-flag']!.rules = [
      {
        id: 'r1',
        clauses: [{ attribute: '', operator: 'segment_match', values: ['outer'] }],
        serve: { kind: 'variation', variation: 'off' },
      },
    ];
    expect(Object.keys(filterRulesetForClient(rs).segments).sort()).toEqual(['inner', 'outer']);
  });
});
