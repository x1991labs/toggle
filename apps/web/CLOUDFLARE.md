# Toggle on Cloudflare Workers

Toggle runs as a single OpenNext-built Next.js 16 application on Cloudflare Workers (`toggle.x1991labs.com`), using:

- **Hyperdrive + Supabase PostgreSQL**: Control-plane state and compiled `toggle.ruleset_snapshots` (plus the shared `x1991` schema).
- **Workers KV (`TOGGLE_RULESETS`)**: Low-latency edge cache for compiled server and client rulesets, keyed by `env:<id>:server` and `env:<id>:client`.
- **R2 (`TOGGLE_SNAPSHOTS`)**: Optional immutable snapshot archive for historical ruleset versions.
- **Workers Rate Limiting (`SDK_RATE_LIMITER`, `AUTH_RATE_LIMITER`)**: Edge rate protection.

## Pre-deploy checklist

1. Provision Hyperdrive, KV namespace (`TOGGLE_RULESETS`), and R2 bucket (`TOGGLE_SNAPSHOTS`), and replace the placeholder IDs in `wrangler.jsonc`.
2. Apply `supabase/migrations/20261205000000_x1991_platform.sql` and `supabase/migrations/20261205000100_toggle_product.sql` to staging, then production.
3. Put secrets via `wrangler secret put <NAME> --env <staging|production>` (`DATABASE_URL`, `CLERK_SECRET_KEY`, `TOGGLE_SIGNING_SECRET`, `STRIPE_SECRET_KEY` test-mode first, `RESEND_API_KEY`, `CRON_SECRET`).
4. Explicitly decide which release gates to open (`TOGGLE_PUBLIC_REGISTRATION=1`, `TOGGLE_SDK_DELIVERY=1`). Keep `TOGGLE_ALLOW_LIVE_BILLING` unset until incorporation and Stripe verification are complete.
