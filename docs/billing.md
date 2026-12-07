---
title: Plans and billing
description: What each plan includes, how Team's usage billing counts evaluations, and where to see what you'll pay.
order: 11
---

# Plans and billing

| Plan | Price | Evaluations |
|---|---|---|
| Free | $0 | 100,000 a month (soft limit) |
| Pro | $9.99 a month, one person | 1,000,000 a month (soft limit) |
| Team | $19.99 per seat a month | 5,000,000 a month included, then $2 per extra million |

## What counts as an evaluation

One evaluation is one time your code asks an SDK for a flag's value: `bool('new-checkout', false)` in a loop that runs 1,000 times is 1,000 evaluations. Every environment and every flag in the workspace counts toward the same total.

SDKs don't call Toggle for each one. They count evaluations in memory and send the counts in small batches: flag key, variation, day and a number, nothing about your users. Those counts drive the usage charts, and on Team they are also what you're billed on.

## Going over on Free and Pro

Nothing breaks. The limit is soft: flags keep evaluating, Settings shows that you're over, and SDK responses carry an `X-Toggle-Quota-Warning` header.

## How Team usage billing works

- **Seats** are billed up front each month, as before.
- **Evaluations** are added up over your billing period, which runs from the day you subscribed to the same day next month. The first 5,000,000 are included. Everything above costs $2 per million, charged on the next invoice. 5,500,000 evaluations in a period costs $1 extra.
- **Counting happens once a day.** A couple of hours after each UTC day ends, Toggle sends that day's total to Stripe. Each day is sent once.
- **Settings shows the running total** for the current billing period and what the extra would cost so far. It is an estimate: counts are per UTC day, so the first and last day of a period may land on either side. The invoice is the final word.
- **There is no cap.** Team never stops serving flags because of volume. If you expect a big jump, look at Settings after a day or two.

### Keeping the count down

Evaluations scale with how often your code asks for a flag, not with how many people use your app. If a hot path checks a flag per request or per item, read it once and pass the value along. The usage chart on each flag shows which ones are busiest.

## Changing or cancelling

Open **Settings** in your workspace. Admins can switch plans there; paid plans are managed in the Stripe billing portal (**Manage billing**), including invoices, payment method and cancellation.

## Running your own Toggle

Usage billing turns on when the Worker has Stripe configured and these are set:

| Variable | What it is |
|---|---|
| `STRIPE_PRICE_TEAM` | The per-seat Team price |
| `STRIPE_PRICE_TEAM_EVALUATIONS` | A metered price on a billing meter, tiered: the allowance at $0, then the per-evaluation rate |
| `STRIPE_METER_EVENT` | The meter's event name (default `toggle_evaluations`), summing values |
| `TOGGLE_QUOTA_TEAM_EVALS` | The allowance shown in the app (default 5,000,000) |
| `TOGGLE_TEAM_OVERAGE_CENTS_PER_MILLION` | The rate shown in the app (default 200) |

The last two only change what the app displays and estimates; Stripe bills by the price. Keep them in step.
