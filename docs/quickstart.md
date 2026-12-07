---
title: Quickstart
description: Create a flag, put an SDK key in your env file, and evaluate the flag in your code, by hand or with a coding agent.
order: 1
---

# Quickstart

Toggle keeps flag editing (the dashboard, CLI and API) separate from flag evaluation. Your app downloads a compact `toggle.ruleset/v1` document and evaluates every flag in memory, so a flag check costs no network call and falls back to the default you pass if Toggle can't be reached.

## Using a coding agent?

Paste this into Claude Code, Cursor or Codex and it does every step below for your framework:

```text
Fetch and follow the instructions at https://toggle.x1991labs.com/setup.md to set up Toggle feature flags in this project.
```

See [AI agent setup](/docs/ai-agents) for what it does and how to keep later sessions on the same conventions.

## 1. Sign in and create a flag

With the [CLI](/docs/cli):

```bash
npx -y @x1991/toggle-cli login
npx -y @x1991/toggle-cli flags create new-onboarding --name "New onboarding"
```

Add `--client` if browser code will read the flag. New flags start off in every environment.

In the dashboard: **Flags → New flag**, and turn on **Send to client-side keys** for flags browser code reads.

## 2. Put an SDK key in your env file

```bash
npx -y @x1991/toggle-cli keys create --env development --kind server --write .env.local
```

This writes `TOGGLE_SDK_KEY=tgl_srv_...` to `.env.local` without printing it. Make sure the file is in `.gitignore`. In the dashboard, the same key is under **Environments & keys**.

- Server keys (`tgl_srv_...`) go in backend code, CI and Workers. They never go in a browser bundle.
- Client keys (`tgl_cli_...`, `--kind client`) go in browser code, as `NEXT_PUBLIC_TOGGLE_CLIENT_KEY` or `VITE_TOGGLE_CLIENT_KEY`. They only receive flags sent to client-side keys.

Check it works (the key is never shown):

```bash
npx -y @x1991/toggle-cli verify --file .env.local
```

## 3. Install the SDK

```bash
npm install @x1991/toggle-sdk
```

## 4. Evaluate the flag

```ts
import { createToggleClient } from '@x1991/toggle-sdk';

const toggle = createToggleClient({
  sdkKey: process.env.TOGGLE_SDK_KEY,
  baseUrl: 'https://toggle.x1991labs.com',
});

await toggle.ready();

const enabled = toggle.bool('new-onboarding', false, {
  key: 'user_123',
  attributes: { plan: 'pro', country: 'DE' },
});
```

Run it with the env file loaded, for example `node --env-file=.env.local app.js`. It prints `false` while the flag is off.

## 5. Flip it

```bash
npx -y @x1991/toggle-cli flags on new-onboarding --env development
```

Within about 30 seconds (the default polling interval; seconds with `streaming: true`) the same check returns `true`, with no deploy. Every evaluation runs locally against the cached ruleset and returns your default (`false`) if the SDK is offline or the flag does not exist.

Next: [JavaScript SDK](/docs/sdk-javascript) for options and runtimes, [React hooks](/docs/sdk-react) for components, and [Concepts](/docs/concepts) for how targeting and rollouts are evaluated.
