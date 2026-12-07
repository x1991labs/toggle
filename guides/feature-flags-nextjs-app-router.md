---
title: Feature flags in the Next.js App Router
description: Read feature flags in Next.js App Router server components, route handlers, proxy and client components, without the wrong version flashing first.
order: 2
---

# Feature flags in the Next.js App Router

Read flags on the server with a server key from a `server-only` module: in Server Components, route handlers, server actions and `proxy.ts`, at request time. For client components, load a snapshot of the rules in the root layout with `getToggleSnapshot` and pass it to `ToggleNextProvider`, so `useFlag` has the right value on the first render and nothing flickers. Both sides evaluate in memory, and every check falls back to the default you pass if Toggle can't be reached.

## Keys and install

You need two keys from the same environment: a server key for server code and a client key for the browser. The CLI writes both into `.env.local` without printing them:

```bash
npm install @x1991/toggle-sdk
npx -y @x1991/toggle-cli login
npx -y @x1991/toggle-cli keys create --env development --kind server --write .env.local
npx -y @x1991/toggle-cli keys create --env development --kind client --write .env.local
```

That gives you `TOGGLE_SDK_KEY` (`tgl_srv_...`) and `NEXT_PUBLIC_TOGGLE_CLIENT_KEY` (`tgl_cli_...`). The client key only receives flags marked **Send to client-side keys** (`--client` when you create the flag in the CLI), so server-only flags never reach the browser.

## Server Components, route handlers and server actions

Create one client for the server process:

```ts
// lib/toggle.ts
import 'server-only';
import { createToggleClient } from '@x1991/toggle-sdk';

export const toggle = createToggleClient({ sdkKey: process.env.TOGGLE_SDK_KEY });
```

`server-only` makes the build fail if a client component imports this file, so the server key can't end up in a browser bundle.

In a Server Component, read the flag at request time. `connection()` tells Next.js not to render this part at build time, when the answer would be frozen into static HTML:

```tsx
// app/checkout/page.tsx
import { connection } from 'next/server';
import { toggle } from '@/lib/toggle';
import { getCurrentUser } from '@/lib/auth';
import { NewCheckout, OldCheckout } from './checkout';

export default async function CheckoutPage() {
  await connection();
  await toggle.ready();
  const user = await getCurrentUser();
  const newCheckout = toggle.bool('new-checkout', false, {
    key: user.id,
    attributes: { plan: user.plan },
  });
  return newCheckout ? <NewCheckout /> : <OldCheckout />;
}
```

Reading `cookies()` or `headers()` also makes a page dynamic. If you turned on `cacheComponents`, wrap the component that reads the flag in `<Suspense>`.

`ready()` resolves once the rules are loaded, or after 5 seconds if Toggle is unreachable, and never throws. After the first request it returns at once. Route handlers and server actions work the same way:

```ts
// app/api/checkout/route.ts
import { toggle } from '@/lib/toggle';
import { getCurrentUser } from '@/lib/auth';

export async function POST() {
  await toggle.ready();
  const user = await getCurrentUser();
  const flow = toggle.bool('new-checkout', false, { key: user.id }) ? 'new' : 'old';
  return Response.json({ flow });
}
```

## Proxy (formerly middleware)

In Next.js 16, `middleware.ts` is called `proxy.ts`. It is a good place for flags that decide where a request goes, for example sending part of your traffic to a rebuilt page. Next.js may run proxy apart from your pages, so give it its own client:

```ts
// proxy.ts
import { NextResponse, type NextRequest } from 'next/server';
import { createToggleClient } from '@x1991/toggle-sdk';

const toggle = createToggleClient({ sdkKey: process.env.TOGGLE_SDK_KEY });

export async function proxy(request: NextRequest) {
  // Visitors who are not signed in need a stable key, or they change bucket on every request.
  const visitorId = request.cookies.get('visitor_id')?.value ?? crypto.randomUUID();
  await toggle.ready(1000);

  const response = toggle.bool('new-pricing-page', false, { key: visitorId })
    ? NextResponse.rewrite(new URL('/pricing-v2', request.url))
    : NextResponse.next();
  response.cookies.set('visitor_id', visitorId, { maxAge: 60 * 60 * 24 * 365, httpOnly: true, sameSite: 'lax' });
  return response;
}

export const config = { matcher: '/pricing' };
```

