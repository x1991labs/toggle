# Toggle

**Ship when you're ready.**

Edge-first feature flags and progressive rollouts for independent developers and small engineering teams. An x1991 Labs product (`toggle.x1991labs.com`).

## Architecture

Toggle separates **control-plane edits** from **runtime flag evaluation**:

1. **Deterministic Evaluation Engine (`packages/engine`, `@x1991/toggle-engine`)** — zero-dependency TypeScript engine implementing pinned MurmurHash3-x86-32 percentage bucketing, prerequisite chains with cycle detection, segment targeting, semantic version comparisons, canonical SHA-256 ETags, and per-environment Ed25519 ruleset signing.
2. **SDK (`packages/sdk`, `@x1991/toggle-sdk`)** — local evaluation in Node, Cloudflare Workers, and browsers with ETag/`304` conditional caching, optional SSE streaming (`/api/v1/sdk/stream`), React 19 hooks (`@x1991/toggle-sdk/react`), an OpenFeature provider (`@x1991/toggle-sdk/openfeature`), Next.js helpers (`@x1991/toggle-sdk/next`), a test client (`@x1991/toggle-sdk/testing`), and privacy-safe counts-only telemetry.
3. **CLI (`packages/cli`, `@x1991/toggle-cli`) and MCP server (`packages/mcp`, `@x1991/toggle-mcp`)** — the `toggle` command and a Model Context Protocol server, so people and coding agents can sign in, manage and roll out flags, write SDK keys into env files without printing them, and generate flag types.
4. **Hosted Control Plane & Edge Delivery (`apps/web`, Next.js 16 + Cloudflare Workers via OpenNext)** — Clerk organizations + `x1991` shared platform schema, isolated `toggle` product schema on Supabase PostgreSQL (or PGlite in-process in dev/test), Cloudflare KV/R2 ruleset cache, Stripe billing (test mode only unless gated), and Resend notifications.

## Quick start (local, zero credentials)

```bash
npm install
npm test
npm run dev
```

Open `http://localhost:3000`:
- `/` — Marketing overview
- `/demo` — Interactive browser sandbox (client-side engine, demo data)
- `/docs` — Documentation
- `/pricing` — Plans and prices
- `/sign-in` — Local development identity switcher (refused in strict production)
- `/app` — Self-serve workspace (auto-provisions starter project, environments, SDK keys, and flag)

## Licence

Toggle is open source. The hosted app and its server code (`apps/`, `packages/ui`) are licensed under the [GNU Affero General Public License v3.0](LICENSE): you can run, change and share it, and if you run a changed version as a service for others, you share your changes under the same licence. The engine, SDKs, CLI and MCP server (`packages/engine`, `packages/sdk`, `packages/cli`, `packages/mcp`, `sdks/python`) are MIT-licensed, so you can use them in any project, open or closed.

Copyright (c) 2026 x1991 Labs, LLC. The hosted service runs at [toggle.x1991labs.com](https://toggle.x1991labs.com). See [docs/self-hosting.md](docs/self-hosting.md) to run it yourself.
