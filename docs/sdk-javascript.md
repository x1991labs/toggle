---
title: JavaScript and TypeScript SDK
description: Local evaluation, signed rulesets, typed flags, change events, test clients, streaming, offline mode and counts-only telemetry.
order: 3
---

# JavaScript and TypeScript SDK

`@x1991/toggle-sdk` downloads your environment's ruleset once and evaluates flags in memory. It needs a
`fetch` implementation: Node.js 20+, Cloudflare Workers, Deno, Bun and current browsers all have one.

```bash
npm install @x1991/toggle-sdk
```

## Quick start (Node.js)

```ts
import { createToggleClient } from '@x1991/toggle-sdk';

const toggle = createToggleClient({ sdkKey: process.env.TOGGLE_SDK_KEY });

const { status, error } = await toggle.ready();
if (status !== 'ready') console.warn('Toggle is not ready, using defaults', error);

const enabled = toggle.bool('new-checkout', false, { key: user.id, attributes: { plan: user.plan } });

// On shutdown, so the last telemetry counts are sent:
process.on('SIGTERM', async () => {
  await toggle.close();
  process.exit(0);
});
```

Evaluation never throws. If the ruleset is not loaded, the flag is missing, or its type does not match the
default, you get the default back and `evaluate()` tells you why.

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `sdkKey` | none | `tgl_srv_...` for servers, `tgl_cli_...` for browsers. Optional if you only use `bootstrap`. |
| `baseUrl` | `https://toggle.x1991labs.com` | Where to fetch rulesets from. |
| `context` | `{ key: 'anonymous' }` | Default evaluation context. Change it later with `setContext()`. |
| `bootstrap` | none | A ruleset to start with (for example one rendered on the server). Usable immediately. |
| `refreshIntervalMs` | `30000` | How often to poll for a new ruleset. `0` turns polling off. |
| `streaming` | `false` | Listen for updates over server-sent events as well. |
| `storage` | none | Something with `getItem` / `setItem` (for example `localStorage`). The last ruleset is cached there and used if the network is down at startup. |
| `telemetry` | `true` when `sdkKey` is set | Send evaluation counts. |
| `telemetryFlushIntervalMs` | `15000` | How often counts are sent. `0` turns the timer off; call `flushTelemetry()` yourself. |
| `onError` | none | Called with network, key, signature and telemetry errors. Errors are `ToggleError` instances with a `code`. |
| `fetch` | `globalThis.fetch` | Custom `fetch`, for tests or unusual runtimes. |
| `signingPublicKey` | none | The environment's Ed25519 public key. When set, rulesets that are not signed by it are rejected. See "Verifying rulesets". |
| `offline` | `false` | Never use the network: flags come from `bootstrap` and `storage` only. No polling, streaming or telemetry. |
| `logger` | none | An object with any of `debug`, `info`, `warn`, `error`. Nothing is logged unless you pass one or turn on `debug`. |
| `debug` | `false` | Log why each evaluation was served (variation, reason, rule, bucket). Uses `logger`, or the console if there is none. |

## Client methods

| Method | What it does |
| --- | --- |
| `ready(timeoutMs = 5000)` | Starts the client and resolves to `{ status: 'ready' \| 'timeout' \| 'error', error? }`. Never rejects. `0` waits with no timeout. |
| `waitForInitialization(timeoutMs = 5000)` | Same, but rejects with the error when the status is not `ready`. |
| `start()` | Starts fetching, polling and streaming. Usually not needed: see "When the client starts". |
| `bool` / `string` / `number` / `json` | Typed values. The return type follows the default you pass. |
| `evaluate(key, default, context?)` | Returns `{ key, value, variation, reason, ruleId?, bucket?, flagVersion, errorCode? }`. |
| `allFlags(context?, { recordExposure? })` | Evaluates every flag. Not counted in telemetry unless `recordExposure: true`. |
| `getContext()` / `setContext(context)` | Read or replace the default context. Subscribers and `change` listeners are notified. |
| `subscribe(listener)` | Called when the ruleset or default context changes. Returns an unsubscribe function. |
| `on('change', listener)` | Called with `{ flagKeys, cause }` when flags may now evaluate differently. Returns an unsubscribe function. |
| `onFlagChange(key, listener)` | Called with `{ flagKey, cause }` when that one flag may evaluate differently. |
| `on('ready', listener)` / `on('error', listener)` | Ready fires once (right away if the client is already ready). Error fires with every error `onError` gets. |
| `refresh()` | Fetches the ruleset now (conditional on the ETag). Resolves `true` if it changed. |
| `applyBootstrap(ruleset)` | Applies a ruleset you already have if it is newer than the current one. |
| `flushTelemetry()` | Sends buffered counts now. |
| `close()` | Stops timers and the stream and sends remaining counts. Await it on shutdown. |
| `isReady()`, `getRuleset()`, `getEtag()` | Current state. |

