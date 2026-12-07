---
title: API tokens and the CLI
description: Use the management API from scripts, CI, the Toggle CLI and AI agents with personal and service tokens.
order: 6.5
---

# API tokens and the CLI

API tokens let anything that is not a browser use Toggle's management API: shell scripts, CI jobs, the Toggle CLI, and AI coding agents. They are separate from SDK keys. SDK keys (`tgl_srv_`, `tgl_cli_`) only read flags for one environment; API tokens change things.

## Two kinds of token

| | Personal token | Service token |
| --- | --- | --- |
| Prefix | `tgl_pat_` | `tgl_svc_` |
| Belongs to | You, in one workspace | The workspace |
| Role | Yours, checked on every request | Fixed when it is created: viewer, member or admin |
| Who can create one | Anyone in the workspace, viewers included | Admins |
| Stops working when | You leave the workspace, it expires, or it is revoked | It expires or is revoked |
| Use it for | Your own scripts, the CLI on your laptop | CI, deploy pipelines, shared automation |

A personal token can never do more than you can. If an admin changes you to viewer, your token becomes read-only on its next request; if you leave the workspace, it stops working.

Every token belongs to one workspace. Asking it about another workspace answers `404`, exactly as if that workspace did not exist.

## Create a token

**In the dashboard:** open **Settings**, scroll to **API tokens** and choose **Create token**. Pick a name, the kind, a role (service tokens only) and when it expires: 30 days, 90 days, a year, or never.

**With the API**, using a token or session you already have:

```bash
curl -X POST https://toggle.x1991labs.com/api/orgs/acme/tokens \
  -H "Authorization: Bearer $TOGGLE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"kind":"service","name":"GitHub Actions deploy","role":"member","expiresInDays":90}'
```

The response holds the token in `secret`. It is shown once: Toggle stores only a SHA-256 hash of it, so copy it straight into your secret store. If you lose it, revoke it and create another.

**With the CLI:** see Sign in with the CLI, below.

## Use a token

Send it as a bearer token:

```bash
curl https://toggle.x1991labs.com/api/v1/whoami \
  -H "Authorization: Bearer $TOGGLE_TOKEN"
```

```json
{
  "kind": "personal",
  "org": { "slug": "acme", "name": "Acme" },
  "role": "member",
  "user": { "id": "user_...", "email": "you@acme.com", "name": "You" },
  "tokenName": "CLI on ada-macbook"
}
```

`user` is left out for service tokens. Every route under `/api/orgs/{org}/...` accepts tokens; the Management API section of the [REST API reference](/docs/rest-api) lists them all, and `/api/v1/openapi.json` describes them for code generators and agents.

A few things to know:

- **No browser rules apply.** Token requests do not need an `Origin` header. Requests authenticated with the dashboard's session cookie still do, so a stolen page cannot act for a signed-in user.
- **The token wins.** If a request carries both a token and a session cookie, only the token counts. A bad token gets `401`; Toggle never falls back to the cookie.
- **Rate limit:** 600 requests a minute per token. Past that you get `429` with a `Retry-After` header in seconds.
- **Last used:** the dashboard shows when each token was last used, to the minute.
- **Audit log:** creating and revoking tokens is recorded. Changes made with a service token show the token's id as the actor.

## Revoke a token

In **API tokens**, choose **Revoke** next to the token, or:

```bash
curl -X DELETE https://toggle.x1991labs.com/api/orgs/acme/tokens/tok_... \
  -H "Authorization: Bearer $TOGGLE_TOKEN"
```

It stops working immediately. You can revoke your own personal tokens; admins can revoke any token in the workspace. Members and viewers see only their own tokens in the list; admins see all of them.

## Sign in with the CLI

```bash
npx @x1991/toggle-cli login
```

The CLI prints a code such as `BCDF-GHJK` and opens a page in your browser. Check that the code matches, then choose **Approve and sign in**. The CLI receives a personal token named after your machine (for example "CLI on ada-macbook") and stores it. It acts as you, with your role, in the workspace you approved it for. If you are in several workspaces, switch on the approval page before approving.

Nothing is typed into the terminal and no password is involved. If you did not start a sign-in, choose **Deny**.

### How the device login works

For anyone building their own client, this is the whole protocol:

1. `POST /api/cli/device` with `{"clientName": "ada-macbook"}` (optional, up to 80 characters). The response:

   ```json
   {
     "deviceCode": "9f2c...",
     "userCode": "BCDF-GHJK",
     "verificationUrl": "https://toggle.x1991labs.com/cli/authorize?code=BCDF-GHJK",
     "expiresIn": 600,
     "interval": 2
   }
   ```

2. Show `userCode`, open `verificationUrl`, and keep `deviceCode` to yourself.
3. Every `interval` seconds, `POST /api/cli/token` with `{"deviceCode": "9f2c..."}`:

   | Status | `error.code` | Meaning |
   | --- | --- | --- |
   | `428` | `authorization_pending` | Not answered yet. Poll again. |
   | `403` | `access_denied` | The user chose Deny. Stop. |
   | `410` | `expired_token` | Ten minutes passed, or the token was already collected. Start again. |
   | `429` | `rate_limited` | Polling too fast. Wait `Retry-After` seconds. |
   | `200` | | `{ "token": "tgl_pat_...", "org": { "slug", "name" }, "role" }` |

   The token comes back exactly once. Both codes are stored as hashes and work once.

Starting a sign-in is limited to 30 a minute per IP address.

## Tokens for AI agents

Give a coding agent a **personal token** when it works on your behalf, so it can do no more than you, or a **service token with the viewer role** when it only needs to read. Point it at `/api/v1/openapi.json` for the full schema. Never paste a token into a prompt that is shared or logged; put it in an environment variable the agent reads, such as `TOGGLE_TOKEN`.

If you run the MCP server (`npx @x1991/toggle-mcp`), give it a token the same way, through an environment variable.
