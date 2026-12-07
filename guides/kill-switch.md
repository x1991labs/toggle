---
title: Feature flag kill switches
description: Wrap risky code in a flag you can turn off without a deploy: which default to pick, what happens when Toggle is unreachable, and how fast a flip arrives.
order: 5
---

# Feature flag kill switches

A kill switch is a flag around risky code that you can turn off in production without a deploy: `toggle flags off <flag> --env production`, a switch in the dashboard, or one API call. Running SDKs pick up the change on their next update, about 30 seconds with the default polling or a few seconds with streaming, and from then on every check returns the safe path. If Toggle itself can't be reached, the SDK keeps serving the last rules it loaded, and before any rules have loaded it returns the default you passed, so choose that default for the worst case.

## Two kinds of kill switch

- **Release flags.** You ship a new code path behind a flag and leave it on while it settles. If it misbehaves, you turn it off and everyone is back on the old path. Once it has been stable for a while, you delete the old path and the flag. These are temporary, which is the default when you create a flag.
- **Operational switches.** Long-lived flags around things that can fail or get expensive: a third-party API, recommendations, search, an export job. They stay in the code so you can shed load during an incident. Create them as permanent so cleanup tools don't suggest removing them:

```bash
npx -y @x1991/toggle-cli flags create recommendations --name "Recommendations" --permanent
```

## Wrapping the code

```ts
import { createToggleClient } from '@x1991/toggle-sdk';

export const toggle = createToggleClient({ sdkKey: process.env.TOGGLE_SDK_KEY });

export async function productPage(user: { id: string }, productId: string) {
  const product = await loadProduct(productId);

  // Operational switch: on in normal operation.
  const related = toggle.bool('recommendations', true, { key: user.id })
    ? await loadRecommendations(productId).catch(() => [])
    : [];

  return { product, related };
}
```

Check the flag at the point where the risky work starts, every time, rather than once at startup. A value read at boot and stored in a variable won't change when you flip the flag.

## Choosing the default

The default (the second argument) is returned only when the SDK has no answer: before the first ruleset has loaded, or if the flag doesn't exist in it. When the flag exists and is off, the SDK returns the flag's off variation, whatever the default.

So the default answers one question: if your app starts while Toggle is unreachable, what should it do?

- For a release flag around new code, use `false`. An app that can't reach Toggle runs the code you trusted yesterday.
- For an operational switch around a feature that normally works, use `true`. The feature keeps working if Toggle is down, and you can still switch it off once Toggle answers.

## What happens when Toggle is unreachable

Evaluation never throws and never waits on the network, so an outage at Toggle can't slow down or break a flag check.

- **The process already has rules.** It keeps using them. Polling continues in the background, backing off after failures, and picks up changes once Toggle answers again.
- **The process is starting.** `await toggle.ready()` waits up to 5 seconds (pass another timeout if you like), then resolves with `status: 'timeout'` or `'error'` instead of throwing. Flags return their defaults until rules arrive.
- **A browser with `storage: window.localStorage`.** It starts from the last ruleset it saved.

The one thing you can't do during an outage at Toggle is flip a flag: your servers need to reach Toggle to see the change. Toggle's status is at [status.x1991labs.com](https://status.x1991labs.com).

## How fast a flip reaches running code

| Where the SDK runs | How it learns about the change | Typical delay |
| --- | --- | --- |
| Node.js, Bun, Deno | Polls every 30 seconds (`refreshIntervalMs`) | Up to about 30 seconds |
| Node.js with `streaming: true` | Server-sent events, polling as a fallback | A few seconds |
| Browser with `streaming: true` | Server-sent events | A few seconds |
| Cloudflare Workers | `refresh()` in `ctx.waitUntil`, every 30 seconds per isolate | About 30 seconds once a request arrives |
| Python | Polls every 30 seconds (`refresh_interval`); no streaming | Up to about 30 seconds |

Lower the polling interval if 30 seconds is too long for you. Each poll sends the ETag it has, so an unchanged ruleset costs a `304` with no body. The API allows 600 requests per minute per SDK key and IP address.

## Flipping it

From a terminal:

```bash
npx -y @x1991/toggle-cli flags off recommendations --env production
```

Turning a flag on in a protected environment needs `--yes`; turning one off never does. If your environment requires reviewed changes, turning a flag off still goes live straight away, so an incident never waits for a review. In a protected environment you need the admin role, as for any change there.

Other ways to flip it:

- the switch on the flag's page in the dashboard;
- `toggle flags bulk off checkout-v2 search-v2 --env production` for several flags at once;
- `toggle flags schedule recommendations --env production --at "today 18:00" --off` to turn it off later;
- the `set_flag_enabled` tool in the [MCP server](/docs/mcp), so a coding agent can do it, again with no confirmation needed to turn off.

Every flip is in the audit log with who made it, and `toggle flags history <flag>` shows the latest ones.

## Testing the switch

Test both paths before you need them. With the test client, no network is involved:

```ts
import { createTestClient } from '@x1991/toggle-sdk/testing';

const toggle = createTestClient({ flags: { recommendations: true } });
// run the page: related products are loaded
toggle.setFlag('recommendations', false);
// run it again: no call to the recommendations service
```

It is also worth flipping a new switch off in staging once, to see that the page still renders without the feature.

## Mistakes to avoid

- **Reading the flag once at startup.** The flip then needs a restart, which defeats the point.
- **A default that turns the feature off** for an operational switch, so a cold start during an outage at Toggle disables a feature that was fine.
- **Logic that only works with the flag on.** If the "off" path was never run, it may not work when you need it.
- **Turning the flag back on to "test" in production.** Check in staging, or target yourself first.

## When Toggle is the wrong tool

A flag changes what your code does; it doesn't stop traffic. If you need to block requests before they reach your app, or rate limit an abusive client, do that at your load balancer, CDN or API gateway.

## Related

- [Concepts](/docs/concepts): evaluation order, and why off always wins.
- [Change approvals](/docs/change-approvals): reviews, and why turning off is exempt.
- [Percentage rollouts](/guides/percentage-rollout): ramping a release flag up before it needs a kill switch.
- [Removing old feature flags](/guides/remove-old-feature-flags): cleaning up release flags once they are done.
