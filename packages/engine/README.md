# @x1991/toggle-engine

Deterministic, zero-dependency MurmurHash3 feature flag and segment evaluation engine for [Toggle](https://toggle.x1991labs.com). Runs identically in Node.js, Cloudflare Workers, and browsers.

Most applications should install [`@x1991/toggle-sdk`](https://www.npmjs.com/package/@x1991/toggle-sdk), which bundles ruleset fetching, caching, React hooks, and OpenFeature support on top of this engine.

## Install

```bash
npm install @x1991/toggle-engine
```

## Usage

```ts
import { computeBucket, evaluateFlag, type RulesetV1 } from '@x1991/toggle-engine';

const detail = evaluateFlag(ruleset, 'new-checkout', {
  key: 'user_42',
  attributes: { plan: 'pro' },
}, false);

console.log(detail.value, detail.reason, detail.bucket);

// Deterministic 0..99999 rollout bucket
const bucket = computeBucket('new-checkout', 'prod-salt', 'user_42');
```

## Verifying a ruleset signature

Toggle signs each environment's rulesets with an Ed25519 key. Verify with the environment's public key:

```ts
import { verifyRulesetEd25519 } from '@x1991/toggle-engine';

const ok = await verifyRulesetEd25519(ruleset, response.headers.get('X-Toggle-Signature')!, publicKey);
```

Also exported: `generateSigningKeyPair`, `signRulesetEd25519`, `signingKeyId`, `formatSignatureHeader`,
`parseSignatureHeader` and `canonicalJson`. They use Web Crypto only (Node.js 20+, Workers, current browsers).

## Targeting notes

- Target and segment key lists accept plain keys (`"user_42"`, any context kind) and kind-qualified keys
  (`"organization:acme"`, only contexts with `kind: 'organization'`).
- A rollout with `bucketBy` never falls back to the context key. A context without a usable value for that
  attribute is outside the rollout: a rule with that rollout does not match, and a default rollout serves the
  off variation with `errorCode: 'BUCKET_BY_MISSING'`.

See the [Toggle documentation](https://toggle.x1991labs.com/docs) for full ruleset and targeting specifications.
