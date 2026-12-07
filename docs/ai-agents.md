---
title: AI agent setup
description: Have Claude Code, Cursor or Codex set up Toggle from one prompt, then add, roll out and remove flags with the skill, repo rules, CLI and MCP server.
order: 9
---

# AI agent setup

Toggle is built so a coding agent can do the whole job: set up the SDK, put keys in your env file without ever seeing them, wrap changes in flags, roll them out and clean them up afterwards. [Feature flags with AI coding agents](/guides/feature-flags-for-ai-coding-agents) shows a full session.

## Set up a project with one prompt

Paste this into your agent (the setup card in the dashboard gives you the same prompt with your project and environment filled in):

```text
Fetch and follow the instructions at https://toggle.x1991labs.com/setup.md to set up Toggle feature flags in this project.
```

[`/setup.md`](https://toggle.x1991labs.com/setup.md) tells the agent to:

1. Work out the framework from `package.json` (Next.js App Router or Pages Router, Vite + React, Cloudflare Workers, Node, Bun or Deno) and which keys it needs.
2. Sign in with the [CLI](/docs/cli) (`npx -y @x1991/toggle-cli login`, which you approve in the browser) and write SDK keys straight into a gitignored env file with `keys create --write`. If the CLI is not available, it asks you to create the key in the dashboard and paste it into the file yourself.
3. Check the key with `toggle verify`, which never prints it, and read which flags exist.
4. Install `@x1991/toggle-sdk` and add the code for your framework: where the client lives, which env variable each side reads, and how server and browser code get flags.
5. Run a checklist: the build passes, no key is in the source, no server key is in the browser bundle, the env file is ignored, and a flag evaluates.
6. Tell you what changed and how to flip a flag.

The agent never asks you to paste a key into the chat. If you do, revoke it in **Environments & keys**.

## Day-to-day work: the skill

[`/SKILL.md`](https://toggle.x1991labs.com/SKILL.md) is an agent skill (also at `/.well-known/skills/toggle/SKILL.md`) with playbooks for:

- adding a flag around a change, with a safe default and tests for both paths
- rolling out by percentage, targeting specific users, and promoting targeting from one environment to another
- using a flag as a kill switch
- removing a flag that is fully rolled out: find every use, keep the winning branch, ship, then archive
- working out why a user sees a variation, with `toggle eval`

To install it for Claude Code, save it as `.claude/skills/toggle/SKILL.md` in your repo (or `~/.claude/skills/toggle/SKILL.md` for every project):

```bash
mkdir -p .claude/skills/toggle && curl -fsSL https://toggle.x1991labs.com/SKILL.md -o .claude/skills/toggle/SKILL.md
```

## Repo rules

[`/agents/toggle.md`](https://toggle.x1991labs.com/agents/toggle.md) is a short set of conventions for your repo: where the client lives, how keys are handled, how flags are named, created, tested and removed, and that production changes need your go-ahead. Add it so every agent session follows them, not just the one that did the setup:

| Agent | Where it goes |
| --- | --- |
| Claude Code | Paste into `CLAUDE.md` |
| Codex and other agents that read `AGENTS.md` | Paste into `AGENTS.md` |
| Cursor | Save [`/agents/toggle.mdc`](https://toggle.x1991labs.com/agents/toggle.mdc) as `.cursor/rules/toggle.mdc` |

```bash
curl -fsSL https://toggle.x1991labs.com/agents/toggle.md >> AGENTS.md
curl -fsSL https://toggle.x1991labs.com/agents/toggle.mdc -o .cursor/rules/toggle.mdc
```

Edit the paths in the first bullet to match where your Toggle client lives.

## Tools agents use

- **[CLI](/docs/cli)** (`@x1991/toggle-cli`): sign in, create and roll out flags, write keys to env files, verify keys, evaluate a flag for one user, generate flag types. Every command takes `--json`.
- **[MCP server](/docs/mcp)** (`@x1991/toggle-mcp`): the same operations as MCP tools, for agents that prefer tools to shell commands. Changes to protected environments need explicit confirmation.
- **[API tokens](/docs/api-tokens)**: personal and service tokens for the management API, used by the CLI, the MCP server and CI.

## Machine-readable endpoints

| Endpoint | Format | Purpose |
|---|---|---|
| `/setup.md` | `text/markdown` | Setup playbook for a coding agent |
| `/SKILL.md` | `text/markdown` | Agent skill with day-to-day playbooks (also `/.well-known/skills/toggle/SKILL.md`) |
| `/agents/toggle.md` | `text/markdown` | Repo rules for `AGENTS.md` / `CLAUDE.md` |
| `/agents/toggle.mdc` | `text/markdown` | The same rules as a Cursor project rule |
| `/llms.txt` | `text/plain` | Index of every agent file, doc page and guide |
| `/llms-full.txt` | `text/plain` | The setup guide, skill, repo rules, every doc page and every guide in one file |
| `/docs/<page>.md` | `text/markdown` | Any doc page as markdown |
| `/guides/<page>.md` | `text/markdown` | Any guide as markdown |
| `/api/v1/openapi.json` | `application/json` | OpenAPI 3.1 schema for the SDK and management APIs |
| `/api/v1/sdk/verify` | `application/json` | Checks an SDK key and lists the flags it can see |

On a self-hosted or local deployment, `/setup.md`, `/SKILL.md`, the repo rules and the `llms` files use that deployment's own URL in every link and code sample.
