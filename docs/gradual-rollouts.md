---
title: Gradual rollouts
description: Plan a ramp like 1% now, 10% tomorrow, 50% Friday and 100% next Monday, and Toggle moves "everyone else" through it on schedule. Pause or cancel any time.
order: 2.5
---

# Gradual rollouts

A gradual rollout plan moves one flag's **everyone else** setting in one environment through a list of percentages on a schedule. You describe the ramp once, for example 1% now, 10% tomorrow at 09:00, 50% on Friday and 100% next Monday, and Toggle publishes each step when its time comes.

For how bucketing keeps users in as the percentage rises, and what to watch while you ramp, see [how to do a percentage rollout](/guides/percentage-rollout).

On the flag page, open **Everyone else** and choose **Plan a gradual rollout…**. Pick a preset or write your own steps; times are in your time zone. While a plan is active, a card at the top of the page shows where it is, when the next step goes live, and buttons to pause, resume or cancel it.

## What a step does

Each step sets **everyone else** to a percentage split between two variations:

- For a boolean flag, `on` for the step's percentage and `off` for the rest.
- For any other flag, you choose the variation to roll out and what the rest get (by default, the off variation).

The rolled-out variation always comes first in the split, so with the same bucketing attribute everyone who got it at 10% still gets it at 50%. A step at 100% sets everyone else to that variation outright, and a step at 0% to the other one.

A plan only changes **everyone else**. Individual targets, rules and prerequisites still apply first, and while targeting is off in the environment everyone gets the off variation, whatever the plan says.

## Rules for a plan

- Up to **10 steps**.
- Percentages can stay the same or go up, never down. Up to three decimal places, so 0.5% works.
- Times must be in the future, in order, and at least **15 minutes apart**. Plans can run up to a year ahead.
- Only the first step can be **now**; it goes live as soon as you save the plan.
- One running or paused plan per flag and environment. Cancel it to plan another.

## When steps go live

Steps go live the same way [scheduled changes](/docs/rest-api) do: the first time your SDKs, the dashboard or the 15-minute cron ask after the step's time. With regular traffic that is within seconds; without any, within 15 minutes. Each step goes live exactly once, even when many servers ask at the same moment, and steps of one plan always go live in order.

Toggle never takes two steps of one plan within 15 minutes of each other, and takes at most one step per check. If a step is late, the next one waits until 15 minutes after it.

## Pause, resume and cancel

- **Pause** stops future steps. Nothing that already went live changes.
- **Resume** carries on with the remaining steps at their planned times; it doesn't move them. Steps whose time passed while the plan was paused are caught up **one at a time, 15 minutes apart**, starting straight away. A plan paused at 10% with its 50% and 100% steps overdue goes to 50% when you resume and to 100% fifteen minutes later, not straight to 100%. If you'd rather slow down, cancel and plan the rest again.
- **Cancel** skips the remaining steps. Everyone else keeps what the last step set.

## Changes made by hand

If someone changes **everyone else** while a plan is running, from the flag page, the API, a copy from another environment or a scheduled change, the plan pauses instead of overwriting them, and the flag page says so. Changes to targets, rules or the on/off switch don't pause it.

When you resume, the next step replaces the hand-made change. To keep it, cancel the plan instead.

If a step can't be published, for example because a variation was renamed, the step is marked failed and the plan pauses with the reason. Fix the flag and resume to carry on from the next step.

## Permissions

- Members can plan, pause, resume and cancel rollouts. Viewers can see them.
- In a protected environment, all of that needs an admin, the same as changing targeting.
- In an environment where changes need review, only admins can plan a rollout. Its steps then go live without a further review each, because an admin planned them.

Every step is recorded in the audit log as one entry, for example `Rollout plan moved "new-checkout" to 25% in production (step 3 of 4, planned by ada@example.com)`, as are planning, pausing, resuming, cancelling and finishing.

## From the API

```bash
curl -X POST https://toggle.x1991labs.com/api/orgs/acme/projects/web/flags/new-checkout/rollout-plans \
  -H "Authorization: Bearer $TOGGLE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "environment": "production",
    "steps": [
      { "percentage": 1, "at": "now" },
      { "percentage": 10, "at": 1765530000000 },
      { "percentage": 50, "at": 1765789200000 },
      { "percentage": 100, "at": 1766134800000 }
    ]
  }'
```

`at` is epoch milliseconds. The answer is the plan, with each step's `status` (`pending`, `applied`, `skipped` or `failed`) and `nextStepAt`. List plans with `GET …/rollout-plans`, and pause, resume or cancel with `POST …/rollout-plans/{plan}/pause`, `POST …/rollout-plans/{plan}/resume` and `DELETE …/rollout-plans/{plan}`. The [REST API reference](/docs/rest-api) has the details.
