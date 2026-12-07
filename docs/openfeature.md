---
title: OpenFeature provider
description: Use Toggle through the OpenFeature server SDK, so your server code checks flags through a standard interface. Server-only; browsers use the React hooks.
order: 5
---

# OpenFeature provider

`@x1991/toggle-sdk/openfeature` exports `ToggleOpenFeatureProvider` for `@openfeature/server-sdk`. It is
server-only (`runsOn: 'server'`). In the browser, use the React hooks or the client
directly.

```ts
import { OpenFeature } from '@openfeature/server-sdk';
import { createToggleClient } from '@x1991/toggle-sdk';
import { ToggleOpenFeatureProvider } from '@x1991/toggle-sdk/openfeature';

const toggleClient = createToggleClient({
  sdkKey: process.env.TOGGLE_SDK_KEY,
  signingPublicKey: process.env.TOGGLE_SIGNING_PUBLIC_KEY, // optional: verify rulesets
});

await OpenFeature.setProviderAndWait(new ToggleOpenFeatureProvider(toggleClient));

const client = OpenFeature.getClient();
const enabled = await client.getBooleanValue('checkout-v2', false, {
  targetingKey: 'user_123',
  plan: 'pro',
});
```

`targetingKey` becomes Toggle's `context.key`; every other attribute is passed to targeting rules. For setup choices and moving between providers, see [OpenFeature in Node.js with the Toggle provider](/guides/openfeature-provider-javascript).

## Initialization

`initialize()` waits for the first ruleset and throws if it cannot load one (for example a rejected key or
a timeout), so OpenFeature marks the provider as errored instead of silently serving defaults.

## Reasons

| Toggle result | OpenFeature reason |
| --- | --- |
| Individual target matched | `TARGETING_MATCH` |
| Rule matched, fixed variation | `TARGETING_MATCH` |
| Rule matched, percentage rollout | `SPLIT` |
| No rule matched, percentage rollout | `SPLIT` |
| No rule matched, fixed variation, flag has rules or targets | `DEFAULT` |
| Default rollout could not bucket the context (`BUCKET_BY_MISSING`): off variation served | `DEFAULT` |
| Fixed variation, flag has no rules or targets | `STATIC` |
| Flag off, or a prerequisite failed | `DISABLED` |
| Any error | `ERROR` |

## Error codes

| Toggle error | OpenFeature error code |
| --- | --- |
| `RULESET_NOT_READY` | `PROVIDER_NOT_READY` |
| `FLAG_NOT_FOUND` | `FLAG_NOT_FOUND` |
| `TYPE_MISMATCH` | `TYPE_MISMATCH` |
| anything else | `GENERAL` |

On an error the provider returns your default value. `BUCKET_BY_MISSING` is not an error: the flag's off
variation is returned as the value.

## Events

When the ruleset changes, the provider emits `PROVIDER_CONFIGURATION_CHANGED`. `flagsChanged` lists the
flags that may now evaluate differently: flags that were added, removed or edited, and flags that use a
changed segment or depend on a changed prerequisite. Listen for it with `OpenFeature.addHandler(ProviderEvents.ConfigurationChanged, ...)`.

`onClose()` closes the Toggle client, which sends any remaining telemetry.

## Testing

The provider accepts a test client, so OpenFeature code can be tested without a network:

```ts
import { createTestClient } from '@x1991/toggle-sdk/testing';

await OpenFeature.setProviderAndWait(
  new ToggleOpenFeatureProvider(createTestClient({ flags: { 'checkout-v2': true } })),
);
```
