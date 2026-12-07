# @x1991/toggle-sdk

JavaScript and TypeScript SDK for [Toggle](https://toggle.x1991labs.com), with React hooks, Next.js helpers,
a test client and an OpenFeature server provider.

The client downloads your environment's ruleset and evaluates flags in memory. It keeps the ruleset fresh
with ETag polling (and optionally server-sent events), and returns your default value instead of throwing
when something is wrong.

Requires a runtime with `fetch`: Node.js 20+, Cloudflare Workers, Deno, Bun or a current browser. The React
bindings need React 18 or later.

## Install

```bash
npm install @x1991/toggle-sdk
```

## Node.js

```ts
import { createToggleClient } from '@x1991/toggle-sdk';

export const toggle = createToggleClient({ sdkKey: process.env.TOGGLE_SDK_KEY });

const { status } = await toggle.ready(); // 'ready' | 'timeout' | 'error', never throws

const enabled = toggle.bool('new-checkout', false, {
  key: user.id,
  attributes: { plan: user.plan },
});

// On shutdown, so the last telemetry counts are sent:
await toggle.close();
```

Use `await toggle.waitForInitialization()` instead of `ready()` if you would rather get an exception when the
ruleset cannot be loaded.

Typed helpers: `bool`, `string`, `number`, `json`, and `evaluate` (returns value, variation, reason and
bucket). The return type follows the default you pass. With generated types, keys and values are checked too:

```ts
import type { ToggleFlags } from './toggle-flags'; // from `toggle types`
const toggle = createToggleClient<ToggleFlags>({ sdkKey: process.env.TOGGLE_SDK_KEY });
toggle.bool('new-chekout', false); // type error: no such flag
```

Or register them once for every client and hook:
`declare module '@x1991/toggle-sdk' { interface Register { flags: ToggleFlags } }`.

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `sdkKey` | none | `tgl_srv_...` on servers, `tgl_cli_...` in browsers. |
| `baseUrl` | `https://toggle.x1991labs.com` | API base URL. |
| `context` | `{ key: 'anonymous' }` | Default context; change it with `setContext()`. |
| `bootstrap` | none | Ruleset to start with, for server rendering or offline use. |
| `refreshIntervalMs` | `30000` | Polling interval; `0` turns polling off. |
| `streaming` | `false` | Also receive updates over server-sent events. |
| `storage` | none | `getItem` / `setItem` store (for example `localStorage`) used to cache the last ruleset. |
| `telemetry` | `true` with an `sdkKey` | Send counts-only evaluation telemetry. |
| `telemetryFlushIntervalMs` | `15000` | Telemetry flush interval; `0` turns the timer off. |
| `onError` | none | Receives `ToggleError`s (bad key, network, telemetry). |
| `fetch` | `globalThis.fetch` | Custom `fetch`. |
| `signingPublicKey` | none | The environment's Ed25519 public key. Rulesets not signed by it are rejected. |
| `offline` | `false` | No network at all: flags from `bootstrap` and `storage` only. |
| `logger` | none | `{ debug?, info?, warn?, error? }`. Nothing is logged by default. |
| `debug` | `false` | Log why each evaluation was served (no attribute values). |

The client does nothing when it is created. It starts on the first `ready()`, `waitForInitialization()`,
`start()`, `subscribe()` or flag evaluation, so it is safe to create at module scope, including in Cloudflare
Workers. See the docs for the Workers pattern.

Other methods: `allFlags(context?, { recordExposure? })` (not counted in telemetry by default),
`getContext` / `setContext`, `subscribe`, `on('change' | 'ready' | 'error')`, `onFlagChange(key)`, `refresh`,
`applyBootstrap`, `flushTelemetry`, `close`, `isReady`, `getRuleset`, `getEtag`. Every subscription returns
an unsubscribe function.

```ts
toggle.on('change', ({ flagKeys }) => console.log('may have changed:', flagKeys));
toggle.onFlagChange('new-checkout', () => rerender());
```

## Verifying rulesets

Each environment signs its rulesets with its own Ed25519 key. Copy the public key from the Environments page
(or `signingPublicKey` from `GET /api/v1/sdk/verify`) and pass it as `signingPublicKey`: the client then
refuses rulesets that were not signed by it and keeps the last one it verified.

## React (`@x1991/toggle-sdk/react`)

```tsx
'use client';

import { createToggleClient } from '@x1991/toggle-sdk';
import { ToggleProvider, useFlag } from '@x1991/toggle-sdk/react';

const toggle = createToggleClient({ sdkKey: process.env.NEXT_PUBLIC_TOGGLE_CLIENT_KEY });

export function App({ user, children }: { user: { id: string; plan: string }; children: React.ReactNode }) {
  return (
    <ToggleProvider client={toggle} context={{ key: user.id, attributes: { plan: user.plan } }}>
      {children}
    </ToggleProvider>
  );
}

export function CheckoutButton() {
  const showV2 = useFlag('new-checkout', false);
  return <button>{showV2 ? 'Express Pay' : 'Pay'}</button>;
}
```

`ToggleProvider` also takes a `bootstrap` ruleset so server-rendered HTML and hydration match.

## Next.js (`@x1991/toggle-sdk/next`)

```tsx
// app/layout.tsx (Server Component)
import { getToggleSnapshot, ToggleNextProvider } from '@x1991/toggle-sdk/next';

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const bootstrap = await getToggleSnapshot({ sdkKey: process.env.TOGGLE_CLIENT_KEY! }); // client-safe, or null
  return (
    <html lang="en">
      <body>
        <ToggleNextProvider sdkKey={process.env.NEXT_PUBLIC_TOGGLE_CLIENT_KEY} bootstrap={bootstrap}>
          {children}
        </ToggleNextProvider>
      </body>
    </html>
  );
}
```

## Tests (`@x1991/toggle-sdk/testing`)

```ts
import { createTestClient } from '@x1991/toggle-sdk/testing';

const toggle = createTestClient({ flags: { 'new-checkout': true } });
toggle.bool('new-checkout', false); // true, synchronously
toggle.setFlag('new-checkout', false); // hooks re-render
```

It has the same API as a real client, works with `ToggleProvider` and the OpenFeature provider, and never
touches the network.

## OpenFeature (`@x1991/toggle-sdk/openfeature`, server only)

```ts
import { OpenFeature } from '@openfeature/server-sdk';
import { createToggleClient } from '@x1991/toggle-sdk';
import { ToggleOpenFeatureProvider } from '@x1991/toggle-sdk/openfeature';

const client = createToggleClient({ sdkKey: process.env.TOGGLE_SDK_KEY });
await OpenFeature.setProviderAndWait(new ToggleOpenFeatureProvider(client));

const enabled = await OpenFeature.getClient().getBooleanValue('new-checkout', false, {
  targetingKey: user.id,
  plan: user.plan,
});
```

## Telemetry

Only counts are sent: flag key, variation key and a number. Targeting keys and attributes stay in your
process.

## Docs

[https://toggle.x1991labs.com/docs](https://toggle.x1991labs.com/docs)
