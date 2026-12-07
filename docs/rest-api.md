---
title: REST and edge API
description: Ruleset delivery, conditional ETag caching, SSE streaming, and REST evaluation endpoints.
order: 6
---

# REST and edge API

All SDK endpoints authenticate with `Authorization: Bearer <sdk-key>` or `X-Toggle-Key: <sdk-key>`.

## `GET /api/v1/sdk/ruleset`

Returns the compiled `toggle.ruleset/v1` JSON document for the key's environment.

- Supports `If-None-Match` and returns `304 Not Modified` when unchanged.
- Includes `ETag` and `X-Toggle-Ruleset-Version`. Send the ETag back as `If-None-Match` to get a `304` when nothing changed.
- Client keys (`tgl_cli_...`) automatically receive only flags with `clientSideAvailable: true`.
- Signed with the environment's Ed25519 key: `X-Toggle-Signature: ed25519=<base64url>` and `X-Toggle-Key-Id`. Verify with `signingPublicKey` from `GET /api/v1/sdk/verify`, or pass that key to the SDK as `signingPublicKey` and it checks every ruleset for you. See [Security](/docs/security).

## `POST /api/v1/sdk/evaluate`

Evaluates a single flag or all flags on the server for lightweight edge/non-JS clients.

```bash
curl -X POST https://toggle.x1991labs.com/api/v1/sdk/evaluate \
  -H "Authorization: Bearer tgl_srv_..." \
  -H "Content-Type: application/json" \
  -d '{"flagKey":"new-onboarding","defaultValue":false,"context":{"key":"user_123"}}'
```

## `GET /api/v1/sdk/stream`

Server-Sent Events (`text/event-stream`) emitting `event: ruleset` on connect and whenever the environment ruleset version changes. Each event's data is `{ version, ruleset, signature, keyId }`, signed the same way as the ruleset endpoint.

## `POST /api/v1/sdk/telemetry`

Accepts `{ environmentKey, rulesetVersion, counts: [{ flagKey, variationKey, count }] }`. Strictly rejects any extra fields or PII.

## Management API

Everything you can do in the dashboard is also an HTTP endpoint under `/api/orgs/{org}/...`. Scripts, CI, the Toggle CLI and AI agents call it with an [API token](/docs/api-tokens):

```bash
curl https://toggle.x1991labs.com/api/orgs/acme/projects/default/flags?env=production \
  -H "Authorization: Bearer tgl_pat_..."
```

The machine-readable description of every route, with request and response schemas, is at [`/api/v1/openapi.json`](/api/v1/openapi.json).

### Authentication

- `Authorization: Bearer tgl_pat_...` (personal token: acts as you, with your current role) or `Bearer tgl_svc_...` (service token: fixed role). See [API tokens and the CLI](/docs/api-tokens).
- A token works only for its own workspace. `{org}` is the workspace slug (or id); any other workspace answers `404`.
- Token requests need no `Origin` header. Requests that use the dashboard's session cookie must come from the dashboard's own origin, or they get `403 csrf_failed`.
- `GET /api/v1/whoami` tells you who a token acts as: `{ kind, org: { slug, name }, role, user?, tokenName }`.

### Roles

Each route needs a minimum role: **viewer** reads, **member** creates projects and changes flags, segments and schedules, **admin** changes project settings, environments, SDK keys, members, integrations, billing and service tokens. In a protected environment, changing flags and segments needs admin. A token below the required role gets `403 forbidden`.

### Errors

Every error has the same shape:

```json
{ "error": { "code": "not_found", "message": "Not found" } }
```

`code` is stable and meant for programs; `message` is for people. Validation errors (`400 bad_request`) add `issues: [{ path, message }]`.

| Status | `code` | When |
| --- | --- | --- |
| `400` | `bad_request` | The body or query is invalid. |
| `401` | `unauthorized` | No token, or the token is invalid, expired or revoked. |
| `402` | `quota_exceeded` | Your plan's limit (projects, flags) is reached. |
| `403` | `forbidden`, `csrf_failed` | Your role is too low, or a cookie request came from another site. |
| `404` | `not_found` | It does not exist, or not in your workspace. |
| `409` | `conflict`, `organization_required` | It already exists, or no workspace is selected. |
| `413` | `payload_too_large` | The body is too big. |
| `429` | `rate_limited` | More than 600 requests a minute for this token. Wait `Retry-After` seconds. |
| `503` | varies | A feature is switched off on this deployment, or a dependency is down. |

