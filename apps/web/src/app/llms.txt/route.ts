import { agentTextResponse } from '@/lib/agent-response';
import { listCompetitors } from '@/lib/compare';
import { listDocPages } from '@/lib/docs';
import { listGuides } from '@/lib/guides';
import { SITE } from '@/lib/site';

export function GET(req: Request) {
  const pages = listDocPages();
  const lines = [
    `# ${SITE.name}`,
    '',
    `> ${SITE.description}`,
    '',
    `${SITE.name} is a feature flag service by ${SITE.company}. The SDK (\`@x1991/toggle-sdk\`) downloads a ruleset and evaluates flags in-process; flag checks never throw and fall back to the default you pass. Server keys start with \`tgl_srv_\` and must stay on the server; browser code uses client keys (\`tgl_cli_\`), which only receive flags marked for client-side use.`,
    '',
    '## For coding agents',
    `- [Set up Toggle](${SITE.url}/setup.md): Step-by-step setup for a coding agent: detect the framework, write SDK keys into the env file without seeing them, wire the SDK, verify, report.`,
    `- [Toggle skill](${SITE.url}/SKILL.md): Playbooks for day-to-day work: add a flag around a change, roll out gradually, kill switch, remove a rolled-out flag, debug what a user sees. Also at /.well-known/skills/toggle/SKILL.md.`,
    `- [Repo rules](${SITE.url}/agents/toggle.md): Toggle conventions to paste into AGENTS.md or CLAUDE.md so every agent session follows them. Cursor version: ${SITE.url}/agents/toggle.mdc.`,
    `- [All docs in one file](${SITE.url}/llms-full.txt): The setup guide, the skill, the repo rules, every doc page and every guide concatenated.`,
    `- [OpenAPI 3.1 spec](${SITE.url}/api/v1/openapi.json): Machine-readable schema for the SDK delivery and management APIs.`,
    '',
    '## Documentation',
    ...pages.map((p) => `- [${p.title}](${SITE.url}/docs/${p.slug}.md): ${p.description}`),
    '',
    '## Guides',
    `- [All guides](${SITE.url}/guides): Answers to specific questions, with working code: where the flag check goes, what happens when something fails, and what to avoid.`,
    ...listGuides().map((g) => `- [${g.title}](${SITE.url}/guides/${g.slug}.md): ${g.description}`),
    '',
    '## Comparisons',
    `- [Toggle compared with other feature flag tools](${SITE.url}/compare): Who each tool suits, with sources checked on each vendor's own site.`,
    ...listCompetitors().map((c) => `- [Toggle vs ${c.name}](${SITE.url}/compare/${c.slug}): ${c.summary}`),
    '',
  ];
  return agentTextResponse(req, lines.join('\n'), 'text/plain; charset=utf-8');
}
