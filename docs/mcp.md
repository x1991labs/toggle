---
title: MCP server for agents
description: Let Claude Code, Cursor, Codex and other MCP clients list, create, roll out, schedule and clean up flags, with SDK keys kept out of the conversation.
order: 9.5
---

# MCP server for agents

`@x1991/toggle-mcp` is a [Model Context Protocol](https://modelcontextprotocol.io) server that gives a coding agent tools to manage Toggle flags: list and inspect flags, create them, turn them on, roll them out (now, on a schedule, or step by step), target users, copy targeting between environments, change many at once, find stale flags, find where a flag is used in code, and archive them. It runs locally over stdio and talks to Toggle with your API token.

SDK secrets never pass through the agent: `create_sdk_key` writes the key into an env file and returns only where it wrote it, and `verify_sdk_key` reads the key from the file and returns only what the key can see.

Requires Node.js 20 or later.

## Sign in

The server uses the same credentials as the [CLI](/docs/cli). The simplest way is to sign in once with the CLI; the server then reads the saved token from `~/.config/toggle/config.json`:

```bash
npx @x1991/toggle-cli login
```

Or give it a token through the environment instead:

| Variable | Purpose |
| --- | --- |
| `TOGGLE_TOKEN` | A [personal or service API token](/docs/api-tokens). Overrides the saved login. |
| `TOGGLE_PROJECT` | Default project slug. Otherwise: the CLI's `toggle use` default, then the only project. |
| `TOGGLE_ORG` | Workspace slug. Defaults to the token's workspace. |
| `TOGGLE_BASE_URL` | Server, default `https://toggle.x1991labs.com`. |

Use a personal token when the agent works on your behalf, so it can never do more than you can. For an agent that should only look, use a service token with the viewer role.

## Add it to your agent

### Claude Code

```bash
claude mcp add toggle -- npx -y @x1991/toggle-mcp
```

With a specific project or token:

```bash
claude mcp add toggle -e TOGGLE_PROJECT=web-app -e TOGGLE_TOKEN=tgl_pat_... -- npx -y @x1991/toggle-mcp
```

### Cursor

In `.cursor/mcp.json` in your project (or `~/.cursor/mcp.json` for every project):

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

### Codex

In `~/.codex/config.toml`:

```toml
[mcp_servers.toggle]
command = "npx"
args = ["-y", "@x1991/toggle-mcp"]
env = { TOGGLE_PROJECT = "web-app" }
```

### Other clients

Any MCP client that can start a stdio server works: run `npx -y @x1991/toggle-mcp` with the environment variables above.

## Tools

Every tool takes an optional `project` (slug). Results are compact JSON. Failures come back as a tool error with `{"error":{"code","message"}}` and a message that says what to do, for example to sign in or to ask for confirmation.

These only read:

| Tool | What it does |
| --- | --- |
| `list_projects` | Projects in the workspace |
| `list_environments` | Environment keys, and whether each is protected |
| `list_flags` | Flags. With `environment`: whether each is on and what it serves there. With `archived: true`: archived flags |
| `get_flag` | One flag: variations, and per environment its state, serve, targets and rule count |
| `flag_history` | Recent changes from the audit log |
| `evaluate` | Evaluate a flag for a `contextKey` (and `attributes`) in one environment. Returns an error if the flag does not exist |
| `verify_sdk_key` | Check the key in `envFile` (or the environment, `.env.local`, `.env`). Looks for `TOGGLE_SDK_KEY`, `NEXT_PUBLIC_TOGGLE_CLIENT_KEY`, then `VITE_TOGGLE_CLIENT_KEY` unless you pass `variable`. Returns environment, key kind, ruleset version and flags, never the key |
| `find_stale_flags` | Flags that look ready to remove: unchanged for `days` (default 30) and serving one variation everywhere, unused, or temporary, with reasons |
| `find_flag_references` | Where a flag `key` is used in the project: quoted string literals, each labelled with the SDK call it looks like (`bool`, `useFlag`, `getBooleanValue`, ...), `string literal` or `type definition`, plus unquoted mentions in `.env*`, Markdown and JSON files. Reads files only; `dir` must be inside the project directory. Same JSON as `toggle flags refs --json` |
| `list_scheduled_changes` | Scheduled changes for a flag that are waiting or running, plus recent failures, with `runAt` (epoch ms) and `runAtIso` |
| `list_rollout_plans` | Gradual rollout plans for a flag: steps, their status, and whether the plan is running, paused, completed or cancelled |

These change things:

| Tool | What it does |
| --- | --- |
| `create_flag` | Create a flag (`key`, `name`, `type`, `description`, `clientSide`, `temporary`). It starts off everywhere |
| `set_flag_enabled` | Turn a flag on or off in one environment |
| `set_rollout` | Two-variation flags: first variation to `percent`%, second to the rest |
| `add_targets` | Serve a `variation` to specific `contextKeys` |
| `remove_targets` | Stop targeting `contextKeys` (in one variation, or all) |
| `copy_flag_config` | Copy targeting `from` one environment `to` another. `dryRun: true` previews |
| `archive_flag` | Archive a flag everywhere, so SDKs stop receiving it. Reversible |
| `restore_flag` | Restore an archived flag |
| `create_sdk_key` | Create an SDK key and write it to `envFile` (default `.env.local`). Returns no secret, and says if git does not ignore the file |
| `bulk_update_flags` | `enable` or `disable` up to 100 `keys` in one `environment`, or `archive` / `restore` them everywhere. Returns a result per key: `updated`, `unchanged`, `not_found`, `quota_exceeded`, or `review_required` when the environment needs a reviewed change request |
| `schedule_flag_change` | Schedule `turn_on`, `turn_off` or `rollout` (with `percentage`) in one environment `at` a later time |
| `cancel_scheduled_change` | Cancel a scheduled change that has not run yet |
| `plan_gradual_rollout` | Raise a variation's share step by step: `steps` (up to 10 `{percentage, at}`, at least 15 minutes apart) or `preset` (`week` or `3days`), optional `variation` |
| `pause_rollout_plan` | Pause a gradual rollout at its current percentage |
| `resume_rollout_plan` | Resume a paused gradual rollout |
| `cancel_rollout_plan` | Cancel a gradual rollout; its remaining steps won't run |

Times (`at`) take an ISO 8601 time with an offset, such as `2026-12-07T09:00:00+01:00`, or `now`, `in 2h`, `tomorrow 09:00` or `fri 09:00`. Times without an offset use the time zone of the machine running the server. The `week` preset is 1% now, 10% after 1 day, 50% after 3 days and 100% after 7 days; `3days` is 10% now, 50% after 1 day and 100% after 3 days. Servers that predate gradual rollouts answer the rollout-plan tools with `This Toggle server doesn't support gradual rollouts yet.`

Read-only tools are marked with the MCP `readOnlyHint`, and tools that can change what users see with `destructiveHint`, so clients can ask before running them.

### Protected environments

`set_flag_enabled` (when turning a flag on), `set_rollout`, `add_targets`, `remove_targets`, `copy_flag_config`, `bulk_update_flags` (when enabling), `schedule_flag_change` (for `turn_on` and `rollout`), `plan_gradual_rollout` and `resume_rollout_plan` refuse to change a protected environment (any environment marked protected, and any called `production` or `prod`) unless the call includes `confirm: true`. The tool descriptions tell the agent to ask you first. Turning a flag off, now or on a schedule, never needs confirmation, so an agent can always use a flag as a kill switch.

Your role still applies on top: with a member token, protected environments stay read-only whatever the agent sends.

### Env files

`create_sdk_key` writes a server key as `TOGGLE_SDK_KEY`. A client key goes in `VITE_TOGGLE_CLIENT_KEY` when the project's `package.json` lists `vite` in `dependencies` or `devDependencies`, and in `NEXT_PUBLIC_TOGGLE_CLIENT_KEY` otherwise. A `variable` you pass always wins. It only writes to files whose name starts with `.env`, so an agent cannot put a key into source code. If the variable already exists, its value is replaced and the rest of the file is kept. Relative paths resolve against the directory the MCP server runs in, which clients usually set to your project folder; pass an absolute path if yours does not.

## Example

Asked to "add a flag for the new checkout and roll it out to 10% in staging", an agent would call:

1. `create_flag` with `{"key": "new-checkout", "name": "New checkout"}`
2. `create_sdk_key` with `{"environment": "development"}` if the project has no key yet, then `verify_sdk_key`
3. `set_flag_enabled` with `{"key": "new-checkout", "environment": "staging", "enabled": true}`
4. `set_rollout` with `{"key": "new-checkout", "environment": "staging", "percent": 10}`

[Feature flags with AI coding agents](/guides/feature-flags-for-ai-coding-agents) walks through a whole session, from setup to cleanup.

To remove a flag that is fully rolled out, an agent would call `find_flag_references` with `{"key": "old-header"}`, replace each check with the value the flag serves in production (`get_flag` shows it), delete the generated type, and call `archive_flag` only after the code without the flag is deployed. The CLI prints the same steps as a checklist: `npx -y @x1991/toggle-cli flags refs old-header --removal-plan --env production`.
