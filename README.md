# Toggle

Toggle is an open-source feature flag service for small teams and solo developers. You turn features on and off, roll them out to a percentage of users and kill them when they misbehave, without a redeploy. Your app downloads the flag rules once and checks every flag in memory, so a flag check makes no network call and user data stays in your process. SDKs for JavaScript and TypeScript (Node, Cloudflare Workers, browsers, React, Next.js, OpenFeature) and Python.

Hosted at [toggle.x1991labs.com](https://toggle.x1991labs.com), or [run it yourself](docs/self-hosting.md).

## Quick start

```bash
npx -y @x1991/toggle-cli login
npx -y @x1991/toggle-cli flags create new-onboarding --name "New onboarding"
npx -y @x1991/toggle-cli keys create --env development --kind server --write .env.local
npm install @x1991/toggle-sdk
```

```ts
import { createToggleClient } from '@x1991/toggle-sdk';

const toggle = createToggleClient({ sdkKey: process.env.TOGGLE_SDK_KEY });
await toggle.ready();

if (toggle.bool('new-onboarding', false, { key: 'user_123' })) {
  // new code path
}
```

Turn it on with `npx -y @x1991/toggle-cli flags on new-onboarding --env development`. The full walkthrough is in the [quickstart](docs/quickstart.md). Using a coding agent? Point it at [toggle.x1991labs.com/setup.md](https://toggle.x1991labs.com/setup.md).

## Learn more

- [Documentation](https://toggle.x1991labs.com/docs): SDKs, CLI, REST API, MCP server, rollouts, approvals, webhooks.
- [Guides](https://toggle.x1991labs.com/guides): worked examples for Next.js, Cloudflare Workers, React, Python, percentage rollouts, kill switches and removing old flags.
- [Comparisons](https://toggle.x1991labs.com/compare): how Toggle differs from other flag services, and when another one fits better.
- [Interactive sandbox](https://toggle.x1991labs.com/demo): try targeting and rollouts in the browser, no account needed.

## What's in this repository

| Path | Package | What it is |
| --- | --- | --- |
| `packages/engine` | `@x1991/toggle-engine` | The evaluation engine: targeting, segments, prerequisites, deterministic percentage bucketing, signed rulesets. No dependencies. |
| `packages/sdk` | `@x1991/toggle-sdk` | JavaScript SDK with React hooks, Next.js helpers, an OpenFeature provider and a test client. |
| `sdks/python` | `toggle-sdk` (PyPI) | Python SDK. |
| `packages/cli` | `@x1991/toggle-cli` | The `toggle` command. |
| `packages/mcp` | `@x1991/toggle-mcp` | MCP server for coding agents. |
| `apps/web` | | The dashboard, API and ruleset delivery (Next.js 16 on Cloudflare Workers via OpenNext). |
| `docs`, `guides` | | The Markdown behind the site's docs and guides. |

## Develop locally

No credentials needed:

```bash
npm install
npm test
npm run dev
```

Then open `http://localhost:3000`. `/sign-in` gives you a local identity switcher and `/app` provisions a starter project with environments, SDK keys and a flag.

## Licence

The hosted app and its server code (`apps/`, `packages/ui`) are licensed under the [GNU Affero General Public License v3.0](LICENSE): you can run, change and share it, and if you run a changed version as a service for others, you share your changes under the same licence. The engine, SDKs, CLI and MCP server (`packages/engine`, `packages/sdk`, `packages/cli`, `packages/mcp`, `sdks/python`) are MIT-licensed, so you can use them in any project, open or closed.

Copyright (c) 2026 x1991 Labs, LLC.