```ts
const darkNav = toggle.bool('dark-nav', false, { key: 'user_42' });
const copy = toggle.string('cta-copy', 'Continue', { key: 'user_42' });
const limit = toggle.number('rate-limit', 60, { key: 'user_42' });
const cfg = toggle.json('ui-config', { density: 'compact' }, { key: 'user_42' });

const detail = toggle.evaluate('dark-nav', false, { key: 'user_42' });
// detail.reason is one of OFF, TARGET_MATCH, RULE_MATCH, PREREQUISITE_FAILED,
// FALLTHROUGH, FLAG_NOT_FOUND, TYPE_MISMATCH, ERROR
```

## Typed flags

`toggle types` writes an interface with one entry per flag:

```ts
// toggle-flags.ts (generated)
export interface ToggleFlags {
  'new-checkout': boolean;
  'cta-copy': string;
  'rate-limit': number;
}
```

Pass it to `createToggleClient` and keys and default values are checked:

```ts
import { createToggleClient } from '@x1991/toggle-sdk';
import type { ToggleFlags } from './toggle-flags';

const toggle = createToggleClient<ToggleFlags>({ sdkKey: process.env.TOGGLE_SDK_KEY });

toggle.bool('new-checkout', false); // ok
toggle.bool('new-chekout', false); // type error: no such flag
toggle.number('rate-limit', 'sixty'); // type error: rate-limit is a number
toggle.bool('cta-copy', false); // type error: cta-copy is a string
```

To type every client and the React hooks at once, register the interface instead:

```ts
// toggle-flags.d.ts, or next to the generated interface
import type { ToggleFlags } from './toggle-flags';

declare module '@x1991/toggle-sdk' {
  interface Register {
    flags: ToggleFlags;
  }
}
```

Without either, the SDK is untyped as before: any key, and the return type follows the default.

## Change events

```ts
const stop = toggle.on('change', ({ flagKeys, cause }) => {
  // cause is 'ruleset' (a new ruleset arrived) or 'context' (setContext was called)
  console.log('may have changed:', flagKeys);
});

toggle.onFlagChange('new-checkout', () => {
  rerenderCheckout();
});

stop(); // every subscription returns an unsubscribe function
```

`flagKeys` lists flags that were added, removed or edited, and flags that depend on a changed segment or a
changed prerequisite flag. A listener that throws does not affect the others.

## Debugging an evaluation

```ts
const toggle = createToggleClient({ sdkKey: process.env.TOGGLE_SDK_KEY, debug: true });
toggle.bool('new-checkout', false, { key: 'user_42', attributes: { plan: 'pro' } });
// [toggle] "new-checkout" = true (variation "on", RULE_MATCH, rule "pro-users", bucket 4211) for user "user_42"
```

Debug lines include the context key and kind, never attribute values. Turn `debug` off in production.
To send the client's errors and ruleset updates to your own logger without per-evaluation lines:

```ts
createToggleClient({ sdkKey, logger: { info: (m) => log.info(m), error: (m) => log.error(m) } });
```

## Verifying rulesets

Every ruleset Toggle serves is signed with an Ed25519 key that belongs to the environment. The
signature covers the canonical JSON of the ruleset and arrives in `X-Toggle-Signature: ed25519=<signature>`
(and inside each streamed event). Copy the environment's public key from the Environments page, or read it
from `GET /api/v1/sdk/verify` (`signingPublicKey`), and give it to the client:

```ts
const toggle = createToggleClient({
  sdkKey: process.env.TOGGLE_SDK_KEY,
  signingPublicKey: process.env.TOGGLE_SIGNING_PUBLIC_KEY, // e.g. "Xk3v...", 43 characters
});
```

With a public key set, the client rejects any ruleset from the network, the stream or `storage` that is not
signed by that key, reports `SIGNATURE_INVALID` through `onError`, and keeps serving the last ruleset it
verified. `bootstrap` rulesets come from your own code and are not checked. If the environment's key is
rotated, the error says which key signed the ruleset and which one you configured: update
`signingPublicKey`.

You can also verify by hand with the engine:

```ts
import { verifyRulesetEd25519 } from '@x1991/toggle-sdk';

const res = await fetch('https://toggle.x1991labs.com/api/v1/sdk/ruleset', {
  headers: { Authorization: `Bearer ${key}` },
});
const ruleset = await res.json();
const ok = await verifyRulesetEd25519(ruleset, res.headers.get('X-Toggle-Signature')!, publicKey);
```

## Offline mode and tests

`offline: true` never touches the network. Use it for previews, air-gapped runs, or a fixed ruleset:

```ts
const toggle = createToggleClient({ offline: true, bootstrap: rulesetFromDisk });
```

For unit tests, `createTestClient` gives you a client with the same API that serves fixed values,
synchronously, with no network or telemetry:

```ts
import { createTestClient } from '@x1991/toggle-sdk/testing';

const toggle = createTestClient({ flags: { 'new-checkout': true, 'rate-limit': 60 } });
toggle.bool('new-checkout', false); // true
toggle.setFlag('new-checkout', false); // notifies hooks and change listeners

// Pin details for code that reads reasons or variations:
createTestClient({
  flags: { checkout: 'treatment' },
  details: { checkout: { variation: 'b', reason: 'RULE_MATCH', ruleId: 'beta' } },
});
```

