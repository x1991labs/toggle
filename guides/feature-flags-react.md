---
title: Feature flags in React
description: Add feature flags to a React app with hooks: the provider, the client key, live updates, and exactly which flags and rules end up in the browser.
order: 3
---

# Feature flags in React

Create one Toggle client with a client key (`tgl_cli_...`), wrap your app in `ToggleProvider` with the current user as the context, and read flags with `useFlag('flag-key', defaultValue)`. The browser downloads only the flags you marked for client-side use and evaluates them locally, and components re-render when a flag changes. Everything in that download is readable by anyone using your app, so keep secrets and personal data out of client-side flags.

## Setup

This uses Vite; for Next.js, see [feature flags in the Next.js App Router](/guides/feature-flags-nextjs-app-router), which also covers server rendering.

```bash
npm install @x1991/toggle-sdk
npx -y @x1991/toggle-cli login
npx -y @x1991/toggle-cli flags create new-nav --name "New navigation" --client
npx -y @x1991/toggle-cli keys create --env development --kind client --write .env.local
```

`--client` sends the flag to client-side keys. Without it, the browser never receives the flag. Because `vite` is in your `package.json`, `keys create` writes the key as `VITE_TOGGLE_CLIENT_KEY`.

Create the client once, outside any component:

```ts
// src/toggle.ts
import { createToggleClient } from '@x1991/toggle-sdk';

export const toggle = createToggleClient({
  sdkKey: import.meta.env.VITE_TOGGLE_CLIENT_KEY,
  streaming: true,
  storage: window.localStorage,
});
```

Wrap the app, with the user the flags are evaluated for:

```tsx
// src/main.tsx
import { createRoot } from 'react-dom/client';
import { ToggleProvider } from '@x1991/toggle-sdk/react';
import { toggle } from './toggle';
import { App } from './App';
import { getUser } from './auth';

const user = getUser();

createRoot(document.getElementById('root')!).render(
  <ToggleProvider client={toggle} context={{ key: user.id, attributes: { plan: user.plan } }}>
    <App />
  </ToggleProvider>,
);
```

`getUser` stands for however your app knows who is signed in. Then, in any component:

```tsx
import { useFlag, useFlagDetail } from '@x1991/toggle-sdk/react';

export function Nav() {
  const newNav = useFlag('new-nav', false);
  return newNav ? <NewNav /> : <OldNav />;
}

export function CheckoutButton() {
  const label = useFlagDetail('checkout-label', 'Continue');
  // label.value is the string; label.reason says why it was served.
  return <button>{label.value}</button>;
}
```

The type of the value follows the default: `useFlag('new-nav', false)` is a `boolean`, `useFlag('cta', 'Continue')` a `string`.

## Who the flags are for

The `context` on the provider is what targeting rules and rollouts look at. `key` should be stable for one person: a user id when they are signed in. For visitors who are not, generate an id once and keep it in `localStorage`, otherwise they get a new rollout bucket on every visit.

When the user signs in or changes plan, render the provider with the new context. Hooks re-evaluate and components update. Use the same `key` your server uses, so a user in a 10% rollout gets the same answer from your API and your UI.

## Which flags reach the browser

This is the part to get right. A client key receives:

- only flags marked **Send to client-side keys**, plus the segments their rules use;
- for each of those flags, its whole configuration: variations, targeting rules with the values they compare against, lists of targeted user keys, and segment members.

Server-only flags are removed on Toggle's side before the ruleset is sent, so they are never in the browser. But everything in a client-side flag is public, the same as your JavaScript. Anyone can open the network tab and read it. So:

- Don't target client-side flags at email addresses or other personal data. Target an id, or a `plan` attribute, or make the flag server-only and pass the result down from your API.
- Don't name flags after things you haven't announced.
- Don't put secrets in variation values. A `json` flag is fine for UI settings, not for API keys.

## Loading and live updates

A new client has no rules until its first download finishes, usually well under a second. Until then hooks return your defaults. Two options in the client above make that rare:

- `storage: window.localStorage` keeps the last ruleset, so a returning visitor has their flags from the first render, even offline.
- `streaming: true` keeps a connection open for changes, so a flag you flip reaches open tabs within seconds. Without it, the client checks every 30 seconds.

Choose defaults that are safe to show for that first moment: usually the current behaviour.

## Typed flags

Generate types so a misspelled key is a compile error:

```bash
npx -y @x1991/toggle-cli types --out src/toggle-flags.d.ts
```

```ts
// src/toggle-env.d.ts
import type { ToggleFlags } from './toggle-flags';

declare module '@x1991/toggle-sdk' {
  interface Register {
    flags: ToggleFlags;
  }
}
```

After that, `useFlag('new-nva', false)` doesn't compile.

## Testing components

`createTestClient` serves fixed values with no network, and works with the same provider:

```tsx
import { render } from '@testing-library/react';
import { ToggleProvider } from '@x1991/toggle-sdk/react';
import { createTestClient } from '@x1991/toggle-sdk/testing';

const toggle = createTestClient({ flags: { 'new-nav': true } });

render(
  <ToggleProvider client={toggle}>
    <Nav />
  </ToggleProvider>,
);
// toggle.setFlag('new-nav', false) re-renders Nav with the old navigation.
```

Test both values of every flag you add: the new path and the default.

## Mistakes to avoid

- **A server key in browser code.** `tgl_srv_` keys receive every flag. Use `tgl_cli_` keys in anything that runs in a browser.
- **Creating the client inside a component.** It would be recreated on every render. Create it in a module, or in `useState(() => createToggleClient(...))`.
- **A flag that works on the server and not in the browser.** It isn't marked for client-side keys, so the client ruleset doesn't have it and `useFlagDetail` reports `FLAG_NOT_FOUND`.
- **A context key that changes on every render**, such as a random id generated inside a component.

## When Toggle is the wrong tool

There are no native iOS or Android SDKs. If you need flags in a native mobile app, pick a tool that has them. Toggle also doesn't compute experiment results: it serves variations, and you measure them in your own analytics.

## Related

- [React hooks](/docs/sdk-react): every prop and hook, and the Next.js helpers.
- [Concepts](/docs/concepts): projects, environments, keys and how evaluation works.
- [Feature flags without sending user data](/guides/feature-flags-without-sending-user-data): what the browser sends to Toggle.
- [Toggle compared with PostHog](/compare/posthog), if you also want analytics in the same tool.