### Pagination

Two lists are paginated:

- **Flags:** pass `limit` (1 to 200, default 50) and then `cursor` set to the previous response's `nextCursor`, until `nextCursor` is `null`. The response also carries `total`. Without `limit` or `cursor` you get up to 500 flags and a `nextCursor` if there are more.
- **Audit log:** pass `limit` (1 to 200, default 50) and then `before` set to the previous response's `nextBefore`, until it is `null`.

Everything else returns the whole list.

### Routes

`{project}`, `{env}`, `{flag}` and `{segment}` accept the slug or key as well as the id. Successful writes answer `200` unless noted. The role in brackets is the minimum needed.

**Identity and tokens**

- `GET /api/v1/whoami` (any): who the token acts as.
- `GET /api/orgs/{org}/tokens` (viewer): live tokens. Admins see all; others see their own personal tokens.
- `POST /api/orgs/{org}/tokens` (viewer for personal, admin for service): create a token `{ kind, name, role?, expiresInDays? }`. Answers `201` with `secret`, shown once.
- `DELETE /api/orgs/{org}/tokens/{tokenId}` (the owner, or admin): revoke a token.

**Workspace**, under `/api/orgs/{org}`

- `GET /members` (viewer): members and their roles.
- `PATCH /members/{userId}` (admin): set or clear a Toggle role override `{ role: "admin" | "member" | "viewer" | null }` (Team plan).
- `GET /audit` (viewer): audit log, newest first. Filters: `projectId`, `resourceType`, `resourceId`. Paginated.
- `GET /usage` (viewer): evaluations this month against the plan limit.
- `GET /billing` (viewer): plan, subscription and billing status.
- `POST /billing/checkout` (admin): change plan `{ plan, seats? }`; returns a Checkout URL when Stripe is used.
- `POST /billing/portal` (admin): Stripe customer portal URL.
- `GET /integrations` (admin): webhook and Slack integrations.
- `POST /integrations` (admin): add one `{ kind: "webhook" | "slack", url, description?, events?, projectId? }`. Webhooks get a signing `secret`, shown once.
- `GET /integrations/{integration}` (admin): one integration and its recent deliveries.
- `PATCH /integrations/{integration}` (admin): update it, or turn it on or off with `enabled`.
- `DELETE /integrations/{integration}` (admin): delete it.
- `POST /integrations/{integration}/test` (admin): send a test event now.
- `POST /integrations/{integration}/secret` (admin): replace a webhook's signing secret (shown once).
- `POST /integrations/{integration}` `/deliveries/{delivery}/resend` (admin): send a delivery again, as a new delivery.

**Projects**, under `/api/orgs/{org}`

- `GET /projects` (viewer): list projects.
- `POST /projects` (member): create a project `{ name, slug?, description? }` with development and production environments.
- `GET /projects/{project}` (viewer): get a project.
- `PATCH /projects/{project}` (admin): rename or describe it.
- `DELETE /projects/{project}` (admin): archive it.
- `POST /projects/{project}/restore` (admin): restore an archived project.

**Environments, SDK keys and segments**, under `/api/orgs/{org}/projects/{project}`

- `GET /environments` (viewer): list environments.
- `POST /environments` (admin): create one `{ key, name, isProtected? }`.
- `GET /environments/{env}` (viewer): get one.
- `PATCH /environments/{env}` (admin): `{ name?, isProtected? }`.
- `DELETE /environments/{env}` (admin): delete it with its SDK keys and flag configs. Production and protected environments need `{ "confirm": "<env key>" }`.
- `GET /environments/{env}/keys` (viewer): list SDK keys, never the secrets.
- `POST /environments/{env}/keys` (admin): create an SDK key `{ kind: "server" | "client", label }`; `secret` is shown once.
- `DELETE /environments/{env}/keys/{keyId}` (admin): revoke an SDK key.
- `POST /environments/{env}/evaluate` (viewer): evaluate for a test `context`, optionally with an unsaved `draft` of one flag.
- `GET /environments/{env}/segments` (viewer): list segments.
- `POST /environments/{env}/segments` (member): create `{ key, name, description?, includedKeys?, excludedKeys?, rules? }`.
- `PATCH /environments/{env}/segments/{segment}` (member): update it.
- `DELETE /environments/{env}/segments/{segment}` (member): delete it.

