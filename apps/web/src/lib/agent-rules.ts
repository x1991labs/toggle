import { SITE } from './site';

/** Repo rules users paste into AGENTS.md / CLAUDE.md so every agent session follows Toggle conventions. */
export const AGENT_RULES_MARKDOWN = `# Feature flags (Toggle)

This project uses Toggle feature flags through \`@x1991/toggle-sdk\`. Full playbooks: ${SITE.url}/SKILL.md.

- **Where things are.** Server code imports the client from \`src/lib/toggle.ts\`; React components use \`useFlag\` from \`@x1991/toggle-sdk/react\`. <!-- Edit these paths to match this repo. -->
- **Keys.** \`TOGGLE_SDK_KEY\` (server, \`tgl_srv_\`) and \`NEXT_PUBLIC_TOGGLE_CLIENT_KEY\` / \`VITE_TOGGLE_CLIENT_KEY\` (browser, \`tgl_cli_\`) live in gitignored env files. Never print, paste, log or commit a key, and never ask for one in chat. A \`tgl_srv_\` key never goes in browser code.
- **New behaviour goes behind a flag** when the user asks for a gradual or reversible release. Check \`npx -y @x1991/toggle-cli flags list\` before creating one; never invent a key the code reads without creating it. Create with \`npx -y @x1991/toggle-cli flags create <kebab-case-key> --name "<Name>"\`, adding \`--client\` when browser code reads it.
- **Defaults keep today's behaviour**: \`toggle.bool('new-checkout', false, context)\`. Use the same context \`key\` (user or account id) on server and browser.
- **Test both paths**, with \`createTestClient\` from \`@x1991/toggle-sdk/testing\` (0.2.0+) or by mocking the client module.
- **Production needs a yes.** Don't turn on, roll out or target in production (\`--yes\`, \`confirm: true\`) unless the user asked for it in this conversation. Turning a flag off in an emergency is fine; say so.
- **Removing a flag**: start with \`npx -y @x1991/toggle-cli flags refs <key> --removal-plan --env production\`, replace each check with the winning branch it names, delete the dead branch and the generated type, ship, and only then \`npx -y @x1991/toggle-cli flags archive <key>\`.
- **Gradual rollouts**: with the user's go-ahead, \`npx -y @x1991/toggle-cli flags ramp <key> --env production --preset week --yes\` raises the percentage on a schedule; \`flags ramps <key>\` shows progress.
- **Debugging**: \`npx -y @x1991/toggle-cli eval <key> --env <env> --user <id> --attr k=v\` explains what a user gets and why.
`;

/** The same rules as a Cursor project rule (.cursor/rules/toggle.mdc). */
export const CURSOR_RULES_MDC = `---
description: Toggle feature flag conventions (adding, rolling out, testing and removing flags)
alwaysApply: true
---

${AGENT_RULES_MARKDOWN}`;