Missing flags and wrong default types behave exactly as in production. `createTestClient<ToggleFlags>()`
checks keys and values like a typed client.

## When the client starts

Creating a client does no network work and sets no timers. It starts the first time you call `ready()`,
`waitForInitialization()`, `start()`, `subscribe()`, or evaluate a flag. That keeps it safe to create at module
scope in runtimes that forbid I/O there, such as Cloudflare Workers.

## How updates arrive

- **Polling.** Each poll sends `If-None-Match`, so an unchanged ruleset costs a `304`. After a failure the next
  poll waits longer (exponential backoff with jitter). A `429` or `503` waits at least as long as its
  `Retry-After` header.
- **First fetch.** If the first fetch fails it is retried a few times with backoff, even when
  `refreshIntervalMs` is `0`. If nothing loads, `ready()` resolves with `status: 'error'` and flags return
  their defaults.
- **Rejected key.** On `401` or `403` the client stops all network activity and calls `onError` with
  `SDK key rejected (401). Check TOGGLE_SDK_KEY.` Fix the key and create a new client.
- **Streaming.** The server closes each stream after about 25 seconds, and the client reconnects. After
  errors it backs off (up to about 30 seconds, with jitter) and honours the server's `retry:` field. While the
  stream is connected, polling is paused. While it is down, polling continues as a fallback.
- **Ordering.** A ruleset older than the one already loaded is ignored, whichever path it came from.

## Runtimes

**Browser.** Use a client key and cache the ruleset so a reload works offline:

```ts
const toggle = createToggleClient({
  sdkKey: 'tgl_cli_...',
  context: { key: userId },
  storage: window.localStorage,
  streaming: true,
});
toggle.onFlagChange('new-nav', () => renderNav());
```

**Deno and Bun.** Same as Node.js: `createToggleClient({ sdkKey: Deno.env.get('TOGGLE_SDK_KEY') })` or
`process.env.TOGGLE_SDK_KEY`. Await `close()` before exiting.

**Next.js.** See [React hooks](./sdk-react.md) for `getToggleSnapshot` and `ToggleNextProvider`.

## Telemetry

Telemetry sends only counts: flag key, variation key and how many times it was served. Targeting keys,
emails and other context attributes never leave your process. [Feature flags without sending user data](/guides/feature-flags-without-sending-user-data) lists every request the SDK makes.

- Counts are sent in batches of at most 500 entries.
- If the server rejects a batch (a `4xx` other than `429`) it is dropped and reported once through `onError`.
- On `429`, `5xx` or a network error the counts are kept and sent with the next flush. The buffer is capped,
  so a long outage cannot grow memory without bound.
- In browsers, the client also flushes on `pagehide` using `fetch` with `keepalive`. This is best effort.
- In Node.js, call `await toggle.close()` before the process exits, or the last counts are lost.

## Cloudflare Workers

Create the client on the first request (environment bindings are only available then), turn off
background timers, and do the periodic work inside `ctx.waitUntil`:

```ts
import { createToggleClient, type ToggleClient } from '@x1991/toggle-sdk';

interface Env {
  TOGGLE_SDK_KEY: string;
}

let toggle: ToggleClient | undefined;
let lastSync = 0;

function getToggle(env: Env): ToggleClient {
  toggle ??= createToggleClient({
    sdkKey: env.TOGGLE_SDK_KEY,
    refreshIntervalMs: 0, // no timers between requests
    telemetryFlushIntervalMs: 0, // flushed below instead
  });
  return toggle;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const toggle = getToggle(env);
    await toggle.ready();

    const userId = request.headers.get('x-user-id') ?? 'anonymous';
    const enabled = toggle.bool('new-checkout', false, { key: userId });

    // At most every 30 seconds per isolate: check for a new ruleset and send counts.
    if (Date.now() - lastSync > 30_000) {
      lastSync = Date.now();
      ctx.waitUntil(Promise.all([toggle.refresh(), toggle.flushTelemetry()]));
    }

    return new Response(enabled ? 'new checkout' : 'old checkout');
  },
};
```

Counts still buffered when an isolate is evicted are lost. Keep `streaming` off in Workers. The guide to [feature flags in Cloudflare Workers](/guides/feature-flags-cloudflare-workers) covers cold starts, KV and how fast changes arrive.

## Errors

`onError` receives `ToggleError` objects. `error.code` is one of `UNAUTHORIZED`, `HTTP_ERROR`,
`NETWORK_ERROR`, `INVALID_RULESET`, `SIGNATURE_INVALID`, `SIGNING_KEY_INVALID`, `NOT_CONFIGURED`, `TIMEOUT`,
`CLOSED` or `TELEMETRY_REJECTED`, and `error.status` holds the HTTP status when there was one.

Evaluation details can also carry `errorCode: 'BUCKET_BY_MISSING'` without being an error: the flag's
default rollout buckets by an attribute (for example `orgId`) that the context does not have, so the flag's
off variation was served. Add the attribute to the context to put it in the rollout.

## Rate limits

The API allows 600 requests per minute per SDK key and IP address. Polling every 30 seconds plus a stream
reconnect every 25 seconds stays far below that for one process.
