import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET as setupGET } from '@/app/setup.md/route';
import { GET as skillGET } from '@/app/SKILL.md/route';
import { GET as wellKnownSkillGET } from '@/app/.well-known/skills/toggle/SKILL.md/route';
import { GET as rulesGET } from '@/app/agents/toggle.md/route';
import { GET as cursorRulesGET } from '@/app/agents/toggle.mdc/route';
import { GET as llmsGET } from '@/app/llms.txt/route';
import { GET as llmsFullGET } from '@/app/llms-full.txt/route';
import { SETUP_MARKDOWN, SKILL_MARKDOWN } from '@/lib/agent-docs';
import { AGENT_RULES_MARKDOWN } from '@/lib/agent-rules';
import { buildAgentPrompt } from '@/components/agent-setup-card';
import { listDocPages } from '@/lib/docs';
import { SITE } from '@/lib/site';

const req = (url: string) => new Request(url, { headers: { host: new URL(url).host } });

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('agent docs routes', () => {
  it('serve markdown with the public URL on the public site', async () => {
    vi.stubEnv('TOGGLE_APP_URL', '');
    const res = setupGET(req(`${SITE.url}/setup.md`));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/markdown');
    const text = await res.text();
    expect(text).toBe(SETUP_MARKDOWN);
    expect(text).toContain(`baseUrl: '${SITE.url}'`);
  });

  it('rewrite links to the deployment that served them (local or self-hosted)', async () => {
    vi.stubEnv('TOGGLE_APP_URL', '');
    const origin = 'http://localhost:3418';
    for (const handler of [setupGET, skillGET, wellKnownSkillGET, rulesGET, cursorRulesGET, llmsGET, llmsFullGET]) {
      const text = await handler(req(`${origin}/x`)).text();
      expect(text).not.toContain(SITE.url);
      expect(text).toContain(origin);
    }
  });

  it('setup.md keeps the key-safety rules and never tells the agent to print a key', () => {
    expect(SETUP_MARKDOWN).toContain('Never see, print or paste an SDK key');
    expect(SETUP_MARKDOWN).toContain("Don't invent flag keys");
    // Every `keys create` command writes to a file instead of printing the secret.
    const creates = SETUP_MARKDOWN.split('\n').filter((l) => l.includes('toggle-cli keys create'));
    expect(creates.length).toBeGreaterThan(0);
    for (const line of creates) expect(line).toContain('--write');
    // No literal key-shaped strings in examples.
    expect(SETUP_MARKDOWN).not.toMatch(/tgl_(srv|cli)_[0-9a-f]{8}/);
  });

  it('SKILL.md is a valid skill with name and description frontmatter', () => {
    const match = /^---\n([\s\S]*?)\n---\n/.exec(SKILL_MARKDOWN);
    expect(match).not.toBeNull();
    expect(match![1]).toMatch(/^name: toggle$/m);
    expect(match![1]).toMatch(/^description: .{40,}/m);
  });

  it('SKILL.md starts flag removal with the removal plan and offers ramps for rollouts', () => {
    const section = (heading: string) => {
      const start = SKILL_MARKDOWN.indexOf(`## ${heading}`);
      expect(start, heading).toBeGreaterThan(-1);
      const next = SKILL_MARKDOWN.indexOf('\n## ', start + 3);
      return SKILL_MARKDOWN.slice(start, next === -1 ? undefined : next);
    };
    const removal = section('Remove a flag that is fully rolled out');
    const firstCommand = /```bash\n\s*(.+)\n/.exec(removal)?.[1]?.trim();
    expect(firstCommand).toBe('npx -y @x1991/toggle-cli flags refs <key> --removal-plan --env production');
    expect(removal.indexOf('--removal-plan')).toBeLessThan(removal.indexOf('flags archive'));
    expect(section('Roll out gradually')).toContain('toggle flags ramp new-checkout --env production --preset week --yes');
    expect(AGENT_RULES_MARKDOWN).toContain('flags refs <key> --removal-plan --env production');
    // The CLI no longer accepts --env-file; the agent docs never suggest it to the CLI.
    expect(SKILL_MARKDOWN + AGENT_RULES_MARKDOWN).not.toMatch(/toggle(-cli)? verify[^\n]*--env-file/);
  });

  it('the Cursor rule is the repo rules with alwaysApply frontmatter', async () => {
    const text = await cursorRulesGET(req(`${SITE.url}/agents/toggle.mdc`)).text();
    expect(text.startsWith('---\ndescription: ')).toBe(true);
    expect(text).toContain('alwaysApply: true');
    expect(text).toContain(AGENT_RULES_MARKDOWN.trim());
  });

  it('llms.txt lists the agent files and every doc page with a description', async () => {
    const text = await llmsGET(req(`${SITE.url}/llms.txt`)).text();
    for (const path of ['/setup.md', '/SKILL.md', '/agents/toggle.md', '/llms-full.txt', '/api/v1/openapi.json']) {
      expect(text).toContain(`${SITE.url}${path}`);
    }
    for (const page of listDocPages()) {
      expect(page.description.length).toBeGreaterThan(0);
      expect(text).toContain(`(${SITE.url}/docs/${page.slug}.md): ${page.description}`);
    }
  });

  it('llms-full.txt contains the setup guide, skill, rules and every doc page', async () => {
    const text = await llmsFullGET(req(`${SITE.url}/llms-full.txt`)).text();
    expect(text).toContain(SETUP_MARKDOWN.trim());
    expect(text).toContain(SKILL_MARKDOWN.trim());
    expect(text).toContain(AGENT_RULES_MARKDOWN.trim());
    for (const page of listDocPages()) expect(text).toContain(`<!-- docs/${page.slug}.md -->`);
  });
});

describe('agent setup card prompt', () => {
  it('names the project, environment and CLI', () => {
    const prompt = buildAgentPrompt('https://toggle.example', 'web', 'development');
    expect(prompt).toContain('https://toggle.example/setup.md');
    expect(prompt).toContain('project "web"');
    expect(prompt).toContain('"development" environment');
    expect(prompt).toContain('@x1991/toggle-cli');
  });

  it('works without a project', () => {
    expect(buildAgentPrompt('https://toggle.example')).toMatch(/^Fetch and follow the instructions at https:\/\/toggle\.example\/setup\.md/);
  });
});
