---
title: Command-line tool
description: Create and roll out flags from the terminal, schedule changes, find flags in code, write SDK keys to .env files without showing them, generate flag types.
order: 6.7
---

# Command-line tool

`@x1991/toggle-cli` installs a `toggle` command that covers the whole setup from a terminal: sign in, create a flag, put an SDK key in `.env.local`, check that it works, and roll the flag out. It is built so a coding agent can run every step without ever seeing a secret: the sign-in token goes straight to a config file and SDK keys go straight to your env file.

Requires Node.js 20 or later.

```bash
npm install -g @x1991/toggle-cli
toggle --help
```

Or run it without installing: `npx @x1991/toggle-cli <command>`.

## Set up a project in five commands

```bash
# Sign in: approve the code in your browser
toggle login
# Create a flag; it starts off everywhere
toggle flags create new-checkout --name "New checkout"
# Write TOGGLE_SDK_KEY to .env.local without printing it
toggle keys create --env development --write .env.local
# Check the key works, without printing it
toggle verify --file .env.local
toggle flags on new-checkout --env development
```

Then in code:

```ts
import { createToggleClient } from '@x1991/toggle-sdk';

const toggle = createToggleClient({ sdkKey: process.env.TOGGLE_SDK_KEY });
```

## Signing in

### `toggle login`

Starts a browser sign-in. The CLI prints a code and a link, opens the link, and waits:

```text
$ toggle login
Open https://toggle.x1991labs.com/cli/authorize?code=BCDF-GHJK and confirm the code BCDF-GHJK.
Opened your browser. Waiting for approval...
Signed in to acme (Acme) as admin. Token saved to /Users/you/.config/toggle/config.json.
```

Check the code matches, then approve. The CLI receives a personal token named after your machine and saves it, with the server and workspace, to `~/.config/toggle/config.json` (or `$XDG_CONFIG_HOME/toggle/config.json`). The file is created with `0600` permissions, readable only by you. The token is never printed. Details of the protocol are in [API tokens and the CLI](/docs/api-tokens).

Options:

- `--no-browser`: print the link without opening a browser. The browser is also left alone when `CI` is set.
- `--token <token>`: save an existing API token instead (it is checked with `whoami` first). Prefer `--with-token`, which reads it from standard input so it stays out of your shell history:

  ```bash
  pbpaste | toggle login --with-token
  ```

In CI you do not need `login` at all: set `TOGGLE_TOKEN` to a [service token](/docs/api-tokens) and every command uses it.

### `toggle logout`

Removes the saved token from this machine. The token itself stays valid until you revoke it under **API tokens** in the dashboard.

### `toggle whoami`

```text
$ toggle whoami
Org     acme (Acme)
Role    admin
Token   personal "ada-macbook"
User    ada@acme.com
Server  https://toggle.x1991labs.com
```

## Choosing a project and server

Commands work on one project. The CLI uses, in order: `--project <slug>`, `TOGGLE_PROJECT`, the default saved by `toggle use`, and finally the workspace's only project if it has just one.

```bash
toggle projects list
toggle use web-app          # remember web-app for later commands
toggle envs list            # environment keys, and which are protected
```

Each setting can come from a flag, an environment variable, or a default:

- **Server:** `--base-url` or `TOGGLE_BASE_URL`. Default: `https://toggle.x1991labs.com`.
- **API token:** `--token` or `TOGGLE_TOKEN`. Default: the token saved by `toggle login`.
- **Workspace:** `--org` or `TOGGLE_ORG`. Default: the token's workspace.
- **Project:** `--project` or `TOGGLE_PROJECT`. Default: `toggle use`, else the only project.
- **Config file:** `TOGGLE_CONFIG`. Default: `~/.config/toggle/config.json`.

The CLI refuses to send a token over plain `http://` except to `localhost`, `127.0.0.1`, `*.localhost` and `*.test`, so you can point it at a local server (`--base-url http://localhost:3000`) safely.

## Flags

### `toggle flags list`

```bash
toggle flags list                    # every active flag
toggle flags list --env production   # with on/off and what it serves there
toggle flags list --archived
```

### `toggle flags get <key>`

Shows the variations and, per environment, whether the flag is on, what it serves, how many keys are targeted, and how many rules it has.

### `toggle flags create <key>`

```bash
toggle flags create new-checkout --name "New checkout"
toggle flags create banner-text --type string --client --description "Homepage banner copy"
```

- `--type boolean|string|number|json` (default `boolean`). Boolean flags get the variations `on` (true) and `off` (false).
- `--client` makes the flag visible to client (browser) SDK keys. Without it, only server keys receive it.
- `--permanent` marks it as a long-lived flag rather than a temporary release flag.

