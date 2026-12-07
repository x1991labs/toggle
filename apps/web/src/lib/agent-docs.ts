import { managementOpenApi, withSdkErrorResponses } from './openapi-management';
import { SITE } from './site';

export const SETUP_MARKDOWN = `# Set up Toggle

You are a coding agent adding **Toggle** feature flags to this project. Toggle evaluates flags in-process from a ruleset the SDK downloads, so a flag check costs no network call and falls back to your default if anything goes wrong.

Toggle URL for this setup: \`${SITE.url}\`. Work through the steps in order; each ends with a check you can run.

## Rules

1. **Never see, print or paste an SDK key.** Don't ask the user to paste one in chat; if they do, tell them to revoke it in Environments & keys and make a new one. Keys go straight into a gitignored env file (step 2). Never \`cat\`, \`echo\` or log the env file.
2. **\`tgl_srv_\` server keys never reach a browser.** Browser code only ever gets a \`tgl_cli_\` client key, and only through a \`NEXT_PUBLIC_\` or \`VITE_\` variable.
3. **Don't invent flag keys.** Use flags that exist (step 3 lists them), or create one only when the user asked for that feature.
4. **The default is the current behaviour.** Every flag check passes a default that keeps today's behaviour, so the app works the same if Toggle is unreachable.
5. Don't touch production flags or keys during setup. Use the \`development\` environment, or the project and environment the user named.

## 1. Detect the project

Read \`package.json\`, the lockfile and framework config. Pick every recipe that applies:

| You find | Recipe | Keys you need | Env file |
|---|---|---|---|
| \`next\` and an \`app/\` (or \`src/app/\`) directory | [A. Next.js App Router](#a-nextjs-app-router) | server + client | \`.env.local\` |
| \`next\` with only \`pages/\` | [B. Next.js Pages Router](#b-nextjs-pages-router) | server + client | \`.env.local\` |
| \`vite\` and \`react\` | [C. Vite + React](#c-vite--react) | client | \`.env.local\` |
| \`wrangler\` or \`wrangler.toml\` / \`wrangler.jsonc\` | [D. Cloudflare Workers](#d-cloudflare-workers) | server | \`.dev.vars\` |
| \`express\`, \`fastify\`, \`hono\`, \`koa\` or another Node server; Bun; Deno | [E. Node, Bun, Deno servers](#e-node-bun-deno-servers) | server | \`.env\` or \`.env.local\` |
| \`@openfeature/server-sdk\` already used | [OpenFeature provider](${SITE.url}/docs/openfeature.md) | server | as above |
| \`pyproject.toml\`, \`requirements.txt\` or \`setup.py\` (Python) | [Python SDK](${SITE.url}/docs/sdk-python.md): \`pip install toggle-sdk\`, \`Toggle()\` reads \`TOGGLE_SDK_KEY\` | server | \`.env\` |

Use the package manager the lockfile shows (\`package-lock.json\` npm, \`pnpm-lock.yaml\` pnpm, \`yarn.lock\` yarn, \`bun.lock\` bun). The variable names are fixed:

- \`TOGGLE_SDK_KEY\`: server key (\`tgl_srv_...\`)
- \`NEXT_PUBLIC_TOGGLE_CLIENT_KEY\` (Next.js) or \`VITE_TOGGLE_CLIENT_KEY\` (Vite): client key (\`tgl_cli_...\`)

## 2. Put SDK keys in the env file

First make sure the env file is ignored by git: \`git check-ignore -q .env.local && echo ignored\`. If it prints nothing, add the file to \`.gitignore\` before writing any key.

### With the Toggle CLI (preferred)

\`\`\`bash
npx -y @x1991/toggle-cli login --base-url ${SITE.url}
\`\`\`

\`login\` opens the browser and waits until the user approves (up to 10 minutes). Before running it, tell the user: "A browser tab will open; approve the Toggle CLI sign-in there." Run it in the background or with a long timeout. If several projects exist, add \`--project <slug>\` to the commands below (\`npx -y @x1991/toggle-cli projects list\` shows them).

Then create the keys your recipe needs. \`--write\` puts the key in the file without printing it. Never run \`keys create\` without \`--write\`: that prints the secret.

\`\`\`bash
# server key (recipes A, B, D, E)
npx -y @x1991/toggle-cli keys create --env development --kind server --write .env.local
# client key for Next.js (A, B)
npx -y @x1991/toggle-cli keys create --env development --kind client --write .env.local
# client key for Vite (C)
npx -y @x1991/toggle-cli keys create --env development --kind client --name VITE_TOGGLE_CLIENT_KEY --write .env.local
# Workers (D): write to .dev.vars instead
npx -y @x1991/toggle-cli keys create --env development --kind server --write .dev.vars
\`\`\`

### Without the CLI

If \`npx\` can't find the package, or the user prefers the dashboard, ask the user to:

1. Open ${SITE.url}/app, then **Environments & keys** for the \`development\` environment.
2. Create the key(s) from the table in step 1 and copy the \`.env\` line it shows.
3. Paste that line into the env file themselves, then tell you when it's done.

Wait for them. Do not read the file back to check.

## 3. Verify the key and see the flags

Run this for every key you wired. It exits \`0\` and prints \`"ok": true\` when the key works, and never prints the key:

\`\`\`bash
npx -y @x1991/toggle-cli verify --base-url ${SITE.url} --file .env.local --var TOGGLE_SDK_KEY --json
\`\`\`

Use \`--var NEXT_PUBLIC_TOGGLE_CLIENT_KEY\` or \`--var VITE_TOGGLE_CLIENT_KEY\` for client keys, and \`--file .dev.vars\` for Workers. Without the CLI (Node 20.6+):

\`\`\`bash
node --env-file=.env.local -e "const n='TOGGLE_SDK_KEY',k=process.env[n];if(!k){console.error(n+' is not set in the env file');process.exit(1)}fetch('${SITE.url}/api/v1/sdk/verify',{headers:{Authorization:'Bearer '+k}}).then(async r=>{console.log(r.status,await r.text());process.exit(r.ok?0:1)})"
\`\`\`

The response has \`keyKind\`, \`environmentKey\` and \`flags\` (key, \`valueType\`, \`enabled\`, \`clientSideAvailable\`). If it fails:

- \`401\`: the variable is empty, mistyped or the key was revoked. Ask the user to check the env file or create a new key. Don't ask for the key.
- \`503 sdk_delivery_disabled\`: this Toggle deployment has SDK delivery turned off. Tell the user.
- Network error: check the URL above.

**Choosing flags.** Wire only keys listed in \`flags\`, with the same value type. A client key lists only flags with \`clientSideAvailable: true\`; a flag missing there but present for the server key needs "Send to client-side keys" turned on. If the user asked for a feature that has no flag yet, create one (\`npx -y @x1991/toggle-cli flags create <key> --name "<name>"\`, add \`--client\` if browser code reads it; it starts off everywhere) or ask the user to create it. If the user named no feature, set up the SDK without adding any flag checks.

## 4. Install the SDK

\`\`\`bash
npm install @x1991/toggle-sdk
\`\`\`

The code below works with every published version. Version 0.2.0 and later also return \`{ status }\` from \`ready()\` and only start network work on first use.

## 5. Wire it up

Always pass \`baseUrl\` as shown. Put context building next to your auth code: \`key\` is a stable user or account id (use a session or device id for signed-out visitors); \`attributes\` are what targeting rules match on. Context never leaves the process: Toggle evaluates locally and its telemetry carries only flag, variation and count.

### A. Next.js App Router

Server code uses the server key; client components use the client key. Read flags at request time, not at build time.

\`lib/toggle.ts\` (or \`src/lib/toggle.ts\`):

\`\`\`ts
import 'server-only';
import { createToggleClient } from '@x1991/toggle-sdk';

// One client per server process. The server key stays on the server.
export const toggle = createToggleClient({
  sdkKey: process.env.TOGGLE_SDK_KEY,
  baseUrl: '${SITE.url}',
});
\`\`\`

In a Server Component, route handler or server action:

\`\`\`tsx
import { Suspense } from 'react';
import { connection } from 'next/server';
import { toggle } from '@/lib/toggle';

async function Checkout() {
  await connection(); // evaluate per request, not once at build
  await toggle.ready();
  const newCheckout = toggle.bool('new-checkout', false, { key: user.id });
  return newCheckout ? <NewCheckout /> : <OldCheckout />;
}

export default function Page() {
  return (
    <Suspense fallback={<OldCheckout />}>
      <Checkout />
    </Suspense>
  );
}
\`\`\`

Reading \`cookies()\` or \`headers()\` (for the user) also makes it per-request. With \`cacheComponents\` on (the default in new Next.js 16 apps), flag reads must sit inside \`<Suspense>\`, and \`export const dynamic\` is not allowed.

\`app/toggle-provider.tsx\`, for client components:

\`\`\`tsx
'use client';

import type { ReactNode } from 'react';
import { createToggleClient, type EvaluationContext } from '@x1991/toggle-sdk';
import { ToggleProvider } from '@x1991/toggle-sdk/react';

// No key during server rendering, so it makes no requests there; hooks return their
// defaults until the browser has loaded the ruleset (usually well under a second).
const toggle = createToggleClient({
  sdkKey: typeof window === 'undefined' ? undefined : process.env.NEXT_PUBLIC_TOGGLE_CLIENT_KEY,
  baseUrl: '${SITE.url}',
  streaming: true,
});

export function TogglesProvider({ context, children }: { context: EvaluationContext; children: ReactNode }) {
  return (
    <ToggleProvider client={toggle} context={context}>
      {children}
    </ToggleProvider>
  );
}
\`\`\`

Wrap \`{children}\` in \`app/layout.tsx\` with \`<TogglesProvider context={{ key: userId }}>\`, then in any client component:

\`\`\`tsx
'use client';
import { useFlag } from '@x1991/toggle-sdk/react';

const showBanner = useFlag('promo-banner', false);
\`\`\`

To avoid showing the default first, read the flag in a Server Component and pass the value as a prop. Bootstrapping the browser client from a server-rendered ruleset is in [React hooks](${SITE.url}/docs/sdk-react.md).

### B. Next.js Pages Router

Create \`lib/toggle.ts\` as in recipe A but without \`import 'server-only'\`. Evaluate in \`getServerSideProps\` and pass values as props:

\`\`\`ts
import type { GetServerSideProps } from 'next';
import { toggle } from '@/lib/toggle';

export const getServerSideProps: GetServerSideProps = async () => {
  await toggle.ready();
  return { props: { newCheckout: toggle.bool('new-checkout', false, { key: userId }) } };
};
\`\`\`

For hooks, put the \`TogglesProvider\` from recipe A (without \`'use client'\`) around \`<Component {...pageProps} />\` in \`pages/_app.tsx\`.

### C. Vite + React

\`src/toggle.ts\`:

\`\`\`ts
import { createToggleClient } from '@x1991/toggle-sdk';

// Client key only: it receives only flags marked for client-side use.
export const toggle = createToggleClient({
  sdkKey: import.meta.env.VITE_TOGGLE_CLIENT_KEY,
  baseUrl: '${SITE.url}',
  streaming: true,
});
\`\`\`

In \`src/main.tsx\`, wrap \`<App />\`:

\`\`\`tsx
import { ToggleProvider } from '@x1991/toggle-sdk/react';
import { toggle } from './toggle';

<ToggleProvider client={toggle} context={{ key: userId }}>
  <App />
</ToggleProvider>
\`\`\`

Then \`const enabled = useFlag('new-checkout', false);\` in any component.

### D. Cloudflare Workers

Workers can't do I/O at global scope and only get secrets per request, so create the client on the first request, turn off background timers, and sync inside \`ctx.waitUntil\`:

\`\`\`ts
import { createToggleClient, type ToggleClient } from '@x1991/toggle-sdk';

interface Env {
  TOGGLE_SDK_KEY: string;
}

let toggle: ToggleClient | undefined;
let lastSync = 0;

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    toggle ??= createToggleClient({
      sdkKey: env.TOGGLE_SDK_KEY,
      baseUrl: '${SITE.url}',
      refreshIntervalMs: 0,
      telemetryFlushIntervalMs: 0,
    });
    await toggle.ready();

    const enabled = toggle.bool('new-checkout', false, { key: request.headers.get('x-user-id') ?? 'anonymous' });

    if (Date.now() - lastSync > 30_000) {
      lastSync = Date.now();
      ctx.waitUntil(Promise.all([toggle.refresh(), toggle.flushTelemetry()]));
    }
    return new Response(enabled ? 'new' : 'old');
  },
};
\`\`\`

Locally the key comes from \`.dev.vars\` (make sure it is gitignored). For deployed Workers, the user runs \`npx wrangler secret put TOGGLE_SDK_KEY\` and pastes a production key into that prompt themselves.

### E. Node, Bun, Deno servers

\`src/toggle.ts\`:

\`\`\`ts
import { createToggleClient } from '@x1991/toggle-sdk';

export const toggle = createToggleClient({
  sdkKey: process.env.TOGGLE_SDK_KEY,
  baseUrl: '${SITE.url}',
});
\`\`\`

At startup, before listening, and on shutdown so the last counts are sent:

\`\`\`ts
await toggle.ready(); // resolves within 5 s even if Toggle is unreachable; flags then use defaults
process.on('SIGTERM', async () => {
  await toggle.close();
  process.exit(0);
});
\`\`\`

Per request (Express shown; Fastify, Hono and Koa are the same):

\`\`\`ts
app.get('/checkout', (req, res) => {
  const newCheckout = toggle.bool('new-checkout', false, { key: req.user.id, attributes: { plan: req.user.plan } });
  // ...
});
\`\`\`

Node needs the env file loaded: \`node --env-file=.env.local\`, \`tsx --env-file=.env.local\`, or the framework's own loader. Bun loads \`.env\` and \`.env.local\` itself. Deno: \`import { createToggleClient } from 'npm:@x1991/toggle-sdk'\`, \`Deno.env.get('TOGGLE_SDK_KEY')\`, run with \`--env-file=.env.local --allow-env --allow-net\`.

## 6. Check your work

All of these must pass before you report back:

- [ ] \`verify\` (step 3) exits \`0\` for every key you wired.
- [ ] The project typechecks and builds with its own scripts.
- [ ] No key in source: \`git grep -nE "tgl_(srv|cli)_[0-9a-f]{8}"\` prints nothing.
- [ ] No server key in browser output: after building, \`grep -rl "tgl_srv_" .next/static dist build 2>/dev/null\` prints nothing.
- [ ] The env file is ignored: \`git check-ignore .env.local\` (or \`.dev.vars\`) prints its name.
- [ ] A flag you wired evaluates: \`npx -y @x1991/toggle-cli eval <flag> --env development --user test-user\` shows the value, or run the app and hit the code path.

## 7. Tell the user

Keep it short:

- Files you added or changed, and where the Toggle client lives.
- Which env variables you set and in which file (not their values), and that production needs its own keys set in the hosting provider's secrets, not in a committed file.
- The flags you wired, the default each one falls back to, and how to flip one: the dashboard at ${SITE.url}/app or \`npx -y @x1991/toggle-cli flags on <flag> --env development\`.
- That they can paste the repo rules from ${SITE.url}/agents/toggle.md into \`AGENTS.md\`, \`CLAUDE.md\` or \`.cursor/rules/toggle.mdc\`, so future agent sessions add, roll out and remove flags the same way.

More: [agent skill](${SITE.url}/SKILL.md) for adding, rolling out and removing flags · [docs index](${SITE.url}/llms.txt) · [all docs in one file](${SITE.url}/llms-full.txt)
`;

