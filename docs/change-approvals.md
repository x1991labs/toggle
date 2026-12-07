---
title: Change approvals
description: Require a second person to approve flag changes in Production before they go live. Team plan.
order: 6.3
---

# Change approvals

On the Team plan, a workspace admin can mark an environment, usually Production, as **Changes need a review**. From then on nobody changes flag targeting in that environment directly, admins included. They submit a **change request**, someone else approves it, and approving it publishes the change.

Turning a flag **off** is the exception: it always works straight away, so an incident is never waiting on a review.

## Turning it on

1. Open **Environments & keys** and pick the environment.
2. Switch on **Changes need a review**.

Only admins can change the setting, and turning it on needs the Team plan. Environments that need a review show a **Needs review** badge.

If the workspace moves off Team, the setting is kept but no longer enforced: changes go live without a review, and the environment shows **Review not enforced**. Moving back to Team enforces it again. Admins can switch it off at any time.

## What needs a review

Every change to a flag's targeting in that environment: turning it on, rules, individual targets, the default and off variations, prerequisites and reshuffling rollout buckets. That covers every way of making the change:

- saving on the flag page, which becomes **Submit for review**;
- `PUT /flags/{flag}/environments/{env}` in the API, the CLI and the MCP server, which answer `409` with code `review_required`;
- copying setup from another environment;
- turning flags on in bulk, which reports `review_required` for each flag and changes nothing. Bulk never creates requests for you.

Scheduled changes and staged rollouts still run on their own. In an environment that needs a review, only admins can create them, so scheduling a change is itself the review.

Changes to segments, SDK keys and the environment's own settings don't go through reviews.

### The kill switch

Turning a flag off and changing nothing else never needs a review, for members and admins alike, on the flag page, in bulk and through the API. It is recorded in the audit log as _Turned off "new-checkout" in production without review (kill switch)_. In a [protected environment](/docs/concepts) only admins can turn flags off, as before.

## Submitting a change

Edit the flag as usual, then choose **Submit for review**. You see the change in plain words, part by part, and can add a title and a note for the reviewer. Nothing changes until it is approved.

A flag can have up to 20 requests waiting in one environment.

## Reviewing

Requests show up under **Reviews** in the sidebar (`g r`), with a count of the ones waiting for you. Each one shows the flag, the environment, who asked and when, and what would change.

- **Who can review:** anyone with the member or admin role except the author. In a protected environment, only admins.
- **Approve** applies the change and publishes it. You can add a comment.
- **Reject** needs a comment, so the author knows what to change.
- **Cancel** is for the author, while the request is waiting.

### Out of date requests

A request is made against the version of the flag that was live at the time. If anything changed since (another approved request, the kill switch, a scheduled change), approving it applies nothing and marks it **Out of date**: _Production changed after this request was made. Ask the author to submit it again._ The Reviews page warns you before you approve one.

If a change can't be applied for another reason, for example a segment it uses was deleted, the request is marked **Couldn't apply** with the reason, and nothing changes.

## Audit log, Slack and webhooks

Each step is an audit event, so [Slack and webhooks](/docs/webhooks) get them too:

| Event | Slack message |
| --- | --- |
| `change_request.created` | _Sam asked for a review: turn on **new-checkout** in **Production**_ |
| `change_request.approved` | _Ada approved Sam's change to **new-checkout** in **Production**. It's live now._ |
| `change_request.rejected` | _Ada rejected Sam's change to **new-checkout** in **Production**: "Wait for the launch email"_ |
| `change_request.cancelled` | _Sam withdrew their change to **new-checkout** in **Production**_ |
| `change_request.stale` | _Sam's change to **new-checkout** in **Production** wasn't applied: Production changed after it was made._ |
| `change_request.failed` | _Ada approved Sam's change to **new-checkout** in **Production**, but it couldn't be applied_ |

An approved change is recorded once, as `change_request.approved` with both names: _Approved change to "new-checkout" in production (requested by Sam, approved by Ada)_. No emails are sent for change requests.

## API

All under `/api/orgs/{org}`. See the [REST API](/docs/rest-api) for authentication.

- `POST /projects/{project}/flags/{flag}/environments/{env}/change-requests` (member): `{ change, title?, description? }`, where `change` is the same body as the `PUT`. Answers `201` with the request.
- `GET /change-requests` (viewer): newest first. Filters: `view=waiting|mine|all`, `status`, `project`, `flag`, `env`; paginated with `before` and `limit`. `counts` gives the number waiting for you, your own pending requests, and all pending ones.
- `GET /change-requests/{id}` (viewer): one request with `changes`, the plain-English diff between what is live and what is proposed.
- `POST /change-requests/{id}/approve` (member, admin in a protected environment): `{ comment? }`. Answers `409` with `change_request_stale` when the environment changed after the request was made.
- `POST /change-requests/{id}/reject` (member, admin in a protected environment): `{ comment }`.
- `POST /change-requests/{id}/cancel` (the author).
- `PATCH /projects/{project}/environments/{env}` (admin): `{ requiresReview: true }` turns it on (Team plan). Environments include `requires_review` and `reviewEnforced`.

```bash
curl -X POST "$TOGGLE_URL/api/orgs/acme/projects/default/flags/new-checkout/environments/production/change-requests" \
  -H "Authorization: Bearer $TOGGLE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"change":{"enabled":true},"title":"Launch new checkout"}'
```