New flags are off in every environment.

### `toggle flags on|off <key> --env <env>`

```bash
toggle flags on new-checkout --env development
toggle flags off new-checkout --env production
```

When a flag is off, everyone gets its off variation. Turning a flag **on** in a protected environment (any environment marked protected, and any called `production` or `prod`) needs `--yes`, because it changes what live users see. Turning a flag off never does.

### `toggle flags rollout <key> --env <env> --percent <n>`

For flags with exactly two variations: serve the first variation to `n`% of contexts and the second to the rest. Buckets are deterministic, so the same user keeps the same answer as you raise the percentage.

```bash
toggle flags rollout new-checkout --env production --percent 10 --yes
```

Up to three decimal places are allowed (`0.001` is the smallest step). The rollout only applies while the flag is on in that environment; the CLI tells you if it is off. For more than two variations, set weights in the dashboard.

### `toggle flags ramp <key> --env <env>`

Plans a gradual rollout: Toggle raises the percentage at the times you give, so you don't have to come back and do it by hand.

```bash
toggle flags ramp new-checkout --env production --steps "1%:now,10%:tomorrow 09:00,50%:fri 09:00,100%:mon 09:00" --yes
toggle flags ramp new-checkout --env production --preset week --yes
```

- `--steps` is a comma-separated list of up to 10 `<percent>:<time>` steps. Percentages can stay the same or go up, never down. Each time must be at least 15 minutes after the one before, and only the first step can be `now`. The times accepted are listed under "Times" below.
- `--preset week` is 1% now, 10% after 1 day, 50% after 3 days and 100% after 7 days, each at the current time of day. `--preset 3days` is 10% now, 50% after 1 day and 100% after 3 days. They match the presets in the dashboard.
- `--variation <v>` picks the variation to roll out. By default the server uses the flag's first variation.
- Planning a rollout in a protected environment needs `--yes`.

```text
$ toggle flags ramps new-checkout
ID    ENVIRONMENT  VARIATION  STATUS   PROGRESS
rp_1  production   on         running  [##--] 10% → 50% next Fri 09:00
```

`toggle flags ramps <key>` lists the plans. Each `#` in the track is a step already applied and each `-` one still to come.

Pause, resume or cancel a plan by its id:

```bash
toggle flags ramp pause new-checkout rp_1
toggle flags ramp resume new-checkout rp_1 --yes   # --yes in a protected environment
toggle flags ramp cancel new-checkout rp_1
```

Servers that predate gradual rollouts answer with `This Toggle server doesn't support gradual rollouts yet.`

### `toggle flags schedule <key> --env <env> --at <time>`

Schedules one change for later: `--on`, `--off`, or `--rollout <0-100>` (a whole percentage, for two-variation flags).

```text
$ toggle flags schedule new-checkout --env production --at "tomorrow 09:00" --on --yes
Scheduled "Turn on" for new-checkout in production: Tue 2026-12-08 09:00 Europe/Berlin (2026-12-08 08:00 UTC).
Cancel with: toggle flags unschedule new-checkout sch_8f2k
```

Scheduling `--on` or `--rollout` in a protected environment needs `--yes`. Scheduling `--off` never does. `toggle flags schedules <key>` lists what is waiting, with each time in your time zone and in UTC. `toggle flags unschedule <key> <scheduleId>` cancels a change that has not run yet.

#### Times

`--at` and the times in `--steps` are read in your computer's time zone unless they carry an offset:

- `now` (in `--steps`, first step only)
- `in 2h`, `in 90m`, `in 1h 30m`, `in 3 days`, `in 1 week`
- `today 17:00`, `tomorrow 09:00`, `tomorrow` (same time tomorrow), `fri 09:00`, `friday 9am`, `next mon 10:00`
- `17:30` on its own: today, or tomorrow if that time has passed
- ISO 8601: `2026-12-07T09:00` (local), `2026-12-07T09:00Z` or `2026-12-07T09:00+01:00`

Whole days keep the time of day across a daylight-saving change.

### `toggle flags target <key> --env <env>`

Serve a variation to specific context keys, or stop targeting them:

```bash
toggle flags target new-checkout --env development --variation on --add user-1,user-2
toggle flags target new-checkout --env development --remove user-2
```

A key can only be targeted to one variation, so adding it to one removes it from the others. `--remove` takes keys out of every variation unless you also pass `--variation`.

### `toggle flags bulk <on|off|archive|restore> <key...>`

Changes up to 100 flags in one request:

```bash
toggle flags bulk on checkout-v2 search-v2 --env staging
toggle flags bulk off checkout-v2 search-v2 --env production
toggle flags bulk archive old-header old-footer
```

