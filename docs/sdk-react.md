---
title: React hooks
description: ToggleProvider and useFlag, typed hooks, Next.js App Router snapshots and testing components.
order: 4
---

# React hooks

`@x1991/toggle-sdk/react` works with React 18 and later. Hooks use `useSyncExternalStore`, so components
re-render when the ruleset or context changes, and server rendering works.

## Setup

```tsx
'use client';

import { createToggleClient } from '@x1991/toggle-sdk';
import { ToggleProvider, useFlag, useFlagDetail } from '@x1991/toggle-sdk/react';

const toggle = createToggleClient({
  sdkKey: process.env.NEXT_PUBLIC_TOGGLE_CLIENT_KEY, // tgl_cli_...
  streaming: true,
});

export function App({ userId }: { userId: string }) {
  return (
    <ToggleProvider client={toggle} context={{ key: userId, attributes: { plan: 'pro' } }}>
      <CheckoutButton />
    </ToggleProvider>
  );
}

function CheckoutButton() {
  const oneClick = useFlag('one-click-checkout', false); // boolean
  const copy = useFlagDetail('checkout-cta-copy', 'Continue'); // EvaluationDetail<string>
  return <button>{oneClick ? `Express: ${copy.value}` : copy.value}</button>;
}
```

Use a client key (`tgl_cli_...`) in the browser. It only receives flags marked as available to client SDKs. The guide to [feature flags in React](/guides/feature-flags-react) explains what else those flags expose to the browser.

## ToggleProvider

| Prop | What it does |
| --- | --- |
| `client` | The client from `createToggleClient` (typed or not) or `createTestClient`. |
| `context` | Evaluation context for hooks inside this provider. Used from the first render, including on the server. |
| `bootstrap` | A ruleset rendered on the server (for example from `getToggleSnapshot`). Applied before the first render so server HTML and hydration match. Ignored if it is `null` or the client already has the same or a newer version. |

Hooks read `context` from the provider directly, so two providers can share one client with different
contexts. The provider also copies `context` into the client (`setContext`) after it mounts, for code that
calls the client without a context.

## Hooks

| Hook | Returns |
| --- | --- |
| `useFlag(key, default, context?)` | The value. Its type follows the default: `useFlag('x', false)` is `boolean`. |
| `useFlagDetail(key, default, context?)` | The full evaluation detail: value, variation, reason, bucket. |
| `useAllFlags(context?)` | Every flag's detail. Not counted in telemetry. |
| `useToggleClient()` | The client from the nearest provider. |

## Typed hooks

After registering your generated flag types (see [typed flags](./sdk-javascript.md#typed-flags)),
hooks check keys and default values:

```tsx
const oneClick = useFlag('one-click-checkout', false); // ok
const typo = useFlag('one-clik-checkout', false); // type error
```

## Next.js App Router

For server components, route handlers and `proxy.ts` as well, see [feature flags in the Next.js App Router](/guides/feature-flags-nextjs-app-router).

`@x1991/toggle-sdk/next` has two pieces:

- `getToggleSnapshot(options)` loads a ruleset in a Server Component. It returns only flags available to
  client SDKs (plus the segments they use), is deduplicated per request with React `cache`, and returns
  `null` instead of throwing if Toggle cannot be reached, so the page still renders.
- `ToggleNextProvider` is a client component that creates one browser client and provides it to hooks.
  While rendering on the server it uses the snapshot only and makes no requests.

```tsx
// app/layout.tsx (Server Component)
import type { ReactNode } from 'react';
import { getToggleSnapshot, ToggleNextProvider } from '@x1991/toggle-sdk/next';

export default async function RootLayout({ children }: { children: ReactNode }) {
  const user = await getCurrentUser(); // your auth
  const bootstrap = await getToggleSnapshot({
    sdkKey: process.env.TOGGLE_CLIENT_KEY!, // tgl_cli_...
    fetchInit: { next: { revalidate: 5 } }, // optional
  });

  return (
    <html lang="en">
      <body>
        <ToggleNextProvider
          sdkKey={process.env.NEXT_PUBLIC_TOGGLE_CLIENT_KEY} // the same tgl_cli_ key
          bootstrap={bootstrap}
          context={{ key: user.id, attributes: { plan: user.plan } }}
          options={{ streaming: true }}
        >
          {children}
        </ToggleNextProvider>
      </body>
    </html>
  );
}
```

```tsx
// app/checkout/button.tsx
'use client';

import { useFlag } from '@x1991/toggle-sdk/react';

export function CheckoutButton() {
  return useFlag('one-click-checkout', false) ? <button>Buy now</button> : <button>Continue</button>;
}
```

Notes:

- Use a client key for the snapshot. A server key also works, because `getToggleSnapshot` removes
  server-only flags unless you pass `clientSide: false`, but then never pass that result to the browser.
- `ToggleNextProvider` refuses server keys (`tgl_srv_...`): its props are sent to the browser.
- Add `signingPublicKey` to verify the snapshot's signature on the server.
- If the snapshot is `null`, components show their defaults until the browser client loads flags.

If you would rather build the client yourself, pass the snapshot to `ToggleProvider` as `bootstrap`:

```tsx
'use client';

import { useState, type ReactNode } from 'react';
import { createToggleClient, type EvaluationContext, type RulesetV1 } from '@x1991/toggle-sdk';
import { ToggleProvider } from '@x1991/toggle-sdk/react';

export function Providers(props: { bootstrap: RulesetV1 | null; context: EvaluationContext; children: ReactNode }) {
  const [client] = useState(() =>
    createToggleClient({
      sdkKey: process.env.NEXT_PUBLIC_TOGGLE_CLIENT_KEY,
      bootstrap: props.bootstrap,
      offline: typeof window === 'undefined', // no requests while rendering on the server
    }),
  );
  return (
    <ToggleProvider client={client} bootstrap={props.bootstrap} context={props.context}>
      {props.children}
    </ToggleProvider>
  );
}
```

## Testing components

`createTestClient` works with `ToggleProvider`, and `setFlag` re-renders the components that use the flag:

```tsx
import { render, screen, act } from '@testing-library/react';
import { ToggleProvider } from '@x1991/toggle-sdk/react';
import { createTestClient } from '@x1991/toggle-sdk/testing';

it('shows the express button when one-click checkout is on', () => {
  const toggle = createTestClient({ flags: { 'one-click-checkout': true } });
  render(
    <ToggleProvider client={toggle}>
      <CheckoutButton />
    </ToggleProvider>,
  );
  expect(screen.getByText('Buy now')).toBeTruthy();

  act(() => toggle.setFlag('one-click-checkout', false));
  expect(screen.getByText('Continue')).toBeTruthy();
});
```
