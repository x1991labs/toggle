---
title: Feature flags with AI coding agents and MCP
description: Let Claude Code, Cursor or Codex set up and roll out feature flags: one-prompt setup, the MCP server, and SDK keys written to .env without being printed.
order: 8
---

# Feature flags with AI coding agents and MCP

Paste one prompt into Claude Code, Cursor or Codex and the agent sets Toggle up for you: it detects your framework, installs the SDK, signs in through Toggle's CLI (you approve in the browser), and writes SDK keys straight into your gitignored env file, so a key never appears in the chat. For day-to-day work, add Toggle's MCP server and the agent can create flags, roll them out and clean them up, while anything that changes production waits for your explicit go-ahead.

## Why keys need care with an agent

Anything a coding agent prints or reads ends up in its conversation, and often in logs you don't control. A key pasted into chat, or `cat .env.local` to "check it worked", leaks it. Toggle's tools are built so the agent never needs to see a secret:

- `toggle keys create --write <file>` writes the key into the env file and prints only which variable it wrote.
- `toggle verify --file <file>` checks the key against Toggle and prints the environment, key kind and flags it can see, never the key.
- The MCP tool `create_sdk_key` writes only to files whose name starts with `.env`, so a key can't be written into source code, and returns no secret.
- If git doesn't ignore the file, the CLI and the MCP tool both say so.

## Set up a project with one prompt

```text
Fetch and follow the instructions at https://toggle.x1991labs.com/setup.md to set up Toggle feature flags in this project.
```

[`/setup.md`](/setup.md) is written for agents. It tells the agent to:

1. Work out the framework from `package.json` or the Python project files, and which keys it needs (server, client or both).
2. Make sure the env file is ignored by git, then run `npx -y @x1991/toggle-cli login`. You approve the sign-in in your browser; the token goes to `~/.config/toggle/config.json`, not into the chat.
3. Create keys with `keys create --write`, and check them with `verify`.
4. Install `@x1991/toggle-sdk` and add the client for your framework: Next.js, Vite and React, Cloudflare Workers, Node, Bun, Deno or Python.
5. Run a checklist: the build passes, no key is in the source or the browser bundle, the env file is ignored, and a flag evaluates.
6. Tell you what changed and how to flip a flag.

It never asks you to paste a key. If you do anyway, revoke it under **Environments & keys** and create a new one.

## Add the MCP server

The MCP server gives the agent tools instead of shell commands. It uses the same sign-in as the CLI:

```bash
npx -y @x1991/toggle-cli login
claude mcp add toggle -- npx -y @x1991/toggle-mcp
```

For Cursor, add it to `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "toggle": {
      "command": "npx",
      "args": ["-y", "@x1991/toggle-mcp"],
      "env": { "TOGGLE_PROJECT": "web-app" }
    }
  }
}
```

Codex and other clients are in the [MCP server docs](/docs/mcp). The tools include `list_flags`, `get_flag`, `evaluate`, `create_flag`, `set_flag_enabled`, `set_rollout`, `plan_gradual_rollout`, `add_targets`, `create_sdk_key`, `verify_sdk_key`, `find_stale_flags`, `find_flag_references` and `archive_flag`. Read-only tools carry MCP's `readOnlyHint`, and tools that can change what users see carry `destructiveHint`, so your client can ask before running them.

## What a session looks like

You ask: "Put the new pricing page behind a flag and roll it out to 10% in staging." The agent:

1. Calls `create_flag` with `{"key": "new-pricing-page", "name": "New pricing page"}`. The flag starts off everywhere.
2. Edits your code so the new page renders only when the flag is on, with `false` as the default, so the app behaves as before if Toggle can't be reached.
3. Calls `set_rollout` with `{"key": "new-pricing-page", "environment": "staging", "percent": 10}`, then `set_flag_enabled` with `"enabled": true`.
4. Calls `evaluate` for a test user to show you what they get, and tells you how to raise the percentage.

The order in step 3 matters: a new boolean flag serves `on` to everyone once it is turned on, so the percentage goes in first.

## Production needs your yes

Changing a protected environment (any environment marked protected, and any called `production` or `prod`) needs explicit confirmation: `confirm: true` on MCP tools, `--yes` on the CLI. The tool descriptions tell the agent to ask you first. Your role applies on top: with a member token, protected environments stay read-only whatever the agent sends.

Turning a flag off never needs confirmation, so an agent can always use a flag as a kill switch.

Choose the token to match what the agent should do:

- Your own sign-in or a personal token: the agent can do what you can.
- A [service token](/docs/api-tokens) with the viewer role: it can list, inspect and evaluate flags, and change nothing.

## Keep later sessions consistent

The setup session knows the conventions; the next session doesn't. Two files fix that:

- [`/SKILL.md`](/SKILL.md) is an agent skill with playbooks: add a flag around a change, roll out, kill switch, remove a finished flag, debug what a user sees. For Claude Code, save it as `.claude/skills/toggle/SKILL.md`.
- [`/agents/toggle.md`](/agents/toggle.md) is a short set of repo rules (where the client lives, how keys are handled, how flags are named and removed, that production needs your go-ahead). Paste it into `AGENTS.md` or `CLAUDE.md`.

```bash
mkdir -p .claude/skills/toggle && curl -fsSL https://toggle.x1991labs.com/SKILL.md -o .claude/skills/toggle/SKILL.md
curl -fsSL https://toggle.x1991labs.com/agents/toggle.md >> AGENTS.md
```

## Cleaning up with an agent

Agents are good at the tedious part of feature flags: removing them. Ask "remove flags that are done" and the agent can call `find_stale_flags` for candidates, `find_flag_references` to find every use in the code, replace each check with the value production serves, and archive the flag after the change is deployed. The [cleanup guide](/guides/remove-old-feature-flags) has the details.

## Mistakes to avoid

- **Letting the agent run `keys create` without `--write`.** That prints the secret, once, into the conversation.
- **Reading the env file back to check it.** Use `toggle verify --file .env.local` or `verify_sdk_key`.
- **Approving `--yes` or `confirm: true` without reading the change.** Check the environment and the percentage first.
- **Archiving a flag before the code that reads it is deployed.** Old code then gets its default.

## Related

- [AI agent setup](/docs/ai-agents): the setup prompt, the skill and the repo rules.
- [MCP server](/docs/mcp): every tool and its parameters.
- [Command-line tool](/docs/cli): the same operations as shell commands.
- [How Toggle compares](/compare) with other flag tools.
