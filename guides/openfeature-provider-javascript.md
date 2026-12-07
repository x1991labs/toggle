---
title: OpenFeature in Node.js with the Toggle provider
description: Set up OpenFeature in Node.js with Toggle as the provider: install, how evaluation context maps to targeting, events, and switching providers later.
order: 7
---

# OpenFeature in Node.js with the Toggle provider

Install `@openfeature/server-sdk` and `@x1991/toggle-sdk`, create a Toggle client, register `new ToggleOpenFeatureProvider(client)` with `OpenFeature.setProviderAndWait`, and check flags with `OpenFeature.getClient().getBooleanValue(...)`. `targetingKey` becomes the user key Toggle buckets on, and every other context field becomes an attribute your rules can match. Evaluation still runs in your process, and your flag checks depend only on the OpenFeature API, so moving to another provider later changes the setup code, not the checks.

This guide is about getting it running and the decisions around it. The [OpenFeature provider reference](/docs/openfeature) has the full mapping of reasons and error codes.

## Install

```bash
npm install @openfeature/server-sdk @x1991/toggle-sdk
npx -y @x1991/toggle-cli keys create --env development --kind server --write .env.local
```

The provider is for server code (Node.js, Bun, Deno). It declares `runsOn: 'server'`. In a browser, use [Toggle's React hooks](/guides/feature-flags-react) or the client directly.

## Register the provider at startup

```ts
// flags.ts
import { OpenFeature } from '@openfeature/server-sdk';
import { createToggleClient } from '@x1991/toggle-sdk';
import { ToggleOpenFeatureProvider } from '@x1991/toggle-sdk/openfeature';

const toggleClient = createToggleClient({ sdkKey: process.env.TOGGLE_SDK_KEY });

try {
  await OpenFeature.setProviderAndWait(new ToggleOpenFeatureProvider(toggleClient));
} catch (err) {
  // The first ruleset could not be loaded (bad key, Toggle unreachable, timeout).
  // Flag checks return their defaults until it loads.
  console.warn('Feature flags are using defaults', err);
}

export const flags = OpenFeature.getClient();
```

The provider's `initialize()` waits for the first ruleset and throws if it can't load one, so OpenFeature marks the provider as errored instead of quietly serving defaults. Catching it, as above, lets the app start anyway.

## Check flags per request

```ts
import express from 'express';
import { flags } from './flags';

const app = express();

app.get('/checkout', async (req, res) => {
  const user = { id: String(req.query.user ?? 'anonymous'), plan: 'pro' }; // your auth here
  const newCheckout = await flags.getBooleanValue('new-checkout', false, {
    targetingKey: user.id,
    plan: user.plan,
  });
  res.send(newCheckout ? 'new checkout' : 'old checkout');
});
```

The OpenFeature methods return promises, but the provider answers from memory, so the `await` costs no network time. There are matching `getStringValue`, `getNumberValue` and `getObjectValue` methods.

When you need to know why a user got a value, ask for the details:

```ts
const detail = await flags.getBooleanDetails('new-checkout', false, { targetingKey: 'user_123' });
// detail.value, detail.variant ("on"), detail.reason ("SPLIT", "TARGETING_MATCH", ...)
// detail.flagMetadata.toggleReason is Toggle's own reason, e.g. "RULE_MATCH"
```

## How the evaluation context maps

| OpenFeature context | Toggle context |
| --- | --- |
| `targetingKey` | `key`: what rollouts bucket on and targets match |
| `kind` | `kind` (default `user`), for targets like `organization:acme` |
| every other field | `attributes`, matched by targeting rules |

If there is no `targetingKey`, the provider uses a `key` field if you passed one, and otherwise `anonymous`. Every user without a key then lands in the same rollout bucket, so a 10% rollout becomes all or nothing. Always set `targetingKey`.

OpenFeature merges the global context (`OpenFeature.setContext`), the client's context and the context of the call before the provider sees it. The global level suits attributes that are the same for the whole process:

```ts
OpenFeature.setContext({ region: process.env.REGION ?? 'eu', service: 'checkout-api' });
```

A rule like "region is eu" then works without passing `region` on every call. Nested objects are fine too: rules can match a dotted path such as `org.plan`.

## Events and shutdown

When a new ruleset arrives, the provider emits a configuration-changed event listing the flags that may now evaluate differently:

```ts
import { ProviderEvents } from '@openfeature/server-sdk';

OpenFeature.addHandler(ProviderEvents.ConfigurationChanged, (details) => {
  console.log('flags changed:', details?.flagsChanged);
});
```

On shutdown, close OpenFeature. That closes the Toggle client, which sends the last usage counts:

```ts
process.on('SIGTERM', async () => {
  await OpenFeature.close();
  process.exit(0);
});
```

## Switching providers later

What OpenFeature keeps stable is your code: flag keys, defaults and the context you pass. What doesn't move by itself is the flag configuration: rules, targets and percentages live in each tool, and you recreate them in the new one.

**Moving to Toggle from another provider:**

1. Create the flags in Toggle with the same keys: `toggle flags create new-checkout --name "New checkout"`.
2. Recreate the targeting and percentages for each environment.
3. Replace the `setProviderAndWait` call. The flag checks stay as they are.

To move one area at a time, OpenFeature lets you register a provider for a named domain and get clients for it:

```ts
await OpenFeature.setProviderAndWait('checkout', new ToggleOpenFeatureProvider(toggleClient));
const checkoutFlags = OpenFeature.getClient('checkout');
```

Code using `OpenFeature.getClient('checkout')` then reads from Toggle, while the rest keeps the old provider.

**Moving away from Toggle** is the same in reverse. Two things to check: reasons in `detail.reason` may differ between providers, and a percentage rollout in another tool uses its own hashing, so the users in your 10% will be different people. Finish rollouts at 0% or 100% before you move them.

## Tests

The provider accepts Toggle's test client, so OpenFeature code can be tested with fixed values and no network. See [testing](/docs/openfeature#testing) in the provider reference.

## When Toggle is the wrong tool

Toggle's OpenFeature provider is for JavaScript and TypeScript on the server. If your services are written in Go, Java, .NET or Ruby and you want OpenFeature in all of them, you need a tool with providers for those languages; the [comparisons](/compare) list which ones do.

## Related

- [OpenFeature provider reference](/docs/openfeature): reasons, error codes and events.
- [JavaScript SDK](/docs/sdk-javascript): options for the client you pass to the provider.
- [Percentage rollouts](/guides/percentage-rollout): why `targetingKey` matters.
- [Toggle compared with Unleash](/compare/unleash), which also has OpenFeature providers.
