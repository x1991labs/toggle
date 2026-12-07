---
title: Concepts and evaluation order
description: Projects, environments, keys and flags, and how Toggle evaluates kill switches, prerequisites, targets, rules and deterministic percentage rollouts.
order: 2
---

# Concepts and evaluation order

## Projects, environments and keys

- A **project** holds your flags. Each project has **environments** (for example `development` and `production`). A flag exists once per project and has separate on/off state and targeting in every environment.
- **Protected** environments only let admins change flags and targeting; mark production protected in **Environments & keys**. The CLI and MCP server also ask for explicit confirmation (`--yes`, `confirm: true`) before turning a flag on or changing targeting in a protected environment or one named `production`. Turning a flag off never needs that confirmation, so a flag can always act as a [kill switch](/guides/kill-switch).
- **SDK keys** belong to one environment. A **server key** (`tgl_srv_...`) receives every flag. A **client key** (`tgl_cli_...`) is safe to ship to browsers and receives only flags marked **Send to client-side keys** (`clientSideAvailable`), plus the segments they use. Server-only flags are removed before the ruleset is sent, so they never reach a browser.
- **API tokens** (`tgl_pat_...`, `tgl_svc_...`) are for changing flags through the [management API](/docs/api-tokens), the [CLI](/docs/cli) and the [MCP server](/docs/mcp). SDK keys can only read the ruleset.

## Flags

- A flag has a **value type** (`boolean`, `string`, `number` or `json`) and two or more **variations**. Boolean flags get `on` (`true`) and `off` (`false`).
- New flags start **off** in every environment. Off serves the **off variation**; on serves the targeting below.
- **Temporary** flags (the default) are for releases and should be removed once rolled out. **Permanent** flags are long-lived switches, such as kill switches and plan entitlements. `toggle flags stale` lists flags that look ready to remove.
- **Archiving** a flag removes it from every ruleset; SDKs then return the default for it. Archive only after the code that reads it is gone. Archived flags can be restored.

## Evaluation context

Every evaluation takes a context: a `key` (a stable user, account or device id) and optional `attributes` that rules match on (`plan`, `country`, `appVersion`, ...). The context is used in memory only: SDK telemetry sends flag, variation and count, never keys or attributes. Use the same `key` for the same user on server and browser so both land in the same rollout bucket.

## Evaluation pipeline

Every Toggle client—TypeScript, React, OpenFeature, or the hosted REST evaluator—runs the exact same deterministic engine (`@x1991/toggle-engine`). For a given `(ruleset, flagKey, context, defaultValue)`:

1. **Kill switch (`OFF`)**: If `flag.enabled === false`, Toggle immediately returns `flag.offVariation`.
2. **Prerequisites (`PREREQUISITE_FAILED`)**: Every prerequisite flag must be enabled and evaluate to its required variation. Cycles are rejected at save time and guarded at runtime.
3. **Individual targets (`TARGET_MATCH`)**: Target lists are checked before rules. A plain entry (`user_42`) matches a context with that key of any kind; a kind-qualified entry (`organization:acme`) matches only contexts with `kind: 'organization'` (the kind defaults to `user`). Segment included and excluded lists work the same way.
4. **Ordered rules (`RULE_MATCH`)**: Rules are evaluated top-to-bottom. All clauses in a rule must match (logical `AND`). Each clause may match context attributes, dotted paths (`org.plan`), semver ranges (`semver_gte`), or reusable **Segments**.
5. **Default fallthrough (`FALLTHROUGH`)**: Serves either a fixed variation or a deterministic percentage rollout.

When the flag can't be evaluated, you get your default back with one of these reasons:

- `FLAG_NOT_FOUND`: the ruleset has no such flag. Check the key, and for client keys that the flag is sent to client-side keys.
- `TYPE_MISMATCH`: the default's type differs from the flag's value type (for example `'false'` for a boolean flag).
- `ERROR`: anything else, with details in `errorCode`.

`toggle.evaluate()`, `useFlagDetail()` and `toggle eval` on the CLI all return the reason, so you can see why a user got a value.

## Deterministic bucketing

Percentage rollouts compute:

```text
bucket = murmur3_32("${flagKey}:${salt}:${bucketKey}", 0) % 100000
```

`bucketKey` is the context key, or the rollout's `bucketBy` attribute. Toggle never falls back to the context key when that attribute is missing, because that would split an organisation's users across variations. A context without a usable value (missing, null, empty, an object or a list) is outside the rollout: a rule with that rollout does not match and evaluation moves to the next rule, and a default rollout serves the flag's off variation with `errorCode: 'BUCKET_BY_MISSING'`.

Because `murmur3_32` is pinned in `@x1991/toggle-engine`, Node.js, Cloudflare Workers, and browsers assign the exact same user key to the exact same bucket (`0..99999`, giving `0.001%` granularity). Raising a rollout percentage keeps everyone who already had the new variation; rotating the flag's salt reshuffles buckets. [How to do a percentage rollout](/guides/percentage-rollout) walks through a ramp from 1% to everyone.