`on` and `off` need `--env`; `archive` and `restore` apply to every environment and take no `--env`. Turning flags on in a protected environment needs `--yes`; turning them off never does. Each environment's ruleset is published once for the whole batch. The CLI prints a result per key and exits with code 1 if any key was not found (or could not be restored because of your plan's flag limit).

### `toggle flags copy <key> --from <env> --to <env>`

Copies a flag's targeting (on/off state, default serve, off variation, targets, rules and prerequisites) from one environment into another:

```bash
toggle flags copy new-checkout --from staging --to production --dry-run
toggle flags copy new-checkout --from staging --to production --yes
```

`--dry-run` lists what would change without changing anything. Copying into a protected environment needs `--yes`.

### `toggle flags archive|restore <key>`

Archiving removes the flag from every environment's ruleset, so SDKs stop receiving it and code that still reads it gets its fallback value. It needs the admin role. `toggle flags restore <key>` brings it back with its previous targeting.

### `toggle flags history <key>`

Recent changes from the audit log, newest first: when, who, and what changed. `--limit <n>` shows up to 200.

### `toggle flags stale`

Flags that look ready to remove from code: unchanged for 30 days (or `--days <n>`) and serving one variation everywhere, not evaluated recently, or marked temporary. Each comes with the reason. [How to clean up old feature flags](/guides/remove-old-feature-flags) goes through the whole removal.

```text
$ toggle flags stale --days 60
KEY           UNCHANGED  WHY
old-header    94 days    Serving on to everyone in all environments for 94 days
```

### `toggle flags refs <key>`

Finds every place a flag key is used in your code. It needs no sign-in and makes no network request.

```text
$ toggle flags refs new-checkout
3 references to new-checkout in 2 files (searched 412 files git knows about in this folder):

src/checkout.ts
  14:7   bool             if (toggle.bool('new-checkout', false, ctx)) {
  52:11  string literal   const FLAG = 'new-checkout';

src/toggle-flags.d.ts
  9:3    type definition  "new-checkout": boolean;
```

