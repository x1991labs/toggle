---
title: Feature flags without sending user data
description: Exactly what Toggle's SDKs send when flags evaluate in your app (the SDK key, rule requests and usage counts) and the user data that never leaves it.
order: 10
---

# Feature flags without sending user data

Toggle's SDKs download your flag rules and evaluate them inside your app, so the user details you pass to a flag check (id, email, plan, country) are used in memory and never sent to Toggle. What the SDKs do send is the SDK key with each request, requests for the latest rules, and usage counts: for each flag and variation, how many times it was served. This page lists every request exactly, so you can check it against your own privacy requirements. It isn't legal advice, and using Toggle doesn't by itself make a product compliant with GDPR or any other law.

## Why local evaluation keeps user data in your app

A flag check needs two things: the rules and the user. A service can bring them together in two ways. Either your app sends the user to the service and gets an answer back, or the service sends the rules to your app and the answer is worked out there. Toggle's SDKs do the second:

```ts
import { createToggleClient } from '@x1991/toggle-sdk';

const toggle = createToggleClient({ sdkKey: process.env.TOGGLE_SDK_KEY });
await toggle.ready();

// Evaluated in this process. The context is not sent anywhere.
const enabled = toggle.bool('new-checkout', false, {
  key: 'user_123',
  attributes: { email: 'ada@example.com', plan: 'pro', country: 'DE' },
});
```

Which user got which variation is known only to your app. Toggle never learns it.

## Every request the SDKs make

| Request | When | What it carries |
| --- | --- | --- |
| `GET /api/v1/sdk/ruleset` | At start, then every 30 seconds by default | The SDK key (`Authorization` header) and the ETag of the rules it already has |
| `GET /api/v1/sdk/stream` | Only with `streaming: true` (JavaScript) | The SDK key |
| `POST /api/v1/sdk/telemetry` | Every 15 seconds by default, and on shutdown | The SDK key, the environment key, the ruleset version, and a list of `{ flagKey, variationKey, count }` |

The telemetry endpoint accepts exactly those fields and rejects a batch that contains anything else. Toggle stores the counts added up per environment, flag, variation and day. That is what the usage page and the "not evaluated in 30 days" hint in [cleanup](/guides/remove-old-feature-flags) are built from.

Like any HTTP request, each of these also tells the server the IP address it came from, plus standard headers such as the user agent. Toggle's SDK endpoints use the IP address, together with the start of the SDK key, for rate limiting (600 requests per minute per key and address); the SDK delivery code doesn't write it to Toggle's database.

Debug logging stays local too. With `debug: true`, the JavaScript SDK logs the context key and kind for each evaluation, never attribute values, to your own logger or console.

## Servers and browsers are different

On a server, every request above comes from your server. Toggle sees your server's IP address and nothing about the people using your app.

In a browser, the requests come from your users' devices. Toggle then receives each visitor's IP address with the ruleset request and the counts, as with any third-party API a page calls. If you'd rather no request reach Toggle from users' devices:

- **Evaluate on the server** and send the result to the page as data or props. The browser never talks to Toggle.
- **In Next.js, bootstrap and stay offline.** Load the rules on the server with `getToggleSnapshot` and give the browser client `offline: true`. Hooks work as usual; the browser makes no requests, and picks up changes on the next page load.

```tsx
<ToggleNextProvider bootstrap={bootstrap} context={{ key: user.id }} options={{ offline: true }}>
  {children}
</ToggleNextProvider>
```

- **Turn off counts only** with `telemetry: false`. The browser still fetches the rules but sends no counts.

The same switch exists on servers: `telemetry: false` in JavaScript, `Toggle(telemetry=False)` in Python. You lose the usage numbers and the "not evaluated" hint for finding unused flags.

## What is in the rules you send

Local evaluation moves the rules to your app, so whatever you put in a rule travels with it. If you target a flag at a list of user keys, or write a rule like "email is ada@example.com", those values are stored in Toggle and included in the ruleset every SDK downloads.

- On servers, that means they are in Toggle's database and in your servers' memory.
- For flags sent to client-side keys, they are in every visitor's browser, readable by anyone.

Target opaque ids (`user_123`) rather than emails or names, and use attributes like `plan` or `country` for groups. Server-only flags never reach browsers: Toggle removes them before sending a ruleset to a client key.

## The exceptions: evaluating on Toggle's side

A few tools send a context to Toggle on purpose, to show you the answer from Toggle's side:

- the REST evaluator, `POST /api/v1/sdk/evaluate`;
- `toggle eval` in the [CLI](/docs/cli) and the `evaluate` tool in the [MCP server](/docs/mcp);
- testing a flag for a user in the dashboard.

Toggle evaluates the context on its server and doesn't store it (the REST evaluator records a usage count, the same as the SDKs send), but the context does leave your process. Use test users with these, not real customer data, and use the SDK in production code.

## Your team's data

Your team's accounts are a separate matter from your users: Toggle stores who signed in and the audit log of who changed which flag. That is data about the people running the flags, not the people the flags are for.

## If nothing may leave your infrastructure

Toggle is open source under the AGPL-3.0 licence, and you can run it yourself on Cloudflare Workers with Postgres; see [running it yourself](/docs/self-hosting). Rules, counts and the SDK requests then stay on infrastructure you control. The SDKs are MIT-licensed and take a `baseUrl` (`base_url` in Python) pointing at your own server.

For questions about the hosted service that this page doesn't answer, write to hello@x1991labs.com.

## Related

- [Security and data handling](/docs/security): key separation, signed rulesets and telemetry.
- [JavaScript SDK](/docs/sdk-javascript#telemetry): telemetry batching, and the `offline` and `telemetry` options.
- [Feature flags in React](/guides/feature-flags-react): which flags and rules reach the browser.
- [Toggle compared with LaunchDarkly](/compare/launchdarkly), including what each sends about users.
