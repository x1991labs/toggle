import { SETUP_MARKDOWN, SKILL_MARKDOWN } from '@/lib/agent-docs';
import { AGENT_RULES_MARKDOWN } from '@/lib/agent-rules';
import { agentTextResponse } from '@/lib/agent-response';
import { listDocPages } from '@/lib/docs';
import { listGuides } from '@/lib/guides';
import { SITE } from '@/lib/site';

export function GET(req: Request) {
  const sections: Array<[string, string]> = [
    ['setup.md', SETUP_MARKDOWN],
    ['SKILL.md', SKILL_MARKDOWN],
    ['agents/toggle.md', AGENT_RULES_MARKDOWN],
    ...listDocPages().map((p): [string, string] => [`docs/${p.slug}.md`, p.markdown]),
    ...listGuides().map((g): [string, string] => [`guides/${g.slug}.md`, g.markdown]),
  ];
  const text = [
    `# ${SITE.name}: complete reference for coding agents`,
    '',
    `Everything at ${SITE.url}/llms.txt in one file: the agent files, every doc page and every guide. Sections are separated by \`---\` and start with a comment naming their source.`,
    ...sections.map(([source, body]) => `\n---\n\n<!-- ${source} -->\n${body.trim()}`),
    '',
  ].join('\n');
  return agentTextResponse(req, text, 'text/plain; charset=utf-8');
}