- It matches the key as a whole quoted string (`'new-checkout'`, `"new-checkout"` or `` `new-checkout` ``), so `new-checkout-v2` is not a match. Each match says which SDK call it looks like (`bool`, `string`, `number`, `json`, `evaluate`, `useFlag`, `useFlagDetail`, `getFlag`, OpenFeature's `getBooleanValue` and friends), `type definition` for generated types (`toggle-flags.d.ts`), or `string literal`.
- Unquoted mentions in `.env*`, Markdown and JSON files are listed separately.
- Inside a git repository it searches the files git knows about, so `.gitignore` applies. Elsewhere it walks the folder, skipping `node_modules`, `.git`, `dist`, `build`, `.next*` and `coverage`. Binary files and files over 1 MB are skipped.
- `--dir <path>` searches another folder. `--json` prints `{ key, dir, search, filesScanned, references, mentions }`.
- It exits with code 1 when it finds nothing.

#### Removing a flag

`--removal-plan --env <env>` adds a checklist based on what the flag serves in that environment (usually `production`). This step reads the flag from Toggle, so it needs you signed in:

```text
$ toggle flags refs new-checkout --removal-plan --env production
...
Removal plan (production)
It is on in production and serves "on" (true) to everyone.

  src/checkout.ts:14        bool             keep the true branch, delete the other
  src/checkout.ts:52        string literal   check by hand: a test, fixture or config that names the flag
  src/toggle-flags.d.ts:9   type definition  delete this line from the generated types

1. Replace the flag check with true, delete the dead branch and anything only it used, and remove unused imports.
2. Check the other string match by hand: tests, fixtures and config that name the flag.
3. Delete the generated type: remove "new-checkout" from src/toggle-flags.d.ts.
4. Run the tests and the build, then ship and deploy everywhere.
5. Only after that deploy: toggle flags archive new-checkout. ...
```

If the flag still serves more than one value there (a rollout under 100%, targeted users or rules that serve something else, prerequisites), the plan says so and asks you to settle on one value first. It also warns when another environment serves something different.

## SDK keys

### `toggle keys create --env <env> --write <file>`

Creates an SDK key and writes it to an env file. The secret is not printed:

```text
$ toggle keys create --env development --kind server --write .env.local
Created a server SDK key for development.
Wrote TOGGLE_SDK_KEY to .env.local.
```

- `--kind server` (default) writes `TOGGLE_SDK_KEY`. `--kind client` writes `VITE_TOGGLE_CLIENT_KEY` when the `package.json` in the current directory lists `vite` in `dependencies` or `devDependencies`, and `NEXT_PUBLIC_TOGGLE_CLIENT_KEY` otherwise. `--name <VAR>` always wins.
- If the variable is already in the file, its value is replaced in place. Other lines are left alone. A new file is created with `0600` permissions.
- If git does not ignore the file, you get a warning (`git check-ignore`) so the key is not committed.
- `--label <text>` names the key in the dashboard (default "Created by the Toggle CLI").

Creating keys needs the admin role. Without `--write`, the CLI prints the secret once, for you to store yourself.

### `toggle verify`

Checks an SDK key against `/api/v1/sdk/verify` and shows what it can see. It never prints the key.

```text
$ toggle verify --file .env.local
The TOGGLE_SDK_KEY in .env.local works.
Project      default
Environment  development
Key kind     server
Ruleset      v12
Flags        1

KEY           TYPE     STATE
new-checkout  boolean  on
```

Without `--file`, it looks for `TOGGLE_SDK_KEY`, then `NEXT_PUBLIC_TOGGLE_CLIENT_KEY`, then `VITE_TOGGLE_CLIENT_KEY` in the environment, then in `.env.local`, then `.env`. `--var <NAME>` picks another variable. If it finds none, the error lists the variables it looked for. It does not need you to be signed in.

Before 0.2.0, `--file` was also accepted as `--env-file`. That name was removed because Node.js reads `--env-file` from its own command line and can stop with `node: <file>: not found` before `toggle` runs. Passing `--env-file` now fails with a usage error that points to `--file`.

## Evaluating and typing flags

### `toggle eval <key> --env <env> --user <id>`

Evaluates a flag on the server for one context, using the published ruleset:

```text
$ toggle eval new-checkout --env production --user user-123 --attr plan=pro --attr seats=12
new-checkout for user-123 in production: true
Variation  on
Reason     RULE_MATCH (rule pro-users)
Ruleset    v14
```

`--attr key=value` can repeat. Numbers, `true`, `false`, `null`, arrays and objects are sent as JSON; anything else as a string. `--kind <kind>` sets the context kind (default `user`).

If the flag does not exist in the project, `toggle eval` exits with code 1 and says so (`No flag "<key>" in project <project>.`) instead of printing a default value.

### `toggle types`

Generates a `ToggleFlags` interface mapping each flag key to its value type:

```bash
toggle types --out src/toggle-flags.d.ts
```

```ts
export interface ToggleFlags {
  /** New checkout. Variations: on = true, off = false */
  "new-checkout": boolean;
  /** Variations: a = "Free shipping", b = "20% off" */
  "banner-text": string;
}
```

Pass it to the client so flag keys and values are checked:

```ts
import { createToggleClient } from '@x1991/toggle-sdk';
import type { ToggleFlags } from './toggle-flags';

const toggle = createToggleClient<ToggleFlags>({ sdkKey: process.env.TOGGLE_SDK_KEY });
```

Run it again after adding or changing flags. Without `--out` it prints to standard output.

## Scripting

- `--json` prints machine-readable JSON on standard output. It never contains the API token, and contains an SDK key only for `keys create` without `--write`.
- Progress messages and warnings go to standard error, so `--json` output can be piped.
- Errors are one line on standard error (`toggle: ...`), or `{"error":{"code","message"}}` with `--json`.
- Exit codes: `0` success, `1` the request failed (also: `flags refs` found nothing, or `flags bulk` hit a key it could not change), `2` the command was used wrongly.
- On `429` the CLI waits for `Retry-After` (up to 30 seconds, twice) and retries.

```bash
toggle flags list --env production --json | jq -r '.[] | select(.environments.production.enabled) | .key'
```

In GitHub Actions:

```yaml
- run: npx @x1991/toggle-cli flags on new-checkout --env staging
  env:
    TOGGLE_TOKEN: ${{ secrets.TOGGLE_TOKEN }}
    TOGGLE_PROJECT: web-app
```

## For coding agents

An agent can run the whole setup without handling a secret:

1. `toggle whoami` (if it fails, ask the user to run `toggle login`; the agent does not need to see the code).
2. `toggle flags create <key> --name "..."`.
3. `toggle keys create --env development --write .env.local`.
4. `toggle verify --file .env.local`.
5. `toggle types --out src/toggle-flags.d.ts`.

To remove a flag, start with `toggle flags refs <key> --removal-plan --env production` and follow the checklist. Archive only after the code without the flag is deployed.

Changes to protected environments stop with a message asking for `--yes`; an agent should ask the user before adding it. To manage flags from the agent's tools instead of a shell, use the [MCP server](/docs/mcp).
