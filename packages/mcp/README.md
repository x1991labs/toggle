# @x1991/toggle-mcp

A [Model Context Protocol](https://modelcontextprotocol.io) server for [Toggle](https://toggle.x1991labs.com) feature flags. It lets Claude Code, Cursor, Codex and other MCP clients list, create, roll out, target, copy and archive flags, change many at once, schedule changes and gradual rollouts, and find where a flag is used in the project's code. SDK keys never pass through the conversation: `create_sdk_key` writes the key into an env file and returns only where it wrote it.

Requires Node.js 20 or later.

Sign in once with the CLI, then add the server to your agent:

```bash
npx @x1991/toggle-cli login
claude mcp add toggle -- npx -y @x1991/toggle-mcp
```

Or pass a token instead: `TOGGLE_TOKEN=tgl_pat_...`, plus `TOGGLE_PROJECT` for the default project.

Setup for Cursor and Codex, and the full tool list: [toggle.x1991labs.com/docs/mcp](https://toggle.x1991labs.com/docs/mcp)

MIT licensed.