export const SKILL_MARKDOWN = `---
name: toggle
description: Add, roll out, debug and remove Toggle feature flags (@x1991/toggle-sdk). Use when putting a change behind a flag, turning a flag on or off, doing a percentage rollout, adding a kill switch, finding out why a user sees a variation, or cleaning up a fully rolled-out flag. For first-time setup, follow ${SITE.url}/setup.md instead.
compatibility: Node.js 20+, Bun, Deno, Cloudflare Workers, React 18+, Next.js and modern browsers.
metadata:
  author: x1991 Labs
  url: ${SITE.url}
---

# Toggle feature flags

Toggle evaluates flags in-process from a ruleset the SDK keeps up to date (polling every 30 s, or seconds with streaming). Flag checks never throw: a missing flag, a type mismatch or an unreachable server returns the default you pass.

If the project has no Toggle client yet, do the setup first: ${SITE.url}/setup.md.

## Rules

- Never print, paste or commit an SDK key. Keys live in gitignored env files: \`TOGGLE_SDK_KEY\` (server, \`tgl_srv_\`), \`NEXT_PUBLIC_TOGGLE_CLIENT_KEY\` or \`VITE_TOGGLE_CLIENT_KEY\` (browser, \`tgl_cli_\`). A \`tgl_srv_\` key never goes in browser code.
- The default you pass is today's behaviour, so the app is unchanged if Toggle is down or the flag is missing.
- Don't invent flag keys. Look first; create only for a change the user asked for.
- Treat production as protected. Turning a flag on, rolling out or targeting in production needs the user's go-ahead in this conversation; only then pass \`--yes\` (CLI) or \`confirm: true\` (MCP). Turning a flag off is allowed without confirmation as an emergency stop, but tell the user.

## Tools

Use the first one available:

1. **Toggle MCP server** (tools \`list_flags\`, \`get_flag\`, \`create_flag\`, \`set_flag_enabled\`, \`set_rollout\`, \`plan_gradual_rollout\`, \`schedule_flag_change\`, \`bulk_update_flags\`, \`add_targets\`, \`remove_targets\`, \`copy_flag_config\`, \`evaluate\`, \`flag_history\`, \`find_stale_flags\`, \`find_flag_references\`, \`archive_flag\`, \`restore_flag\`, \`create_sdk_key\`, \`verify_sdk_key\`). Setup: ${SITE.url}/docs/mcp.md.
2. **Toggle CLI**: run \`npx -y @x1991/toggle-cli <command>\`; \`toggle <command>\` below is shorthand for that. Sign in once with \`toggle login --base-url ${SITE.url}\`; the user approves in the browser. Add \`--json\` for machine-readable output. Reference: ${SITE.url}/docs/cli.md.
3. **Dashboard** at ${SITE.url}/app: tell the user exactly what to click and wait.

Find where this project's client lives before editing: \`git grep -n "createToggleClient\\|useFlag(" -- ':!node_modules'\`.

## Add a flag around a change

1. Check for an existing flag: \`toggle flags list --env development\` (or \`list_flags\`). Reuse one if it fits.
2. Otherwise create it. Keys are lowercase kebab-case naming the feature, e.g. \`new-checkout\`:
   \`\`\`bash
   toggle flags create new-checkout --name "New checkout"            # server-side only
   toggle flags create new-checkout --name "New checkout" --client   # read by browser code too
   \`\`\`
   It starts off in every environment. Use \`--type string|number|json\` for non-boolean flags and \`--permanent\` for long-lived switches (ops toggles, kill switches).
3. Wrap the code. Keep both paths; the default (\`false\`) is the old path:
   \`\`\`ts
   // server
   if (toggle.bool('new-checkout', false, { key: user.id, attributes: { plan: user.plan } })) {
     return newCheckout(cart);
   }
   return oldCheckout(cart);
   \`\`\`
   \`\`\`tsx
   // React client component
   const newCheckout = useFlag('new-checkout', false);
   \`\`\`
   Use the same context \`key\` on server and browser for the same user, or they can land in different rollout buckets.
4. Test both paths (see Testing below).
5. If the project uses generated flag types, refresh them: \`toggle types --out <the existing file>\`.
6. Turn it on where the user wants to try it: \`toggle flags on new-checkout --env development\`.
7. Tell the user the flag key, that it is off in production, and how to turn it on.

## Roll out gradually

\`\`\`bash
toggle flags rollout new-checkout --env production --percent 10 --yes   # after the user agrees
toggle eval new-checkout --env production --user some-user-id           # spot-check one user
\`\`\`

Then 25, 50, 100 as the user decides. Bucketing is by context key and sticky: raising the percentage keeps everyone who already had the new variation.

To raise it on a schedule instead of by hand, plan a gradual rollout with \`flags ramp\` (MCP: \`plan_gradual_rollout\`), once the user agrees to the steps:

\`\`\`bash
toggle flags ramp new-checkout --env production --preset week --yes   # 1% now, 10% after 1 day, 50% after 3 days, 100% after 7
toggle flags ramp new-checkout --env production --steps "5%:now,25%:tomorrow 09:00,100%:mon 09:00" --yes
toggle flags ramps new-checkout                                       # progress; stop with: toggle flags ramp pause new-checkout <planId>
\`\`\`

Times without an offset are read in the time zone of the machine running the CLI. For a single change later, use \`toggle flags schedule new-checkout --env production --at "fri 09:00" --on --yes\`.

To give specific people the new path first:

\`\`\`bash
toggle flags target new-checkout --env production --variation on --add user_123,user_456 --yes
\`\`\`

To promote targeting tested in development (or staging), preview first, then apply once the user agrees:

\`\`\`bash
toggle flags copy new-checkout --from development --to production --dry-run
toggle flags copy new-checkout --from development --to production --yes
\`\`\`

## Kill switch

\`\`\`bash
toggle flags off new-checkout --env production
\`\`\`

Every SDK serves the off variation on its next update: seconds with streaming, up to about 30 s with polling, up to 30 s per isolate on Workers. For a permanent switch around risky code (a dependency, an expensive query), create a \`--permanent\` flag, turn it on, and code the off path as the safe fallback.

## Remove a flag that is fully rolled out

1. Start with the removal plan:
   \`\`\`bash
   npx -y @x1991/toggle-cli flags refs <key> --removal-plan --env production
   \`\`\`
   It lists every use of the key in the code (SDK calls, other string matches, the generated type, mentions in docs and env files) and, from what the flag serves in production, which branch each call site keeps. With MCP, call \`find_flag_references\` and read the production state with \`get_flag\`. If the plan says the flag doesn't serve one value to everyone yet, stop and ask the user how to finish the rollout. \`toggle flags stale\` (or \`find_stale_flags\`) lists flags that look ready to remove.
2. Follow the checklist: replace each check with the branch that won, delete the losing branch and anything only it used, remove unused imports, delete the flag from the generated types, and update tests and docs that name it. Run the tests and the build.
3. Run \`toggle flags refs <key>\` again: it exits with code 1 once nothing references the flag.
4. Ship that code. **Archive only after the code without the flag is deployed everywhere**: an archived flag disappears from the ruleset, so older deployments still checking it fall back to their default.
   \`\`\`bash
   toggle flags archive <key>   # restore with: toggle flags restore <key>
   \`\`\`

## Debug why a user sees something

1. Ask the server, with the user's real context:
   \`\`\`bash
   toggle eval new-checkout --env production --user user_123 --attr plan=pro --attr country=DE
   \`\`\`
   It shows the value, the variation and the reason: \`OFF\` (flag off), \`TARGET_MATCH\`, \`RULE_MATCH\` (with the rule id), \`FALLTHROUGH\` (default serve or rollout bucket), \`PREREQUISITE_FAILED\`, \`FLAG_NOT_FOUND\`.
2. In code, \`toggle.evaluate('new-checkout', false, context)\` (or \`useFlagDetail\` in React) returns the same detail plus \`errorCode\`.
3. Recent changes: \`toggle flags history new-checkout\`.

| Symptom | Likely cause |
|---|---|
| Always the default in the browser, \`FLAG_NOT_FOUND\` | Flag not sent to client keys. Turn on "Send to client-side keys" (\`--client\` when creating). |
| Always the default everywhere | \`ready()\` not awaited before the first check, the key is for another environment, or the env variable is not loaded. Run \`toggle verify --file .env.local --var TOGGLE_SDK_KEY\`. |
| \`TYPE_MISMATCH\` | The default's type differs from the flag type (e.g. \`'false'\` instead of \`false\`). |
| Server and browser disagree | Different context \`key\` on each side, or one side has an older ruleset (polling). |
| A change takes a while | Polling is every 30 s. Turn on \`streaming: true\` in browsers and long-lived servers. |

## Testing

With \`@x1991/toggle-sdk\` 0.2.0 or later, use the test client. It is synchronous, never touches the network and works with \`<ToggleProvider>\`:

\`\`\`ts
import { createTestClient } from '@x1991/toggle-sdk/testing';

const toggle = createTestClient({ flags: { 'new-checkout': true } });
expect(checkout(toggle, cart)).toEqual(/* new path */);
toggle.setFlag('new-checkout', false);
expect(checkout(toggle, cart)).toEqual(/* old path */);
\`\`\`

On older versions, mock the module that exports the project's client (\`vi.mock('@/lib/toggle', ...)\` or \`jest.mock\`) and return fixed values from \`bool\`/\`string\`/\`number\`/\`json\`, or wrap the component in \`<ToggleProvider>\` with a client created from a \`bootstrap\` ruleset.

## Typed flags

\`toggle types --out src/toggle-flags.ts\` writes a \`ToggleFlags\` interface from the project's flags. Pass it to the client (\`createToggleClient<ToggleFlags>(...)\`) so flag keys and value types are checked. Run it again after adding or removing flags.

## SDK reference

- \`ready(timeoutMs = 5000)\`: waits for the first ruleset; never rejects. \`waitForInitialization()\` rejects instead (0.2.0+).
- \`bool\` / \`string\` / \`number\` / \`json(key, default, context?)\`: typed values. \`evaluate(...)\` returns value, variation, reason and \`errorCode\`.
- \`allFlags(context?)\`, \`subscribe(listener)\`, \`refresh()\`, \`close()\` (await on shutdown so the last telemetry counts are sent).
- React: \`ToggleProvider\`, \`useFlag\`, \`useFlagDetail\`, \`useAllFlags\` from \`@x1991/toggle-sdk/react\`.
- Errors passed to \`onError\` are \`ToggleError\` with \`code\`: \`UNAUTHORIZED\`, \`HTTP_ERROR\`, \`NETWORK_ERROR\`, \`TIMEOUT\`, \`INVALID_RULESET\`, \`NOT_CONFIGURED\`, \`CLOSED\`, \`TELEMETRY_REJECTED\`.

Docs: [JavaScript SDK](${SITE.url}/docs/sdk-javascript.md) · [React](${SITE.url}/docs/sdk-react.md) · [Concepts](${SITE.url}/docs/concepts.md) · [REST API](${SITE.url}/docs/rest-api.md) · [all docs](${SITE.url}/llms.txt)
`;

