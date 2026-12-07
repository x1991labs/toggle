---
title: How to clean up old feature flags
description: Find feature flags that are finished, remove them from your code safely, then archive them, with stale-flag reports, code search and a removal checklist.
order: 9
howto: true
---

# How to clean up old feature flags

A flag is ready to remove when it has served the same value to everyone, in every environment, for a few weeks. List those with `toggle flags stale`, find every place the code reads one with `toggle flags refs <flag> --removal-plan --env production`, replace each check with the value production serves, deploy, and only then archive the flag in Toggle. Code first, flag second: that way no running version of your app ever reads a flag that no longer exists.

## Why it matters

Every flag doubles the paths through the code it guards. A release flag left at 100% keeps a dead branch alive, keeps tests for behaviour nobody gets, and leaves the next person wondering whether it is safe to touch. Flags are cheap to add, so they pile up unless removing them is part of the routine.

## 1. Find flags that are done

```bash
npx -y @x1991/toggle-cli flags stale
```

```text
KEY           UNCHANGED  WHY
old-header    94 days    Serving on to everyone in all environments for 94 days
promo-banner  41 days    Not evaluated in 30 days
```

A flag is listed when its targeting hasn't changed for 30 days (`--days 60` for another window) and at least one of these is true:

- **It serves one variation to everyone in every environment.** That includes flags that are off everywhere: an abandoned experiment whose new code never shipped to anyone.
- **Nothing evaluated it in the last 30 days**, according to the usage counts your SDKs send. That usually means the code reading it is already gone.
- **It is marked temporary** (the default for new flags) and nothing else changed.

Long-lived switches you keep on purpose, such as [kill switches](/guides/kill-switch), also serve one value for months, so they appear in the list too. Create those with `--permanent` and skip them here.

## 2. Settle on the value that stays

The value you keep is the one production serves. Check every environment:

```bash
npx -y @x1991/toggle-cli flags get old-header
```

If production still serves more than one value (a rollout under 100%, targeted users or rules that serve something else), the flag isn't done. Finish the rollout or turn it off first, and wait until you're sure.

## 3. Find every place the code reads it

```bash
npx -y @x1991/toggle-cli flags refs old-header --removal-plan --env production
```

`flags refs` searches the files git knows about in the current folder and lists each place the key appears as a quoted string, labelled with the call it looks like (`bool`, `useFlag`, `getBooleanValue` and so on), as a generated type, or as a plain string that you need to check by hand. It matches the whole key, so `old-header-v2` is not a match. Use `--dir` to search another folder.

With `--removal-plan`, it reads what the flag serves in production and turns the matches into a checklist:

```text
Removal plan (production)
It is on in production and serves "on" (true) to everyone.

  src/header.tsx:12        useFlag          keep the true branch, delete the other
  src/header.test.tsx:30   string literal   check by hand: a test, fixture or config that names the flag
  src/toggle-flags.d.ts:9  type definition  delete this line from the generated types
```

The search needs no network and no sign-in; only the removal plan reads the flag from Toggle.

## 4. Replace the check with the winning value

Go through the places the plan lists, keep the branch production serves, and delete the other. Before:

```tsx
export function Header() {
  const newHeader = useFlag('old-header', false);
  return newHeader ? <NewHeader /> : <LegacyHeader />;
}
```

After:

```tsx
export function Header() {
  return <NewHeader />;
}
```

Then delete what only the losing branch used (`LegacyHeader` and its styles), the tests for the old behaviour, and the flag's line in your generated types. If the flag served `false`, keep the other branch instead. Run your tests and the build.

## 5. Deploy everywhere, then archive

Ship the change to every place that runs this code: servers, workers, scheduled jobs, every region. When the new version is live everywhere, archive the flag:

```bash
npx -y @x1991/toggle-cli flags archive old-header
```

Archiving removes the flag from every environment's ruleset. Any code that still reads it gets its default from then on, which is why archiving comes last: if you archive first, a server still running the old code switches to the default, which may be the old behaviour. Archiving needs the admin role, and `toggle flags restore old-header` brings the flag back with its previous targeting if you got the order wrong.

## Make it routine

- Create release flags as temporary (the default) and switches you keep as `--permanent`, so the list stays meaningful.
- Let your coding agent do the edit. With Toggle's [MCP server](/docs/mcp), `find_stale_flags` and `find_flag_references` give it the same list and matches; see [feature flags with AI coding agents](/guides/feature-flags-for-ai-coding-agents).
- Look at the stale list every week or two. A scheduled CI job can print it, with a [service token](/docs/api-tokens) that has the viewer role:

```yaml
on:
  schedule:
    - cron: '0 8 * * 1'
jobs:
  stale-flags:
    runs-on: ubuntu-latest
    steps:
      - run: npx -y @x1991/toggle-cli flags stale
        env:
          TOGGLE_TOKEN: ${{ secrets.TOGGLE_TOKEN }}
          TOGGLE_PROJECT: web-app
```

## Mistakes to avoid

- **Archiving before the code is deployed everywhere.** Long-running workers and old deploys keep reading the flag.
- **Searching one repository when several read the flag.** `flags refs` searches one folder. Run it in each service that uses the flag, including the front end.
- **Keeping the branch that "should" win** instead of the one production serves. The removal plan says which.
- **Removing a flag mid-rollout.** At 50%, half your users are on each side; pick a side first.

## When this isn't enough

The stale report only knows about flags in Toggle. Switches kept in config files or environment variables need their own cleanup.

## Related

- [Command-line tool](/docs/cli): `flags stale`, `flags refs` and `flags archive` in full.
- [Concepts](/docs/concepts): temporary and permanent flags, and what archiving does.
- [Percentage rollouts](/guides/percentage-rollout): getting a flag to 100% before you remove it.
- [Toggle compared with Unleash](/compare/unleash) and other tools.
