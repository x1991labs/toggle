---
title: Local development and self-hosting
description: Run Toggle locally with zero external accounts, or deploy on Cloudflare Workers + Supabase.
order: 8
---

# Local development and self-hosting

Every external provider sits behind an adapter with a credential-free local substitute:

| Port | Production | Local substitute |
|---|---|---|
| Database | Supabase PostgreSQL (via Hyperdrive) | In-process PGlite |
| Identity | Clerk Organizations | Signed local dev session cookie |
| Ruleset cache | Cloudflare Workers KV + R2 | In-memory store |
| Billing | Stripe (test mode unless gated) | Instant local plan switcher |
| Email | Resend | `x1991.email_outbox` table |

## Running locally

```bash
npm install
npm test
npm run seed
npm run dev
```

Release gates (`TOGGLE_PUBLIC_REGISTRATION`, `TOGGLE_SDK_DELIVERY`, `TOGGLE_ALLOW_LIVE_BILLING`) all require the exact value `1` to open in production.

## Deploying to Cloudflare

Set your production values in `apps/web/wrangler.jsonc` and as Worker secrets, sign in with `npx wrangler login`, then run:

```bash
npm run cf:deploy:production -w @x1991/toggle-web
```

This builds the engine and SDK, builds the worker with OpenNext, checks the output for leaked secrets and deploys it. Add `-- --dry-run` to do everything except the upload. `cf:deploy:staging` deploys the staging environment the same way.

## Scheduled flag changes

Scheduled changes are applied by whichever comes first: an SDK request to that environment (checked at most every 15 seconds), someone opening the flag in the dashboard, or the Worker's 15-minute cron trigger in `wrangler.jsonc`, which calls `/api/internal/cron`. Each change runs exactly once, however many of these race.

To run them from your own scheduler instead, set `TOGGLE_CRON_SECRET` (16 characters or more) and call:

```bash
curl -X POST https://your-toggle.example.com/api/internal/schedules/run \
  -H "X-Toggle-Cron-Secret: $TOGGLE_CRON_SECRET"
```

## Keep `TOGGLE_SIGNING_SECRET` stable

Each environment's Ed25519 signing key is stored sealed with a key derived from `TOGGLE_SIGNING_SECRET`. If you change the secret, publishing fails with a clear error until you put the old one back or rotate the environments' signing keys.
