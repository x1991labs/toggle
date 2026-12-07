---
title: Feature flags in Cloudflare Workers
description: Check feature flags in a Cloudflare Worker with no network call per request: where the SDK key goes, caching the rules per isolate, and cold starts.
order: 1
---

# Feature flags in Cloudflare Workers

Create the Toggle client on the first request, keep it in a module-level variable, and every later request in that isolate checks flags in memory with no network call. The client downloads your environment's rules once, refreshes them inside `ctx.waitUntil` at most every 30 seconds, and returns the default you pass if Toggle can't be reached. You don't need KV, Durable Objects or a cache of your own.

## How it works

`@x1991/toggle-sdk` fetches a ruleset: a JSON document with every flag in the environment, its targeting rules and its rollout percentages. Evaluating a flag runs those rules against the user you pass, in your Worker, so `toggle.bool(...)` is a function call that never waits on the network. The SDK uses only `fetch` and Web Crypto, so it needs no compatibility flags.

Workers reuse an isolate for many requests, so a client stored in a module-level variable survives between them. That is the cache. Each isolate downloads the ruleset once, on its first request, and then only asks whether it changed.

## 1. Put the SDK key in a secret

Workers code never reaches a browser, so use a server key (`tgl_srv_...`). The CLI writes it into `.dev.vars` for local development without printing it:

```bash
npx -y @x1991/toggle-cli login
npx -y @x1991/toggle-cli keys create --env development --kind server --write .dev.vars
npx -y @x1991/toggle-cli verify --file .dev.vars
```

Make sure `.dev.vars` is in `.gitignore`. For the deployed Worker, create a key for your production environment and store it as a secret, pasting it into the prompt yourself:

```bash
npx wrangler secret put TOGGLE_SDK_KEY
```

## 2. Create the client once per isolate

Secrets arrive as `env` on each request, and Workers don't allow network calls at the top level of a module, so create the client lazily. Creating it does no network work; it starts on the first `ready()` or flag check.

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
    telemetryFlushIntervalMs: 0, // counts are sent below instead
  });
  return toggle;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const toggle = getToggle(env);
    await toggle.ready(1000);

    const userId = request.headers.get('x-user-id') ?? 'anonymous';
    const newCheckout = toggle.bool('new-checkout', false, {
      key: userId,
      attributes: { country: String(request.cf?.country ?? 'unknown') },
    });

    // At most every 30 seconds per isolate: check for new rules and send counts.
    if (Date.now() - lastSync > 30_000) {
      lastSync = Date.now();
      ctx.waitUntil(Promise.all([toggle.refresh(), toggle.flushTelemetry()]));
    }

    return new Response(newCheckout ? 'new checkout' : 'old checkout');
  },
};
```

Replace the `x-user-id` header with however your Worker knows who the user is: a session, a JWT claim or a cookie. The `key` must be stable for the same person, because percentage rollouts bucket on it. The `country` attribute is there to show that anything on the request can feed a targeting rule; `request.cf.country` is set by Cloudflare.

## What happens on a cold start

When a new isolate starts, `toggle.ready(1000)` makes one request to Toggle for the ruleset and waits for it. Once it is loaded, the isolate never waits again.

If Toggle is slow or unreachable, `ready()` resolves after the timeout you passed instead of throwing, and every flag returns its default until the rules arrive. Without an argument the timeout is 5 seconds; the example uses 1 second so a cold isolate never holds a request for long. Pick the default for each flag so that this case is safe: usually the current behaviour.

Every isolate loads its own copy. Cloudflare runs many isolates across its locations, so a busy Worker makes one ruleset request per new isolate plus one conditional request per active isolate every 30 seconds. An unchanged ruleset costs a `304` with no body.

## How fast a change reaches your Worker

`toggle.refresh()` sends the ETag it already has and replaces the rules only if they changed. With the 30-second check above, an isolate that is serving traffic picks up a flip within about 30 seconds of its next request. An idle isolate has nothing to update until a request arrives, and then the check runs.

Lower the `30_000` if you need faster changes, at the cost of more requests. Leave `streaming` off in Workers: a stream holds a connection open, and an isolate isn't guaranteed to stay alive between requests.

## Do you need KV or Durable Objects?

No. The ruleset lives in the isolate's memory, which is fast enough and costs nothing. KV would add a read to every request to save one fetch per cold start.

There is one case where KV helps: you want a cold isolate to have rules even when Toggle is unreachable. The client accepts a `storage` adapter, saves each new ruleset there and reads it back on start. With a KV binding named `FLAGS_KV` (add `FLAGS_KV: KVNamespace` to `Env`):

```ts
const kvStorage = (kv: KVNamespace) => ({
  getItem: (key: string) => kv.get(key),
  setItem: (key: string, value: string) => kv.put(key, value),
});

toggle ??= createToggleClient({
  sdkKey: env.TOGGLE_SDK_KEY,
  refreshIntervalMs: 0,
  telemetryFlushIntervalMs: 0,
  storage: kvStorage(env.FLAGS_KV),
});
```

Each isolate writes to KV when the rules change, so this costs KV writes. Most Workers don't need it.

## Telemetry

The client counts how often each flag served each variation and sends only those counts: flag key, variation key and a number. User keys and attributes stay in the Worker. `flushTelemetry()` inside `waitUntil` sends them without delaying the response. Counts still buffered when an isolate is evicted are lost, which only affects the usage numbers in your dashboard.

## Mistakes to avoid

- **Creating the client inside `fetch`.** Each request would download the ruleset again, and the API allows 600 requests per minute per SDK key and IP address.
- **Calling `ready()` without a timeout on a hot path.** It is bounded (5 seconds by default), but pass the time you can afford.
- **Background timers.** Keep `refreshIntervalMs: 0` and `telemetryFlushIntervalMs: 0`, and do the periodic work in `waitUntil` as shown.
- **A context key that changes between requests**, such as a request id. Users would land in a different rollout bucket each time.

## When Toggle is the wrong tool

If you need experiment statistics (conversion rates, significance), Toggle doesn't compute them: it serves flags and rollouts, and you analyse results in your own analytics. If your rules must never leave your own infrastructure, you can run Toggle yourself on Workers and Postgres; see [running it yourself](/docs/self-hosting).

## Related

- [JavaScript SDK](/docs/sdk-javascript): every client option and method.
- [Percentage rollouts](/guides/percentage-rollout): how bucketing works when you ramp up.
- [Kill switches](/guides/kill-switch): turning a risky path off fast.
- [Toggle compared with LaunchDarkly](/compare/launchdarkly), including where flags are evaluated.
