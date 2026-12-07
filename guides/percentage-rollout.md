---
title: How to do a percentage rollout
description: Roll a change out to 1% of users, then 10%, then everyone. How sticky bucketing works, why raising the percentage keeps people in, and what to watch.
order: 4
howto: true
---

# How to do a percentage rollout

Put the change behind a flag, give every user a stable key, and serve the new version to a small percentage before raising it in steps. Toggle hashes the flag key, a salt and the user's key into one of 100,000 buckets, so each user keeps the same answer on every request and on every server, and raising the percentage only adds people: nobody who already had the new version loses it. If something breaks, turning the flag off sends everyone back to the old version on the SDK's next update (about 30 seconds by default), with no deploy.

## How the bucketing works

For each user, Toggle computes:

```text
bucket = murmur3_32("${flagKey}:${salt}:${userKey}", 0) % 100000
```

A rollout of 10% serves the new variation to buckets 0 to 9,999 and the old one to the rest. That gives you three useful properties:

- **Sticky.** The same key always lands in the same bucket, so a user doesn't flip between versions on reload. The hash is pinned in the engine, so Node.js, Cloudflare Workers, browsers and the Python SDK all agree.
- **Raising only adds.** Going from 10% to 25% extends the range to bucket 24,999. Everyone in 0 to 9,999 is still in.
- **Independent per flag.** The flag key is part of the hash, so the 10% who get one flag are not the same 10% who get another.

The percentage can be as small as 0.001%. The check runs in your process, so a rollout adds no request per evaluation.

## 1. Wrap the change in a flag

Create the flag. New flags start off in every environment:

```bash
npx -y @x1991/toggle-cli flags create new-checkout --name "New checkout"
```

Check it where the code paths split, with the current behaviour as the default:

```ts
import { createToggleClient } from '@x1991/toggle-sdk';

const toggle = createToggleClient({ sdkKey: process.env.TOGGLE_SDK_KEY });
await toggle.ready();

export function checkout(user: { id: string; plan: string }) {
  if (toggle.bool('new-checkout', false, { key: user.id, attributes: { plan: user.plan } })) {
    return newCheckout(user);
  }
  return oldCheckout(user);
}
```

The `key` is what gets bucketed, so it must be the same for one person everywhere: their user id, not a session or request id. Ship this with the flag off.

## 2. Set the percentage, then turn the flag on

Order matters. A new boolean flag serves `on` to everyone once it is turned on, so set the rollout first:

```bash
npx -y @x1991/toggle-cli flags rollout new-checkout --env production --percent 1 --yes
npx -y @x1991/toggle-cli flags on new-checkout --env production --yes
```

`flags rollout` serves the flag's first variation (`on` for a boolean flag) to that percentage and the second to everyone else. `--yes` is needed because production changes affect real users. In the dashboard, the same setting is **Everyone else** on the flag page, where you can also split between more than two variations.

To try it on your own account before any real user, add yourself as a target:

```bash
npx -y @x1991/toggle-cli flags target new-checkout --env production --variation on --add user_123 --yes
```

Targets are checked before the rollout, so you get the new version whatever your bucket.

## 3. Raise it in steps

Raise the percentage by hand when you are happy with what you see:

```bash
npx -y @x1991/toggle-cli flags rollout new-checkout --env production --percent 10 --yes
```

Or plan the whole ramp once and let Toggle take each step on time:

```bash
npx -y @x1991/toggle-cli flags ramp new-checkout --env production \
  --steps "1%:now,10%:tomorrow 09:00,50%:fri 09:00,100%:mon 09:00" --yes
```

A plan has up to 10 steps, at least 15 minutes apart, and percentages can only stay the same or go up. `--preset week` is 1% now, 10% after a day, 50% after three days and 100% after a week. You can pause, resume or cancel it at any time with `toggle flags ramp pause <key> <plan-id>` (or `resume`, `cancel`); `toggle flags ramps <key>` lists plans and their ids. See [gradual rollouts](/docs/gradual-rollouts) for how steps go live.

## 4. Watch the right numbers while you ramp

Toggle tells you how often each variation was served, not whether it works. Compare the two groups in the tools you already have. The easiest way is to record the variation next to your errors and metrics:

```ts
const detail = toggle.evaluate('new-checkout', false, { key: user.id });
logger.info('checkout started', { variation: detail.variation, reason: detail.reason });
```

Before each step, look at error rates, latency, and the business number the change is for (completed checkouts, sign-ups), split by variation. Small percentages are noisy: at 1% you are mostly looking for crashes, not a 2% change in conversion.

If the new version misbehaves:

- `toggle flags off new-checkout --env production` sends everyone to the off variation. Turning a flag off never needs `--yes`.
- `toggle flags ramp pause new-checkout <plan-id>` stops the plan where it is.

## 5. Finish at 100% and remove the flag

When the new version has served everyone for a while, delete the old code path and then archive the flag. The steps are in [removing old feature flags](/guides/remove-old-feature-flags).

## Rolling out by company instead of by user

To give everyone at a company the same answer, bucket by an attribute instead of the key. Pass the attribute in the context:

```ts
toggle.bool('new-billing', false, { key: user.id, attributes: { orgId: user.orgId } });
```

and set the rollout's `bucketBy` through the [REST API](/docs/rest-api) (`PUT .../flags/{flag}/environments/{env}`):

```json
{
  "defaultServe": {
    "kind": "rollout",
    "bucketBy": "orgId",
    "weights": [
      { "variation": "on", "weight": 10000 },
      { "variation": "off", "weight": 90000 }
    ]
  }
}
```

Weights are out of 100,000, so 10,000 is 10%. A context without `orgId` is outside the rollout and gets the flag's off variation; Toggle never falls back to the user key, because that would split a company across both versions.

## Reshuffling who is in

Each flag has a salt per environment. Changing it moves everyone to a new bucket, which is useful when you restart a failed rollout and want a different 1% to go first. Send `{"rotateSalt": true}` in the same `PUT` request. Don't do it mid-rollout: people would move in and out of the new version.

## Mistakes to avoid

- **No key, or a shared one.** A context without a real key (for example the client's default `anonymous`) puts everyone in the same bucket, so the rollout is all or nothing.
- **A different key on the server and in the browser.** The two sides then disagree about who is in.
- **Turning the flag on before setting the percentage**, which serves the new version to everyone.
- **Lowering the percentage to "pause".** It takes the new version away from the people at the top of the range. Pause the plan, or turn the flag off.

## When Toggle is the wrong tool

If you want the tool to tell you which variation won, with statistical significance, Toggle doesn't do experiment analysis. It splits traffic and reports counts per variation; you compare outcomes in your analytics or data warehouse.

## Related

- [Gradual rollouts](/docs/gradual-rollouts): plans, presets, pausing and permissions.
- [Concepts](/docs/concepts): the full evaluation order, from kill switch to rollout.
- [Kill switches](/guides/kill-switch): turning a risky path off fast.
- [Toggle compared with LaunchDarkly](/compare/launchdarkly) on rollouts and experiments.