export function buildOpenApiSpec() {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Toggle API',
      version: '0.2.0',
      description:
        'SDK delivery (ruleset, REST evaluation, SSE streaming, verification, zero-PII telemetry) authenticated with SDK keys, ' +
        'and the management API (projects, environments, flags, segments, keys, members, audit, usage, billing, API tokens) ' +
        'authenticated with API tokens. Every error is `{ "error": { "code", "message" } }`.',
    },
    servers: [{ url: SITE.url }],
    security: [{ BearerAuth: [] }, { HeaderKeyAuth: [] }],
    components: {
      securitySchemes: {
        BearerAuth: { type: 'http', scheme: 'bearer', description: 'SDK key (tgl_srv_... or tgl_cli_...)' },
        HeaderKeyAuth: { type: 'apiKey', in: 'header', name: 'X-Toggle-Key' },
        ...managementOpenApi.securitySchemes,
      },
      schemas: managementOpenApi.schemas,
      responses: managementOpenApi.responses,
      headers: managementOpenApi.headers,
    },
    paths: {
      ...withSdkErrorResponses(sdkPaths()),
      ...managementOpenApi.paths,
    },
  };
}

/** SDK delivery endpoints, authenticated with SDK keys. */
function sdkPaths() {
  return {
      '/api/v1/sdk/verify': {
        get: {
          summary: 'Verify SDK key and inspect environment summary',
          responses: {
            '200': {
              description:
                'Key is valid; returns environment metadata, visible flags, and signingPublicKey / signingKeyId (Ed25519) for verifying rulesets.',
            },
            '401': { description: 'Missing, invalid, or revoked SDK key.' },
          },
        },
      },
      '/api/v1/sdk/ruleset': {
        get: {
          summary: 'Fetch compiled toggle.ruleset/v1 JSON',
          parameters: [{ name: 'If-None-Match', in: 'header', schema: { type: 'string' } }],
          responses: {
            '200': {
              description:
                'Compiled ruleset with ETag and X-Toggle-Ruleset-Version headers, signed with the environment\'s Ed25519 key: X-Toggle-Signature: ed25519=<base64url> and X-Toggle-Key-Id.',
            },
            '304': { description: 'Ruleset unchanged.' },
          },
        },
      },
      '/api/v1/sdk/evaluate': {
        post: {
          summary: 'Evaluate a single flag or all flags for a context',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['context'],
                  properties: {
                    flagKey: { type: 'string' },
                    defaultValue: {},
                    context: {
                      type: 'object',
                      required: ['key'],
                      properties: {
                        key: { type: 'string' },
                        kind: { type: 'string' },
                        attributes: { type: 'object', additionalProperties: true },
                      },
                    },
                  },
                },
              },
            },
          },
          responses: { '200': { description: 'Deterministic evaluation detail.' } },
        },
      },
      '/api/v1/sdk/stream': {
        get: {
          summary: 'SSE stream of ruleset updates',
          responses: { '200': { description: 'text/event-stream emitting event: ruleset frames.' } },
        },
      },
      '/api/v1/sdk/telemetry': {
        post: {
          summary: 'Ingest aggregated counts-only evaluation telemetry (no PII)',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['environmentKey', 'rulesetVersion', 'counts'],
                  additionalProperties: false,
                  properties: {
                    environmentKey: { type: 'string' },
                    rulesetVersion: { type: 'integer' },
                    counts: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['flagKey', 'variationKey', 'count'],
                        additionalProperties: false,
                        properties: {
                          flagKey: { type: 'string' },
                          variationKey: { type: 'string' },
                          count: { type: 'integer', minimum: 1 },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'Telemetry counts accepted.' },
            '400': { description: 'Rejected extra/PII fields or malformed payload.' },
          },
        },
      },
  } as Record<string, Record<string, { responses?: Record<string, unknown> }>>;
}