**Flags**, under `/api/orgs/{org}/projects/{project}`

- `GET /flags` (viewer): list flags. Filters: `env`, `archived`, `q`, `state` (needs `env`), `tag`, `type`. Paginated.
- `POST /flags` (member): create a flag `{ key, name, valueType, variations?, ... }`. Answers `201`.
- `POST /flags/bulk` (member to turn on or off, admin to archive or restore): `{ action: "enable" | "disable" | "archive" | "restore", env?, keys }`, up to 100 keys, with a result per key.
- `GET /flags/stale` (viewer): flags that look ready to remove from code, with reasons. `days` defaults to 30.
- `GET /flags/{flag}` (viewer): a flag and its config in every environment.
- `PATCH /flags/{flag}` (member): name, description, variations, tags, `clientSideAvailable`, `temporary`.
- `DELETE /flags/{flag}` (admin): archive it.
- `POST /flags/{flag}/restore` (admin): restore an archived flag.
- `PUT /flags/{flag}/environments/{env}` (member): change targeting in one environment and publish: `enabled`, `offVariation`, `defaultServe`, `targets`, `rules`, `prerequisites`. Only the fields you send change.
- `GET /flags/{flag}/copy?from=&to=` (viewer): preview copying targeting between environments.
- `POST /flags/{flag}/copy` (member): copy it `{ from, to, include?, confirm? }`.
- `GET /flags/{flag}/schedules` (viewer): scheduled changes.
- `POST /flags/{flag}/schedules` (member): schedule `{ environment, runAt, change }`. Answers `201`.
- `DELETE /flags/{flag}/schedules/{schedule}` (member): cancel one that has not run.
- `GET /flags/{flag}/rollout-plans` (viewer): gradual rollout plans, newest first, finished ones included (up to 20). Answers `{ plans }`.
- `POST /flags/{flag}/rollout-plans` (member, admin in protected environments and ones that need review): plan a ramp for "everyone else" in one environment, `{ environment, variation?, otherVariation?, steps: [{ percentage, at }] }`, where `at` is epoch milliseconds or `"now"` for the first step. Up to 10 steps, percentages never going down, times at least 15 minutes apart. Answers `201` with the plan. See [Gradual rollouts](/docs/gradual-rollouts).
- `POST /flags/{flag}/rollout-plans/{plan}/pause` and `/resume` (member): stop or carry on with the remaining steps.
- `DELETE /flags/{flag}/rollout-plans/{plan}` (member): cancel; the remaining steps won't run, applied ones stay.
- `GET /flags/{flag}/targeting-hints` (viewer): attribute names and segments, for writing rules.

**Change approvals** (Team plan; see [Change approvals](/docs/change-approvals)), under `/api/orgs/{org}`

- `PATCH /projects/{project}/environments/{env}` (admin): `{ requiresReview }` turns "Changes need a review" on or off. Turning it on needs Team. Environments include `requires_review` and `reviewEnforced`.
- `POST /projects/{project}/flags/{flag}/environments/{env}/change-requests` (member): submit `{ change, title?, description? }`, where `change` is the `PUT` body. Answers `201`. In an environment that needs a review, the `PUT`, copy and bulk "enable" answer `409` `review_required` instead of applying; turning a flag off and nothing else is always allowed.
- `GET /change-requests` (viewer): newest first. Filters: `view` (`waiting`, `mine`, `all`), `status`, `project`, `flag`, `env`. Paginated with `before`. Includes `counts`.
- `GET /change-requests/{id}` (viewer): one request, with `changes`, a plain-English diff of what is live and what is proposed.
- `POST /change-requests/{id}/approve` (member, admin in a protected environment; not the author): `{ comment? }`. Applies the change, or answers `409` `change_request_stale` if the environment changed after the request was made.
- `POST /change-requests/{id}/reject` (member, admin in a protected environment; not the author): `{ comment }`, required.
- `POST /change-requests/{id}/cancel` (the author): withdraw a pending request.

**CLI sign-in**, no token needed (see [API tokens and the CLI](/docs/api-tokens))

- `POST /api/cli/device`: start a sign-in. Returns `deviceCode`, `userCode`, `verificationUrl`, `expiresIn`, `interval`.
- `POST /api/cli/token`: poll with `{ deviceCode }`. Answers `428`, `403` or `410` until there is an answer, then `200` with the token, once.
