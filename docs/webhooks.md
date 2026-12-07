---
title: Webhooks and Slack
description: Get flag, segment and environment changes in Slack or as signed JSON requests to your own endpoint.
order: 10
---

# Webhooks and Slack

Every change recorded in the audit log can be sent somewhere your team already works. Workspace admins set this up under **Integrations** in the dashboard.

- **Slack** posts a short message to a channel, for example _Maya turned **new-checkout** on in **Production**_, with a link to the flag.
- **Webhooks** send a signed JSON `POST` to an https URL you control, so you can trigger deploy notes, update a changelog or feed your own tooling.

Each integration can send every change, or only flag changes, segment changes, or environment and SDK key changes, for every project or a single one.

## Slack

1. In Slack, create an app for your workspace, turn on **Incoming Webhooks** and add a webhook to the channel you want (Slack's guide: _Sending messages using incoming webhooks_).
2. Copy the URL. It looks like `https://hooks.slack.com/services/T000/B000/XXXX`.
3. In Toggle, open **Integrations → Add Slack channel**, paste the URL and choose which changes to post.
4. Use **Send test message** to check it arrives.

Toggle stores the Slack URL encrypted and only shows its last characters afterwards.

## Webhooks

Toggle sends `POST` requests with `Content-Type: application/json` and these headers:

| Header | Value |
| --- | --- |
| `X-Toggle-Signature` | `t=<unix seconds>,v1=<hex HMAC-SHA256>` |
| `X-Toggle-Event` | The event type, for example `flag.enabled` |
| `X-Toggle-Delivery` | A unique delivery id. Retries of one delivery keep the same id |
| `User-Agent` | `Toggle-Webhooks/1.0` |

### Payload

```json
{
  "id": "aud_6b1f…",
  "type": "flag.enabled",
  "createdAt": "2026-12-06T10:15:00.000Z",
  "org": { "id": "org_…", "slug": "acme", "name": "Acme" },
  "project": { "id": "prj_…", "slug": "web", "name": "Storefront web" },
  "environment": { "id": "env_…", "key": "production", "name": "Production" },
  "actor": { "email": "maya@acme.example" },
  "summary": "Enabled flag \"new-checkout\" in production",
  "resource": { "type": "flag_config", "id": "flg_…", "key": "new-checkout" },
  "before": { "enabled": false, "…": "…" },
  "after": { "enabled": true, "…": "…" }
}
```

`id` is the audit log entry id, so you can use it to ignore duplicates. `environment`, `before` and `after` are only present when the change has them. `project` is `null` for workspace-wide changes.

Event types follow the audit log: `flag.created`, `flag.updated`, `flag.enabled`, `flag.disabled`, `flag_config.updated` (targeting changed), `flag.archived`, `flag.restored`, `segment.created|updated|deleted`, `environment.created|updated|deleted`, `sdk_key.created|revoked`, and with the "all changes" filter also `project.*`, `member.*` and `billing.*`. **Send test event** sends `integration.test`.

### Verifying the signature

When you add a webhook, Toggle shows its signing secret (`whsec_…`) once. Store it like a password. If it leaks, use **Roll secret** to replace it.

To check a request came from Toggle:

1. Read the raw request body as text, before any JSON parsing.
2. Split `X-Toggle-Signature` on `,` into `t` and `v1`.
3. Compute HMAC-SHA256 of `` `${t}.${body}` `` with your secret, as lowercase hex.
4. Compare it with `v1` in constant time, and reject requests where `t` is more than 5 minutes from your clock.

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifyToggleSignature(rawBody: string, header: string, secret: string): boolean {
  const parts = Object.fromEntries(header.split(',').map((kv) => kv.split('=') as [string, string]));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !parts.v1) return false;
  if (Math.abs(Date.now() / 1000 - t) > 300) return false;
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(parts.v1);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Next.js route handler
export async function POST(req: Request) {
  const body = await req.text();
  if (!verifyToggleSignature(body, req.headers.get('x-toggle-signature') ?? '', process.env.TOGGLE_WEBHOOK_SECRET!)) {
    return new Response('bad signature', { status: 400 });
  }
  const event = JSON.parse(body);
  // …
  return new Response('ok');
}
```

### Responses, retries and turning off

- Answer with any `2xx` status within **5 seconds**. Anything else, a timeout or a redirect counts as a failure. Redirects are not followed, so use the final URL.
- Failed deliveries are tried up to **5 times** in total, waiting about 1 minute, 5 minutes, 30 minutes and 2 hours between attempts. Retries happen when the next change is recorded in your workspace or when an admin opens the Integrations page, so they can run later than these times on a quiet workspace.
- After **20 failed attempts in a row** the endpoint is turned off and the dashboard says so. Fix the receiver, then turn it back on.
- The last 20 deliveries of each integration are listed with status, response code, time taken and error. **Resend** sends the same body again as a new delivery.

### Allowed URLs

Webhook URLs must use `https://` and point to a public address. Private, loopback and link-local addresses (such as `10.0.0.0/8`, `192.168.0.0/16`, `127.0.0.1`, `169.254.169.254`, `::1`) and internal names like `localhost` or `*.internal` are refused. During local development, `http://localhost` is allowed so you can test a receiver on your machine.
