#!/usr/bin/env node
// Generates sdks/python/tests/vectors.json from the built TypeScript engine.
//
//   npm run build -w @x1991/toggle-engine   (if packages/engine/dist is stale)
//   node sdks/python/scripts/generate_vectors.mjs
//
// Every expected value comes from @x1991/toggle-engine itself; the Python test suite
// must reproduce all of them. The output is deterministic: a fixed PRNG seed and a
// fixed Ed25519 test key, so re-running it only changes the file when the engine does.

import { createPrivateKey, createPublicKey, sign as nodeSign, verify as nodeVerify } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const engine = await import(resolve(here, '../../../packages/engine/dist/index.js'));
const {
  base64UrlEncode,
  canonicalJson,
  compareSemver,
  computeBucket,
  computeRulesetEtag,
  evaluateAll,
  evaluateFlag,
  formatSignatureHeader,
  murmur3_32,
  parseSemver,
  signingKeyId,
  signRulesetEd25519,
  verifyRulesetEd25519,
} = engine;

// ---------------------------------------------------------------------------
// Seeded PRNG (mulberry32)
// ---------------------------------------------------------------------------

let state = 0x1991_7067;
function rand() {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const int = (n) => Math.floor(rand() * n);
const pick = (arr) => arr[int(arr.length)];
const chance = (p) => rand() < p;
const sample = (arr, n) => {
  const copy = [...arr];
  const out = [];
  while (out.length < n && copy.length) out.push(copy.splice(int(copy.length), 1)[0]);
  return out;
};

// ---------------------------------------------------------------------------
// Hash, number formatting and semver vectors
// ---------------------------------------------------------------------------

const hashInputs = [
  '',
  'a',
  'ab',
  'abc',
  'abcd',
  'hello',
  'The quick brown fox jumps over the lazy dog',
  'new-checkout:salt-v1:user_123',
  'üñîçødé',
  'user:üñîçødé:42',
  '日本語のキー',
  'emoji \u{1F600}\u{1F680} keys',
  'mixed é中\u{1F44D}x',
  'lone high \ud800 surrogate',
  'lone low \udc00 surrogate',
  'tab\tnewline\nnull\u0000',
  'x'.repeat(1000),
  'abé'.repeat(777),
  '\u{1F600}'.repeat(301),
];
for (let i = 0; i < 40; i++) {
  const len = int(80);
  let s = '';
  for (let j = 0; j < len; j++) {
    const r = rand();
    if (r < 0.6) s += String.fromCharCode(32 + int(95));
    else if (r < 0.8) s += String.fromCharCode(0xa0 + int(0x700));
    else if (r < 0.95) s += String.fromCharCode(0x4e00 + int(0x5000));
    else s += String.fromCodePoint(0x1f300 + int(0x300));
  }
  hashInputs.push(s);
}
const murmur = [];
for (const input of hashInputs) {
  for (const seed of [0, 1, 0x9747b28c]) murmur.push({ input, seed, hash: murmur3_32(input, seed) });
}

const buckets = [];
for (let i = 0; i < 60; i++) {
  const flagKey = pick(['new-checkout', 'org-rollout', 'beta', 'k'.repeat(64), 'ünï']);
  const salt = pick(['salt-1', 'env-prod-salt', '', 'sälz']);
  const bucketKey = pick([`user_${i}`, `${i}`, 'acme', '\u{1F600}', `org:${i}`, '']);
  buckets.push({ flagKey, salt, bucketKey, bucket: computeBucket(flagKey, salt, bucketKey) });
}

const numbers = [
  0, -0, 1, -1, 0.1, 0.2, 0.1 + 0.2, 1 / 3, 123.456, 1e21, 1e20, 123456789012345680000, 1.5e-7, 1e-6, 1e-7,
  0.000001234, 5e-324, 1.7976931348623157e308, 2 ** 53, 2 ** 53 + 2, -1e21, 1e100, 4.35, 100, 1234.5e10,
  99999999999999999999, 0.5, 25, 1e300 * 10, -(1e300 * 10),
];
for (let i = 0; i < 40; i++) numbers.push((rand() - 0.5) * 10 ** (int(50) - 25));
const numberStrings = numbers.map((n) => ({ n: Number.isFinite(n) ? n : null, isInf: !Number.isFinite(n) ? Math.sign(n) : 0, s: String(n) }));

const semverStrings = [
  '1.0.0', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11',
  '1.0.0-rc.1', '1.0.0+build.5', 'v1.0.0', ' 1.0.0 ', ' 1.2.3﻿', '2.0.0', '2.1.0', '2.1.1', '01.0.0',
  '1.0', '1.0.0-', '1.0.0-01', '10.20.30', '1.2.3-0', '1.2.3-0a', '1.2.3-a-b', '1.2.3\n', 'x.y.z',
  '١.0.0', '99999999999999999999.0.0', '99999999999999999998.0.0', '1.0.0-99999999999999999999',
  '1.0.0-99999999999999999998',
];
const semver = [];
for (const a of semverStrings) {
  const pa = parseSemver(a);
  for (const b of semverStrings) {
    const pb = parseSemver(b);
    semver.push({ a, b, cmp: pa && pb ? compareSemver(pa, pb) : null });
  }
}

// ---------------------------------------------------------------------------
// Rulesets
// ---------------------------------------------------------------------------

const ALL_OPERATORS = [
  'eq', 'neq', 'in', 'not_in', 'contains', 'starts_with', 'ends_with', 'gt', 'gte', 'lt', 'lte',
  'semver_eq', 'semver_gt', 'semver_gte', 'semver_lt', 'semver_lte', 'segment_match', 'not_segment_match', 'exists',
];

const PLANS = ['free', 'pro', 'team', 'enterprise', ''];
const COUNTRIES = ['US', 'DE', 'GB', 'JP', 'BR', 'us'];
const VERSIONS = ['1.0.0', '1.2.3', '2.0.0-beta.1', '2.0.0', 'v2.1.0', '3.0.0-rc.1', '0.9.9', 'bad', '1.2', ' 2.0.0 '];
const ATTRS = ['plan', 'country', 'age', 'beta', 'appVersion', 'tags', 'email', 'org.plan', 'org.size', 'score', 'orgId', 'key', 'kind', 'missing', 'nested.deep.value'];

function valuesFor(attribute, operator) {
  const n = 1 + int(3);
  const out = [];
  for (let i = 0; i < n; i++) {
    switch (operator) {
      case 'gt': case 'gte': case 'lt': case 'lte':
        out.push(pick([18, 21, 30.5, 0, -1, 1e21, 100, '30', 0.30000000000000004]));
        break;
      case 'semver_eq': case 'semver_gt': case 'semver_gte': case 'semver_lt': case 'semver_lte':
        out.push(pick([...VERSIONS, 7]));
        break;
      case 'starts_with': case 'ends_with':
        out.push(pick(['p', 'pro', '@acme.com', 'user', '', 'US', '日本', 5]));
        break;
      case 'contains':
        out.push(pick(['acme', 'pro', 'beta', 'vip', 'a', '', 1, true, { x: 1 }]));
        break;
      default:
        if (attribute === 'plan' || attribute === 'org.plan') out.push(pick(PLANS));
        else if (attribute === 'country') out.push(pick(COUNTRIES));
        else if (attribute === 'age' || attribute === 'org.size' || attribute === 'score') out.push(pick([18, 21, 30, 30.0, 0.3, 0.30000000000000004, '21', -0]));
        else if (attribute === 'beta') out.push(pick([true, false, 'true', 1]));
        else if (attribute === 'tags') out.push(pick([['vip', 'beta'], ['vip'], 'vip', []]));
        else if (attribute === 'kind') out.push(pick(['user', 'organization', 'device']));
        else if (attribute === 'key') out.push(pick(['u1', 'u2', 'acme', '42', 42]));
        else out.push(pick(['acme', 'x', null, 1, true, { a: 1 }, [1, 2]]));
    }
  }
  return out;
}

function randomClause(segmentKeys) {
  const operator = pick(ALL_OPERATORS);
  if (operator === 'segment_match' || operator === 'not_segment_match') {
    const values = sample([...segmentKeys, 'missing-segment'], 1 + int(2));
    if (chance(0.1)) values.push(5);
    return { attribute: 'key', operator, values, ...(chance(0.15) ? { negate: true } : {}) };
  }
  const attribute = pick(ATTRS);
  return { attribute, operator, values: valuesFor(attribute, operator), ...(chance(0.15) ? { negate: true } : {}) };
}

function variationsFor(valueType) {
  switch (valueType) {
    case 'boolean':
      return [{ key: 'on', value: true }, { key: 'off', value: false }];
    case 'string':
      return [{ key: 'control', value: 'Continue' }, { key: 'treatment', value: 'Check out now' }, { key: 'alt', value: 'Pay é \u{1F680}' }];
    case 'number':
      return [{ key: 'low', value: 10 }, { key: 'mid', value: 60.5 }, { key: 'high', value: 1e21 }];
    default:
      return [
        { key: 'compact', value: { density: 'compact', cols: [1, 2] } },
        { key: 'roomy', value: { density: 'roomy', nested: { a: null } } },
        { key: 'list', value: ['a', 1, false] },
        { key: 'nothing', value: null },
      ];
  }
}

function randomServe(variationKeys, allowBucketBy) {
  if (chance(0.45)) return { kind: 'variation', variation: pick(variationKeys) };
  const keys = sample(variationKeys, 1 + int(variationKeys.length));
  let remaining = 100_000;
  const weights = keys.map((variation, i) => {
    const weight = i === keys.length - 1 ? remaining : int(remaining + 1);
    remaining -= weight;
    return { variation, weight };
  });
  if (chance(0.1)) weights[0].weight = -500;
  if (chance(0.1)) weights[weights.length - 1].weight -= 30_000; // falls short: last-weight fallback
  if (chance(0.05)) weights[0].weight = 12_345.5;
  const serve = { kind: 'rollout', weights };
  if (allowBucketBy && chance(0.5)) serve.bucketBy = pick(['orgId', 'org.plan', 'email', 'score', 'beta', 'key', 'missing', 'tags', '']);
  return serve;
}

function randomFlag(key, segmentKeys, otherFlagKeys) {
  const valueType = pick(['boolean', 'boolean', 'string', 'number', 'json']);
  const variations = variationsFor(valueType);
  const variationKeys = variations.map((v) => v.key);
  const targets = {};
  if (chance(0.5)) {
    for (const v of sample(variationKeys, 1 + int(2))) {
      targets[v] = sample(['u1', 'u2', 'organization:acme', 'device:d1', 'user:u3', 'acme', '42', 'u:colon'], 1 + int(3));
    }
  }
  const rules = [];
  const ruleCount = int(4);
  for (let i = 0; i < ruleCount; i++) {
    const clauses = [];
    const clauseCount = chance(0.08) ? 0 : 1 + int(3);
    for (let j = 0; j < clauseCount; j++) clauses.push(randomClause(segmentKeys));
    rules.push({ id: chance(0.05) ? '' : `rule-${i}`, clauses, serve: randomServe(variationKeys, true) });
  }
  const prerequisites = [];
  if (otherFlagKeys.length && chance(0.25)) {
    const parent = pick(otherFlagKeys);
    prerequisites.push({ flagKey: parent, variation: pick(['on', 'off', 'control', 'low', 'compact']) });
  }
  return {
    key,
    valueType,
    enabled: chance(0.85),
    offVariation: pick(variationKeys),
    defaultServe: randomServe(variationKeys, true),
    variations,
    targets,
    rules,
    prerequisites,
    salt: pick(['salt-1', 'env-prod-salt', `s-${int(1000)}`]),
    version: 1 + int(40),
    clientSideAvailable: chance(0.5),
  };
}

function randomSegments() {
  const keys = ['beta-testers', 'enterprise', 'staff', 'nested', 'loop-a', 'loop-b'];
  const segments = {
    'beta-testers': { key: 'beta-testers', includedKeys: ['u1', 'organization:acme'], excludedKeys: ['u2'], rules: [{ id: 's1', clauses: [{ attribute: 'beta', operator: 'eq', values: [true] }] }], version: 1 },
    enterprise: { key: 'enterprise', includedKeys: [], excludedKeys: ['device:d1'], rules: [{ id: 's2', clauses: [{ attribute: 'org.plan', operator: 'in', values: ['enterprise', 'team'] }] }], version: 2 },
    staff: { key: 'staff', includedKeys: ['u3'], excludedKeys: [], rules: [{ id: 's3', clauses: [{ attribute: 'email', operator: 'ends_with', values: ['@acme.com'] }] }, { id: 's4', clauses: [] }], version: 1 },
    nested: { key: 'nested', includedKeys: [], excludedKeys: [], rules: [{ id: 's5', clauses: [{ attribute: 'key', operator: 'segment_match', values: ['staff', 'enterprise'] }, randomClause([])] }], version: 1 },
    'loop-a': { key: 'loop-a', includedKeys: ['u9'], excludedKeys: [], rules: [{ id: 's6', clauses: [{ attribute: 'key', operator: 'segment_match', values: ['loop-b'] }] }], version: 1 },
    'loop-b': { key: 'loop-b', includedKeys: [], excludedKeys: [], rules: [{ id: 's7', clauses: [{ attribute: 'key', operator: 'not_segment_match', values: ['loop-a'] }] }], version: 1 },
  };
  return { keys, segments };
}

function handcraftedFlags() {
  const bool = variationsFor('boolean');
  const base = (key, extra) => ({
    key, valueType: 'boolean', enabled: true, offVariation: 'off', defaultServe: { kind: 'variation', variation: 'on' },
    variations: bool, targets: {}, rules: [], prerequisites: [], salt: 'hand', version: 7, clientSideAvailable: true, ...extra,
  });
  return {
    'off-flag': base('off-flag', { enabled: false }),
    'missing-off': base('missing-off', { enabled: false, offVariation: 'nope' }),
    'empty-weights': base('empty-weights', { defaultServe: { kind: 'rollout', weights: [] } }),
    'unknown-default': base('unknown-default', { defaultServe: { kind: 'variation', variation: 'ghost' } }),
    'by-org': base('by-org', { defaultServe: { kind: 'rollout', bucketBy: 'orgId', weights: [{ variation: 'on', weight: 50_000 }, { variation: 'off', weight: 50_000 }] } }),
    'by-org-missing-off': base('by-org-missing-off', { offVariation: 'nope', defaultServe: { kind: 'rollout', bucketBy: 'orgId', weights: [{ variation: 'on', weight: 100_000 }] } }),
    'rule-by-org': base('rule-by-org', {
      defaultServe: { kind: 'variation', variation: 'off' },
      rules: [{ id: 'orgs', clauses: [{ attribute: 'plan', operator: 'exists', values: [] }], serve: { kind: 'rollout', bucketBy: 'orgId', weights: [{ variation: 'on', weight: 100_000 }] } }],
    }),
    'prereq-child': base('prereq-child', { prerequisites: [{ flagKey: 'by-org', variation: 'on' }] }),
    'prereq-grandchild': base('prereq-grandchild', { prerequisites: [{ flagKey: 'prereq-child', variation: 'on' }] }),
    'prereq-off-parent': base('prereq-off-parent', { prerequisites: [{ flagKey: 'off-flag', variation: 'off' }] }),
    'prereq-missing': base('prereq-missing', { prerequisites: [{ flagKey: 'does-not-exist', variation: 'on' }] }),
    'prereq-missing-no-off': base('prereq-missing-no-off', { offVariation: 'nope', prerequisites: [{ flagKey: 'does-not-exist', variation: 'on' }] }),
    'prereq-broken-parent': base('prereq-broken-parent', { prerequisites: [{ flagKey: 'empty-weights', variation: 'on' }] }),
    'prereq-proto': base('prereq-proto', { prerequisites: [{ flagKey: 'valueof', variation: 'on' }] }),
    'prereq-constructor': base('prereq-constructor', { prerequisites: [{ flagKey: 'constructor', variation: 'on' }] }),
    // A malformed ruleset makes the engine throw: evaluation fails with EVALUATION_FAILED.
    'broken-prereqs': base('broken-prereqs', { prerequisites: null }),
    'cycle-a': base('cycle-a', { prerequisites: [{ flagKey: 'cycle-b', variation: 'on' }] }),
    'cycle-b': base('cycle-b', { prerequisites: [{ flagKey: 'cycle-a', variation: 'on' }] }),
    'self-cycle': base('self-cycle', { prerequisites: [{ flagKey: 'self-cycle', variation: 'on' }] }),
    'numeric-variations': {
      ...base('numeric-variations'),
      valueType: 'string',
      offVariation: '10',
      defaultServe: { kind: 'variation', variation: 'b' },
      variations: [{ key: 'b', value: 'bee' }, { key: '10', value: 'ten' }, { key: '2', value: 'two' }, { key: 'a', value: 'ay' }],
      // JavaScript iterates integer-like keys first, ascending: "2", "10", then "b", "a".
      targets: { b: ['u1'], 10: ['u1', 'u2'], 2: ['u2', 'u3'], a: ['u3', 'u4'] },
    },
    'kind-targets': base('kind-targets', { targets: { on: ['organization:acme', 'device:d1'], off: ['acme'] } }),
    'segment-proto': base('segment-proto', { rules: [{ id: 'proto', clauses: [{ attribute: 'key', operator: 'segment_match', values: ['constructor'] }], serve: { kind: 'variation', variation: 'off' } }] }),
    'segment-loop': base('segment-loop', { rules: [{ id: 'loop', clauses: [{ attribute: 'key', operator: 'segment_match', values: ['loop-a'] }], serve: { kind: 'variation', variation: 'off' } }] }),
    'bucket-number': base('bucket-number', { defaultServe: { kind: 'rollout', bucketBy: 'score', weights: [{ variation: 'on', weight: 33_333 }, { variation: 'off', weight: 66_667 }] } }),
    'json-null-off': { ...base('json-null-off'), valueType: 'json', offVariation: 'n', defaultServe: { kind: 'variation', variation: 'o' }, variations: [{ key: 'n', value: null }, { key: 'o', value: { ok: true } }] },
  };
}

function randomRuleset(index) {
  const { keys: segmentKeys, segments } = randomSegments();
  const flags = {};
  const flagKeys = [];
  const count = 6 + int(6);
  for (let i = 0; i < count; i++) {
    const key = `flag-${index}-${i}`;
    flags[key] = randomFlag(key, segmentKeys, flagKeys);
    flagKeys.push(key);
  }
  if (index === 0) Object.assign(flags, handcraftedFlags());
  return {
    schema: 'toggle.ruleset/v1',
    projectKey: 'default',
    environmentKey: pick(['development', 'production']),
    version: 1 + int(500),
    generatedAt: '2026-12-06T00:00:00.000Z',
    flags,
    segments,
  };
}

// ---------------------------------------------------------------------------
// Contexts
// ---------------------------------------------------------------------------

function randomContext() {
  const ctx = {
    key: pick(['u1', 'u2', 'u3', 'u4', 'u9', 'acme', 'd1', '42', 'u:colon', 'üser', '\u{1F600}', `user_${int(10_000)}`, `user_${int(10_000)}`, '']),
  };
  if (chance(0.03)) ctx.key = 42;
  const kind = pick([undefined, undefined, 'user', 'organization', 'device', null, '']);
  if (kind !== undefined) ctx.kind = kind;
  if (chance(0.1)) return ctx;
  const attributes = {};
  const maybe = (name, gen) => {
    if (chance(0.6)) attributes[name] = gen();
  };
  maybe('plan', () => pick(PLANS));
  maybe('country', () => pick(COUNTRIES));
  maybe('age', () => pick([17, 18, 21, 30, 30.5, 65, -1, 1e21, 2 ** 53 + 2, '21', null]));
  maybe('beta', () => pick([true, false, 'true', 1, null]));
  maybe('appVersion', () => pick(VERSIONS));
  maybe('tags', () => pick([['vip', 'beta'], ['vip'], [], ['a', 1, true, { x: 1 }], 'vip, beta']));
  maybe('email', () => pick(['ann@acme.com', 'bob@example.com', 'ANN@ACME.COM', '', 'pro-user@acme.com', '日本@acme.com']));
  maybe('org', () => pick([{ plan: pick(PLANS), size: pick([5, 50, 500]) }, { plan: null }, {}, ['enterprise'], 'enterprise']));
  maybe('score', () => pick([0.1, 0.30000000000000004, 1e21, 1e-7, -0, 42, 123456789.123, 5e-324, 0]));
  maybe('orgId', () => pick(['acme', 'globex', 'initech', '', null, 12345, 3.5, true, false, { id: 1 }, ['acme']]));
  maybe('org.plan', () => pick(['dotted-key-wins', 'enterprise']));
  maybe('nested', () => ({ deep: { value: pick(['x', 1, null]) } }));
  if (chance(0.05)) attributes.key = 'attribute-key-ignored';
  ctx.attributes = attributes;
  return ctx;
}

function randomDefault(valueType) {
  if (chance(0.8)) {
    switch (valueType) {
      case 'boolean': return pick([true, false]);
      case 'string': return pick(['default', '']);
      case 'number': return pick([0, -1, 3.25]);
      default: return pick([{}, { fallback: true }, [], null]);
    }
  }
  return pick([true, 'x', 7, null, { a: 1 }, ['z']]);
}

// ---------------------------------------------------------------------------
// Evaluation cases
// ---------------------------------------------------------------------------

const rulesets = [];
const cases = [];
const allCases = [];
for (let r = 0; r < 8; r++) {
  const ruleset = randomRuleset(r);
  rulesets.push(ruleset);
  const flagKeys = Object.keys(ruleset.flags);
  const perRuleset = r === 0 ? 700 : 260;
  for (let i = 0; i < perRuleset; i++) {
    const roll = rand();
    const flagKey = roll < 0.02 ? pick(['nope', 'constructor', 'tostring', 'toString', '__proto__', 'hasOwnProperty']) : pick(flagKeys);
    const flag = ruleset.flags[flagKey];
    const valueType = flag && typeof flag === 'object' && 'valueType' in flag ? flag.valueType : 'boolean';
    const context = randomContext();
    const defaultValue = randomDefault(valueType);
    const expected = evaluateFlag(ruleset, flagKey, context, defaultValue);
    cases.push({ ruleset: r, flagKey, context, default: defaultValue, expected });
  }
  for (let i = 0; i < 6; i++) {
    const context = randomContext();
    allCases.push({ ruleset: r, context, expected: evaluateAll(ruleset, context) });
  }
}
// Ruleset not ready.
cases.push({ ruleset: null, flagKey: 'anything', context: { key: 'u1' }, default: true, expected: evaluateFlag(null, 'anything', { key: 'u1' }, true) });

// ---------------------------------------------------------------------------
// Canonical JSON, ETags and Ed25519
// ---------------------------------------------------------------------------

const canonicalValues = [
  { b: 1, a: [true, null, 'x'], 10: 'ten', 2: 'two', '': 'empty' },
  { 'é': 1, 'e': 2, '\u{1F600}': 3, '￿': 4, 'Z': 5, 'a': 6 },
  ['quote " backslash \\ slash / tab \t nl \n cr \r ff \f bs \b ctrl \u0001 \u001f del \u007f', '  ', 'lone \ud800 high', 'lone \udfff low'],
  [0, -0, 1.0, 0.1, 1e21, 1e-7, 123456789012345680000, -1.5e-10, 2 ** 53],
  { nested: { z: { y: [{ b: 2, a: 1 }] } }, u: 'ünï' },
];
const canonical = canonicalValues.map((value) => ({ value, json: canonicalJson(value) }));

const etags = [];
for (const ruleset of rulesets) etags.push({ ruleset: rulesets.indexOf(ruleset), etag: await computeRulesetEtag(ruleset) });

// Fixed Ed25519 test key (never used anywhere but these vectors).
const TEST_SEED = Buffer.from('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60', 'hex');
const pkcs8 = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), TEST_SEED]);
const privateKeyObject = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
const publicJwk = createPublicKey(privateKeyObject).export({ format: 'jwk' });
const publicKey = publicJwk.x;
const privateKey = base64UrlEncode(pkcs8);
const keyId = await signingKeyId(publicKey);

