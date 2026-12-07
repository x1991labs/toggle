---
title: Security and data handling
description: Key separation, verifiable ruleset signatures, tenant isolation, and release gates.
order: 7
---

# Security and data handling

Toggle is designed so runtime flag evaluation never exposes sensitive server flags or end-user data:

- **Server vs. Client key isolation**: SDK keys are stored exclusively as SHA-256 hashes. `tgl_cli_...` keys are filtered both at compile time and delivery time so flags marked server-only never reach browsers.
- **Signed rulesets**: Every ruleset is signed with an Ed25519 key that belongs to its environment, and SDKs can verify it with the environment's public key. See below.
- **Zero-PII telemetry**: Evaluation rollups aggregate counts per `(environment, flag, variation, day)`. End-user context keys and attributes are evaluated strictly in memory and never logged in telemetry. SDK logs never include attribute values; the context key appears only when you turn on `debug`. [Feature flags without sending user data](/guides/feature-flags-without-sending-user-data) lists every request the SDKs make.
- **Protected environments**: Production environments can be locked so only workspace admins may toggle flags or edit targeting rules.
- **Tenant isolation**: Every control-plane query scopes by active Clerk organization and verifies role rank before reading or mutating records.

## Ruleset signatures

Each environment has its own Ed25519 key pair, created the first time its ruleset is published.

- **What is signed**: the canonical JSON of the exact ruleset delivered (object keys sorted, no
  whitespace). Server keys and client keys get different rulesets, and each carries its own signature.
- **Where the signature is**: `GET /api/v1/sdk/ruleset` sends `X-Toggle-Signature: ed25519=<base64url>` and
  `X-Toggle-Key-Id: ed25519-<16 hex characters>`. Each event on `/api/v1/sdk/stream` carries the same values as
  `signature` and `keyId` next to the ruleset.
- **Where the public key is**: on the Environments page, and as `signingPublicKey` (raw 32-byte key,
  base64url) from `GET /api/v1/sdk/verify`. The key id is the first 16 hex characters of the SHA-256 of the
  raw public key, so you can check that a key and an id belong together.
- **Verifying**: set `signingPublicKey` on the SDK. It then rejects any ruleset from the network, the stream or
  its local cache that is not signed by that key, reports `SIGNATURE_INVALID`, and keeps the last ruleset it
  verified. Without `signingPublicKey` the SDK does not check signatures and TLS is the integrity guarantee.
  Rulesets you pass as `bootstrap` are your own and are not checked.
- **Private keys**: stored only encrypted, with AES-256-GCM under a key derived by HKDF-SHA256 from the
  deployment's `TOGGLE_SIGNING_SECRET` with a label used for nothing else. Each sealed key is bound to its
  environment and cannot be used for another. Keys never leave the server.

Signatures prove that a ruleset came from Toggle for that environment and was not changed on the way, for
example by a proxy, a CDN or a tampered local cache. They do not hide flag contents: anyone with a valid SDK
key can read the ruleset.

### Key rotation

An operator can rotate an environment's key (`rotateEnvironmentSigningKey` on the server; there is no button
yet). Rotation creates a new key pair, republishes the ruleset, and from then on nothing is signed with the
old key. SDKs pinned to the old public key reject new rulesets and keep serving the last one they verified,
with an error that names both key ids, until you give them the new public key. Plan a rotation like a
certificate change: ship the new key to your apps right after rotating.

### For operators

Changing `TOGGLE_SIGNING_SECRET` makes the stored private keys unreadable. Publishing a ruleset then fails
with an error saying so, while already-published rulesets keep being served from the cache. Restore the old
secret, or rotate each affected environment's key and update your SDKs.

The earlier HMAC signature format (a bare hex string signed with a platform-wide secret that customers could
not see) is no longer sent. SDK 0.1.0 only read that header when `signingSecret` was configured, which
customers could not do, so no working setup depended on it.