Proxy runs before every matching request, so keep the `ready()` timeout short.

## Client components, without a flicker

A browser client starts with no rules. If it renders before they arrive, `useFlag` returns your default, and a user in the new variant sees the old one for a moment. Avoid that by loading the rules on the server and handing them to the provider:

```tsx
// app/layout.tsx
import type { ReactNode } from 'react';
import { getToggleSnapshot, ToggleNextProvider } from '@x1991/toggle-sdk/next';
import { getCurrentUser } from '@/lib/auth';

export default async function RootLayout({ children }: { children: ReactNode }) {
  const user = await getCurrentUser();
  const bootstrap = await getToggleSnapshot({
    sdkKey: process.env.NEXT_PUBLIC_TOGGLE_CLIENT_KEY!,
    fetchInit: { next: { revalidate: 30 } },
  });

  return (
    <html lang="en">
      <body>
        <ToggleNextProvider
          sdkKey={process.env.NEXT_PUBLIC_TOGGLE_CLIENT_KEY}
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
// app/checkout/buy-button.tsx
'use client';

import { useFlag } from '@x1991/toggle-sdk/react';

export function BuyButton() {
  const oneClick = useFlag('one-click-checkout', false);
  return <button>{oneClick ? 'Buy now' : 'Continue'}</button>;
}
```

What each piece does:

- `getToggleSnapshot` fetches the client ruleset on the server, keeps only flags sent to client-side keys, is deduplicated per request, and returns `null` instead of throwing if Toggle is down. `revalidate: 30` lets Next.js reuse it for 30 seconds.
- `ToggleNextProvider` creates one browser client. While rendering on the server it uses the snapshot only and makes no requests, so the server HTML and the first browser render agree.
- `context` is the user the hooks evaluate for. Use the same `key` as your server code, so a user in a 10% rollout is in it on both sides.
- `streaming: true` makes flips reach open tabs within seconds instead of the 30-second poll.

If the snapshot is `null`, components show their defaults until the browser has loaded the rules.

The other way to avoid a flicker is to read the flag in a Server Component and pass the value down as a prop. That suits flags that change the layout of a page; hooks suit flags read in many small components.

## Mistakes to avoid

- **A server key in a `NEXT_PUBLIC_` variable.** Those are copied into the browser bundle. `ToggleNextProvider` refuses keys starting with `tgl_srv_` for this reason.
- **A browser flag not sent to client-side keys.** The client ruleset doesn't contain it, so `useFlag` returns the default and `useFlagDetail` reports `FLAG_NOT_FOUND`.
- **Reading flags during static rendering.** The value is fixed when the page is built. Use `connection()`, `cookies()` or `headers()` in the component that reads the flag.
- **Different keys on server and client**, for example a user id on the server and a device id in the browser. The two sides then disagree for anyone in a percentage rollout.

## When Toggle is the wrong tool

If a setting only changes with a deploy and never per user, an environment variable is simpler. If you want A/B test statistics computed for you, Toggle doesn't do that: it serves the variations, and you measure results in your analytics tool.

## Related

- [React hooks](/docs/sdk-react): `ToggleProvider`, `useFlag`, `useFlagDetail` and testing components.
- [JavaScript SDK](/docs/sdk-javascript): client options, typed flags and errors.
- [Feature flags in React](/guides/feature-flags-react): hooks outside Next.js, and which flags reach the browser.
- [Percentage rollouts](/guides/percentage-rollout): why the user key matters.