const signatures = [];
for (let i = 0; i < rulesets.length; i++) {
  const signature = await signRulesetEd25519(rulesets[i], privateKey);
  const ok = await verifyRulesetEd25519(rulesets[i], formatSignatureHeader(signature), publicKey);
  if (!ok) throw new Error('engine failed to verify its own signature');
  signatures.push({ ruleset: i, canonical: canonicalJson(rulesets[i]), signature, header: formatSignatureHeader(signature) });
}

// RFC 8032 section 7.1 test vectors, checked against Node's own Ed25519 before writing.
const rfc8032 = [
  {
    name: 'TEST 1',
    secret: '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
    public: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
    message: '',
    signature: 'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
  },
  {
    name: 'TEST 2',
    secret: '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb',
    public: '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c',
    message: '72',
    signature: '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00',
  },
  {
    name: 'TEST 3',
    secret: 'c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7',
    public: 'fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025',
    message: 'af82',
    signature: '6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a',
  },
];
for (const v of rfc8032) {
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(v.secret, 'hex')]), format: 'der', type: 'pkcs8' });
  const pub = Buffer.from(createPublicKey(key).export({ format: 'jwk' }).x, 'base64url').toString('hex');
  const sig = nodeSign(null, Buffer.from(v.message, 'hex'), key).toString('hex');
  if (pub !== v.public || sig !== v.signature) throw new Error(`RFC 8032 ${v.name} does not match Node's Ed25519`);
  if (!nodeVerify(null, Buffer.from(v.message, 'hex'), createPublicKey(key), Buffer.from(v.signature, 'hex'))) {
    throw new Error(`RFC 8032 ${v.name} does not verify in Node`);
  }
}

const out = {
  generatedBy: 'sdks/python/scripts/generate_vectors.mjs from packages/engine/dist (@x1991/toggle-engine)',
  murmur,
  buckets,
  numberStrings,
  semver,
  rulesets,
  cases,
  allCases,
  canonical,
  etags,
  ed25519: { testOnlyPrivateKeyPkcs8: privateKey, publicKey, keyId, signatures, rfc8032 },
};

const target = resolve(here, '../tests/vectors.json');
writeFileSync(target, JSON.stringify(out) + '\n');
console.log(
  `wrote ${target}: ${cases.length} evaluation cases, ${allCases.length} evaluateAll cases, ${murmur.length} murmur3, ${semver.length} semver, ${signatures.length} signatures`,
);
